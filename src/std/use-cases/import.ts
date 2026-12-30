/**
 * `import`, the rows of a file through the rules of `create`, and `importRun`,
 * the job that stores those of a large one.
 */
import { optionalOf } from "../../core/blueprint/optional";
import type { AnyBlueprint } from "../../core/blueprint/types/blueprint.interface";
import {
	assignsIdsOnInsert,
	EntityClock,
	generatesIds,
} from "../../core/entity/abstract-entity";
import { ExceptionLayers } from "../../core/exception/enums/exception-layers";
import { Exception, UNEXPECTED_ERROR } from "../../core/exception/exception";
import { formulaPartsOf } from "../../core/formula/entity";
import {
	joinedFormulaOptions,
	TRANSFER_TAKES,
} from "../../core/formula/resource";
import { ownInputOf } from "../../core/record/mask";
import { sensitivePathOf } from "../../core/record/sensitive";
import { atomicOf } from "../../core/use-case/atomic";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { compiledPairs } from "../../core/use-case/job-pair";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { executeSteps } from "../../core/use-case/steps/run";
import { withScopeContext } from "../../core/use-case/tenant";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue, useCaseOf } from "../../core/use-case/use-case";
import {
	BooleanProperty,
	Integer,
	StringProperty,
} from "../properties/primitives";
import type { RunOptions } from "./auth";
import { createCompilation } from "./crud";
import { CsvRefused } from "./csv";
import { noRoute, runCompilation } from "./export";
import { type FileRow, jsonColumnsOf, readRows } from "./import-file";
import {
	capitalize,
	checkOptions,
	errorOf,
	fields,
	idOf,
	metaOf,
	type Options,
	ownerOf,
} from "./shared";
import {
	anyJsonKeysOf,
	columnNamesOf,
	countOf,
	formatOf,
	issuesField,
	refuseAnyJson,
	requesterOf,
	storageOf,
	type TransferStorage,
} from "./transfer";
import {
	expire,
	inputKeyOf,
	inSeconds,
	isCommitted,
	isExpired,
	KEPT,
	readState,
	saveRun,
	type TransferIssue,
	type TransferState,
	writeState,
} from "./transfer-state";
import type { ImportMaker, ImportRunMaker } from "./types";

/** The rows between two writes of the progress. */
const PROGRESS = 100;
const INLINE_ROWS = 1000;
const MAX_ROWS = 10_000;
const MAX_BYTES = 1_000_000;
const MAX_CELL = 10_000;
const MAX_ISSUES = 100;
/** How many ids of stored rows a state keeps, to tell that they were committed. */
const PROOF = 10;

/** `most` of `ids` at most, spread from the first to the last. */
const spreadOf = (ids: readonly unknown[], most: number): unknown[] =>
	ids.length <= most
		? [...ids]
		: Array.from(
				{ length: most },
				(_, at) => ids[Math.round((at * (ids.length - 1)) / (most - 1))],
			);

/** The key of the input of a row with the id it is stored under. */
const ID = "importedId";

/** The options `create` has, which each row is created by. */
const CREATE = ["owner", "omit", "values", "relations", "computed"] as const;

const SHARED = [
	...CREATE,
	"before",
	"dependencies",
	"throws",
	"columns",
	"mode",
	"format",
	"delimiter",
	"inlineRows",
	"maxRows",
	"maxBytes",
	"maxCellLength",
	"maxIssues",
	"job",
	"storage",
	"requester",
];

/** What `import` and `importRun` read of their options, checked. */
function planOf(
	target: UseCaseTargetInfo,
	given: Options,
	verb: "Import" | "ImportRun",
) {
	checkOptions(target, given, SHARED);
	// What the formulas of the entity give `create` holds here, as for a
	// resource: each row is created by them.
	const parts = formulaPartsOf(target.entity, "operation");
	const joined = joinedFormulaOptions(
		parts,
		"create",
		given,
		TRANSFER_TAKES.import,
	);
	if (joined.problem !== undefined) target.unavailable(joined.problem);
	// The job runs for who asked: it has no access of its own.
	const options = (
		verb === "ImportRun"
			? { ...joined.options, access: given.access }
			: joined.options
	) as Options;
	const columns = columnNamesOf(target, options);
	const { format, delimiter } = formatOf(target, options);
	const { mode = "all" } = options;
	if (mode !== "all" && mode !== "valid") {
		target.unavailable('the option mode must be "all" or "valid"');
	}
	const limits = {
		inlineRows: countOf(target, options, "inlineRows", INLINE_ROWS),
		maxRows: countOf(target, options, "maxRows", MAX_ROWS),
		maxBytes: countOf(target, options, "maxBytes", MAX_BYTES),
		maxCellLength: countOf(target, options, "maxCellLength", MAX_CELL),
		maxIssues: countOf(target, options, "maxIssues", MAX_ISSUES),
	};
	const owner = ownerOf(target, options, { self: false });
	const ids = generatesIds(target.entity) && !assignsIdsOnInsert(target.entity);
	const createOptions: Record<string, unknown> = {};
	for (const key of [...CREATE, "before", "dependencies", "throws", "errors"]) {
		if (options[key] !== undefined) createOptions[key] = options[key];
	}
	// A row that repeats a key is told by the report with its column, which the
	// exception of `errors.conflict` would not carry.
	const errors = createOptions.errors;
	if (errors !== null && typeof errors === "object") {
		const { conflict: _, ...rest } = errors as Record<string, unknown>;
		createOptions.errors = rest;
	}
	const { before } = options;
	if (typeof before === "function") {
		// The id a job stores a row under is no input of the application's.
		createOptions.before = (given: {
			readonly input: Readonly<Record<string, unknown>>;
		}) => {
			const { [ID]: _, ...input } = given.input;
			return before({ ...given, input });
		};
	}
	// What the formulas of the entity leave out of `create`, or set there, is no
	// column: a resource makes its `create` with the same.
	const leftOut = new Map<string, string>();
	for (const { name, value, origin } of parts) {
		if (name !== "create") continue;
		const {
			omit = [],
			values = {},
			owner: owned,
		} = value as {
			readonly omit?: readonly string[];
			readonly values?: Readonly<Record<string, unknown>>;
			readonly owner?: { readonly key?: string };
		};
		for (const key of [
			...omit,
			...Object.keys(values),
			...(owned === undefined ? [] : [owned.key ?? "ownerId"]),
		]) {
			leftOut.set(key, origin.formula);
		}
	}
	const created = createCompilation(
		target,
		createOptions,
		"Create",
		undefined,
		undefined,
		undefined,
		undefined,
		ids
			? {
					values: { id: `$input.${ID}` },
					input: { [ID]: optionalOf(idOf(target)) },
					response: {},
					returned: {},
					after: [],
				}
			: undefined,
	);
	const blueprint = created.blueprint as NonNullable<
		typeof created.blueprint
	> & {
		readonly properties: Readonly<Record<string, unknown>>;
	};
	const declared = (target.entity.blueprint as { readonly properties: object })
		.properties;
	for (const column of columns) {
		// A relation is written as its key with `Id`.
		const formula =
			leftOut.get(column) ??
			(Object.hasOwn(declared, column)
				? undefined
				: leftOut.get(column.replace(/Id$/, "")));
		if (formula !== undefined) {
			target.unavailable(
				`column "${column}" is left out of create by the formula "${formula}": no file gives it`,
			);
		}
		if (column === ID || !Object.hasOwn(blueprint.properties, column)) {
			target.unavailable(
				`column "${column}" is not a key of the input of create (it takes: ${Object.keys(
					blueprint.properties,
				)
					.filter((key) => key !== ID)
					.join(", ")})`,
			);
		}
	}
	/** The columns whose values no issue repeats, and no job may store. */
	const secret = new Set(
		columns.filter((column) => {
			const plan = target.fields.find((field) => field.input.key === column);
			return (
				plan !== undefined &&
				(plan.sensitive ||
					(plan.kind !== "entity" &&
						sensitivePathOf(target.entity.blueprint, [plan.key]) !== undefined))
			);
		}),
	);
	const anyJson = anyJsonKeysOf(blueprint);
	for (const column of columns) {
		refuseAnyJson(target, format, column, anyJson);
	}
	const meta = metaOf(target, options, verb);
	// The steps of `create` are checked as those of any use case, once.
	const scoped = withScopeContext(
		created.context as never,
		created.dependencies ?? {},
	);
	useCaseOf({
		...created,
		...(scoped === undefined ? {} : { context: scoped }),
		name: `${meta.name}Row`,
		response: fields(() => ({ done: BooleanProperty })),
		steps: [...created.steps.slice(0, -1), { return: { done: true } }],
	} as never);
	// A relation that is refused says which key it is of.
	const named = created.steps.slice(0, -1).map((step) => {
		const { ensure, value } = step as {
			readonly ensure?: unknown;
			readonly value?: unknown;
		};
		const key =
			ensure === undefined
				? undefined
				: /^\$(\w+)Found\b/.exec(String(value))?.[1];
		return key === undefined ? step : { ...step, details: { key } };
	});
	const written = (value: string) => [...named, { return: value }] as never[];
	const { inlineRows: _, ...held } = limits;
	const fingerprint = JSON.stringify([
		columns,
		mode,
		format,
		delimiter,
		held,
		before !== undefined,
		...CREATE.map((key) => options[key]),
	]);
	return {
		options,
		meta,
		columns,
		secret,
		format,
		delimiter,
		mode: mode as "all" | "valid",
		limits,
		owner,
		ids,
		context: created.context,
		/** The steps of `create`, giving the id of what they store. */
		steps: written("$item.id"),
		/** The same ones without the write, giving the entity they build. */
		checking: written("$built").filter(
			(step) => !Object.hasOwn(step as object, "create"),
		) as never[],
		/** What the job of `import` and its run must say alike. */
		pair: {
			entity: target.entity,
			storage: options.storage,
			columns,
			mode,
			format,
			delimiter,
			maxRows: limits.maxRows,
			maxBytes: limits.maxBytes,
			maxCellLength: limits.maxCellLength,
			maxIssues: limits.maxIssues,
			owner: owner && { context: owner.context, key: owner.plan.key },
			omit: options.omit,
			values: options.values,
			relations: options.relations,
			computed: options.computed,
			before,
			dependencies: options.dependencies,
		},
		dependencies: created.dependencies ?? {},
		json: jsonColumnsOf(blueprint as never, columns),
		blueprint,
		fingerprint,
	};
}

type Plan = ReturnType<typeof planOf>;

/** Refuses the whole file. */
const refuseFile = (source: string, message: string): never =>
	invalidUseCaseValue(
		[{ code: "invalid_value", path: ["content"], message, source }],
		source,
		"input",
	);

/** The rows of `text`, or the refusal of the file. */
function rowsOf(plan: Plan, source: string, text: string): FileRow[] {
	const { limits } = plan;
	// A character takes one byte at least.
	if (
		text.length > limits.maxBytes ||
		new TextEncoder().encode(text).length > limits.maxBytes
	) {
		return refuseFile(
			source,
			`the file has more than ${limits.maxBytes} bytes`,
		);
	}
	try {
		return readRows(
			text,
			plan.format,
			plan.delimiter,
			new Set(plan.columns),
			plan.json,
			plan.blueprint as never,
			limits,
			plan.secret.size > 0,
		);
	} catch (error) {
		if (!(error instanceof CsvRefused)) throw error;
		return refuseFile(source, `row ${error.row}: ${error.message}`);
	}
}

/** The layers whose errors are about the row, not about the application. */
const OF_A_ROW: ReadonlySet<string> = new Set([
	ExceptionLayers.Schema,
	ExceptionLayers.Property,
	ExceptionLayers.Blueprint,
	ExceptionLayers.Record,
	ExceptionLayers.Entity,
	ExceptionLayers.UseCase,
]);

/**
 * The issues of the row `error` refused; an error that is not about a row is
 * thrown. A column whose value is secret gets no message of the error.
 */
function issuesOf(
	target: UseCaseTargetInfo,
	plan: Plan,
	row: number,
	error: unknown,
): TransferIssue[] {
	// Nothing of the row is in the message: the database's may repeat it.
	if (isRefusedByStore(error)) {
		return [
			{ row, code: "RowRefused", message: "the database refused the row" },
		];
	}
	if (
		!(error instanceof Exception) ||
		error.name === UNEXPECTED_ERROR ||
		error.name === "InvalidUseCaseContext" ||
		!(
			OF_A_ROW.has(error.layer) ||
			error.name === "RepositoryUniqueViolation" ||
			// A text no database stores as it is: it names its key.
			(error.name === "InvalidRepositoryQuery" &&
				(error.details as { readonly issues?: unknown } | undefined)?.issues !==
					undefined) ||
			error.name === "RepositoryEntityNotFound"
		)
	) {
		throw error;
	}
	const columnOf = (key: unknown): string | undefined => {
		const found = target.fields.find(
			(field) => field.key === key || field.input.key === key,
		);
		const name = found?.input.key ?? key;
		return plan.columns.includes(name as string) ? (name as string) : undefined;
	};
	const issue = (
		code: string,
		message: string,
		column: string | undefined,
	): TransferIssue => ({
		row,
		...(column === undefined ? {} : { column }),
		code,
		// A message may repeat what it was given.
		message: (
			column === undefined
				? plan.secret.size > 0
				: plan.secret.has(column)
		)
			? "is not valid"
			: message,
	});
	const details = error.details as
		| {
				readonly issues?: readonly {
					readonly code: string;
					readonly path: readonly unknown[];
					readonly message: string;
				}[];
				readonly key?: unknown;
		  }
		| undefined;
	if (details?.issues?.length) {
		return details.issues.map(({ code, message, path }) =>
			issue(code, message, columnOf(path[0])),
		);
	}
	return [issue(error.name, error.message, columnOf(details?.key))];
}

/**
 * Whether the database refused the data of a row: SQLSTATE class 22 (data)
 * or 23 (integrity), or a constraint of SQLite, as the driver gives it.
 */
function isRefusedByStore(error: unknown): boolean {
	let at = error;
	for (let depth = 0; depth < 6 && at instanceof Object; depth++) {
		// A violation the repository names is told as it names it.
		if ((at as Error).name === "RepositoryUniqueViolation") return false;
		const { code, errno, cause } = at as {
			readonly code?: unknown;
			readonly errno?: unknown;
			readonly cause?: unknown;
		};
		if (
			[code, errno].some(
				(value) =>
					typeof value === "string" &&
					/^(2[23][0-9A-Z]{3}$|SQLITE_CONSTRAINT)/.test(value),
			)
		) {
			return true;
		}
		at = cause;
	}
	return false;
}

const isTakenId = (error: unknown): boolean =>
	error instanceof Exception &&
	error.name === "RepositoryUniqueViolation" &&
	(error.details as { readonly key?: unknown }).key === "id";

interface Outcome {
	stored: number;
	failed: number;
	readonly issues: TransferIssue[];
	truncated: boolean;
	/** Ids of rows that were stored, the first of them. */
	proof: unknown[];
}

interface Run {
	readonly dependencies: RunOptions["dependencies"];
	/** That of the call, which the steps of each row read. */
	readonly context?: unknown;
	/** The id of each row, by its position. */
	readonly ids?: readonly unknown[] | undefined;
	/** Whether an earlier attempt may have stored rows. */
	readonly again?: boolean;
	readonly progress?: (rows: number) => Promise<void>;
}

type Call = (input: unknown) => Promise<unknown>;

/** Stores the rows by the mode of `plan`. */
async function storeRows(
	target: UseCaseTargetInfo,
	plan: Plan,
	rows: readonly FileRow[],
	{ dependencies, context, ids, again, progress }: Run,
): Promise<Outcome> {
	const outcome: Outcome = {
		stored: 0,
		failed: 0,
		issues: [],
		truncated: false,
		proof: [],
	};
	const prove = (id: unknown): void => {
		if (id !== undefined) outcome.proof.push(id);
	};
	const atomic = atomicOf(dependencies, "repository");
	const repository = dependencies.repository as Record<string, unknown>;
	const refuse = (issues: readonly TransferIssue[]): void => {
		outcome.failed++;
		for (const issue of issues) {
			if (outcome.issues.length === plan.limits.maxIssues) {
				outcome.truncated = true;
				return;
			}
			outcome.issues.push(issue);
		}
	};
	const inputOf = (row: FileRow, at: number) =>
		ids?.[at] === undefined ? row.values : { ...row.values, [ID]: ids[at] };
	/** Whether the row `at` was stored by an attempt before this one. */
	const isStored = async (at: number): Promise<boolean> =>
		again === true &&
		ids?.[at] !== undefined &&
		(await (repository.findById as Call)(ids[at])) !== undefined;

	/**
	 * One row, in a transaction of its own: what `call` gives, or `undefined`
	 * when the row was refused.
	 */
	const write = async (
		row: FileRow,
		at: number,
		call: Call,
	): Promise<{ readonly given: unknown } | undefined> => {
		if (row.issue) {
			refuse([row.issue]);
			return undefined;
		}
		try {
			return { given: await atomic.run(() => call(inputOf(row, at))) };
		} catch (error) {
			// Stored under its id by another run of this job, or by an earlier
			// one and deleted since.
			if (
				ids?.[at] !== undefined &&
				((again === true && isTakenId(error)) ||
					(await (repository.findById as Call)?.(ids[at])) !== undefined)
			) {
				return { given: ids[at] };
			}
			refuse(issuesOf(target, plan, row.row, error));
			return undefined;
		}
	};
	const each = async (
		run: (row: FileRow, at: number) => Promise<void>,
	): Promise<void> => {
		for (const [at, row] of rows.entries()) {
			if (await isStored(at)) {
				outcome.stored++;
				prove(ids?.[at]);
			} else await run(row, at);
			if ((at + 1) % PROGRESS === 0) await progress?.(at + 1);
		}
	};
	const rowCall =
		(steps: never[]): Call =>
		async (input) => {
			const parsed = (plan.blueprint as AnyBlueprint).safeParse(input);
			if (parsed.issues) {
				invalidUseCaseValue(parsed.issues, String(plan.meta.name), "input");
			}
			return executeSteps.call(
				{
					input: parsed.value,
					context,
					constructor: { useCaseName: String(plan.meta.name), steps },
				},
				dependencies,
			);
		};
	const create = rowCall(plan.steps);
	const check = rowCall(plan.checking);
	const store = async (row: FileRow, at: number): Promise<boolean> => {
		const made = await write(row, at, create);
		if (made === undefined) return false;
		outcome.stored++;
		prove(made.given);
		return true;
	};

	if (plan.mode === "valid") {
		await each(async (row, at) => {
			await store(row, at);
		});
		return outcome;
	}

	if (atomic.transactional) {
		let refused = false;
		try {
			await atomic.run(async () => {
				await each(async (row, at) => {
					await store(row, at);
				});
				if (outcome.failed > 0) {
					refused = true;
					throw new Error("the import stores nothing");
				}
			});
		} catch (error) {
			if (!refused) throw error;
			outcome.stored = 0;
			outcome.proof = [];
		}
		return outcome;
	}

	// No transaction: every row is checked before any is stored, by the keys
	// of the entity it would be, which a value of the file may not be yet.
	const seen = new Map(
		target.uniqueKeys.map((key) => [key, new Set<string>()]),
	);
	const pending: [FileRow, number][] = [];
	await each(async (row, at) => {
		const checked = await write(row, at, check);
		if (checked === undefined) return;
		const built = checked.given as Readonly<Record<string, unknown>>;
		const taken: TransferIssue[] = [];
		for (const [key, known] of seen) {
			const held = built[key];
			const value =
				target.fields.find((field) => field.key === key)?.kind === "entity"
					? (held as { readonly id?: unknown } | undefined)?.id
					: held;
			if (value === undefined || value === null) continue;
			const find = repository[
				key === "id" ? "findById" : `findBy${capitalize(key)}`
			] as Call | undefined;
			const other = (await find?.(value)) as
				| { readonly id?: unknown }
				| undefined;
			const text = JSON.stringify(value);
			const column = target.fields.find((field) => field.key === key)?.input
				.key;
			if (
				known.has(text) ||
				(other !== undefined && !(ids && other.id === ids[at]))
			) {
				taken.push({
					row: row.row,
					...(column !== undefined && plan.columns.includes(column)
						? { column }
						: {}),
					code: "RepositoryUniqueViolation",
					message: "is taken",
				});
			}
			known.add(text);
		}
		if (taken.length > 0) refuse(taken);
		else pending.push([row, at]);
	});
	if (outcome.failed === 0) {
		for (const [row, at] of pending) {
			// A row refused now was taken since it was checked: it stops here.
			if (!(await store(row, at))) break;
		}
	}
	return outcome;
}

const reportFields = () => ({
	status: StringProperty,
	id: optionalOf(StringProperty),
	rows: optionalOf(Integer),
	stored: optionalOf(Integer),
	failed: optionalOf(Integer),
	issues: issuesField(),
	truncated: optionalOf(BooleanProperty),
});

/** Creates an entity for each row of a file. */
export const import_ = useCasePluginOf<"import", ImportMaker>("import", {
	description:
		"An entity per row of a file, by the rules of create. Experimental.",
	requires: { actions: ["create"] },
	compile: (target, options) => {
		const plan = planOf(target, options, "Import");
		const { meta, limits, owner } = plan;
		const source = String(meta.name);
		const { job } = options;
		if (job !== undefined && (typeof job !== "string" || job === "")) {
			target.unavailable("the option job must name a job of the application");
		}
		const requester = requesterOf(target, options, owner);
		const storage = job === undefined ? undefined : storageOf(target, options);
		if (job !== undefined) {
			if (requester === undefined) {
				target.unavailable(
					"a job needs who the import belongs to: give the option owner, or requester: { context }",
				);
			}
			if (plan.secret.size > 0) {
				target.unavailable(
					`column "${[...plan.secret][0]}" is sensitive, and a job would keep the file as it is: leave out job`,
				);
			}
			if (!target.actions.includes("findById")) {
				target.unavailable(
					"a job needs findById, to tell which rows are stored when it is tried again",
				);
			}
		}

		const run = async (
			{ content }: Readonly<{ content: string }>,
			{ context, dependencies }: RunOptions & { readonly context?: unknown },
		) => {
			const rows = rowsOf(plan, source, content);
			if (rows.length <= limits.inlineRows) {
				const { proof: _, ...outcome } = await storeRows(target, plan, rows, {
					dependencies,
					context,
				});
				return { answer: { status: "done", rows: rows.length, ...outcome } };
			}
			if (job === undefined || requester === undefined) {
				return refuseFile(
					source,
					`the file has more than ${limits.inlineRows} rows`,
				);
			}
			const files = dependencies.files as TransferStorage;
			const known = (context ?? {}) as Readonly<Record<string, unknown>>;
			const id = crypto.randomUUID();
			const tenant = target.scope && known[target.scope.context];
			await files.put(inputKeyOf(id), new Blob([content]), {
				contentType: "text/plain; charset=utf-8",
			});
			const generate = (
				target.entity as unknown as {
					readonly [EntityClock]: { readonly generateId?: () => unknown };
				}
			)[EntityClock].generateId;
			await writeState(files, {
				id,
				kind: "import",
				entity: target.entityName,
				requester: known[requester.context],
				...(owner ? { owner: known[owner.context] } : {}),
				...(target.scope ? { tenant } : {}),
				status: "queued",
				expiresAt: inSeconds(KEPT),
				rows: 0,
				total: rows.length,
				fingerprint: plan.fingerprint,
				...(plan.ids && generate ? { ids: rows.map(() => generate()) } : {}),
			});
			return {
				job: {
					transfer: id,
					...(target.scope ? { [target.scope.context]: tenant } : {}),
					...(owner ? { [owner.context]: known[owner.context] } : {}),
				},
				answer: { status: "queued", id, rows: rows.length },
			};
		};

		const context = {
			...((plan.context as { readonly properties?: object } | undefined)
				?.properties ?? {}),
			...(requester ? { [requester.context]: requester.field } : {}),
		} as Record<string, never>;
		const compiled = {
			...meta,
			// The content may hold anything, so no job and no limit keeps it.
			blueprint: ownInputOf(
				fields(() => ({
					content: StringProperty.with({ max: limits.maxBytes }),
				})),
				plan.secret.size > 0 ? ["content"] : [],
			),
			response: fields(reportFields),
			...(Object.keys(context).length > 0
				? { context: fields(() => context) }
				: {}),
			dependencies: {
				...plan.dependencies,
				...(storage ? { files: storage } : {}),
			},
			steps: [
				{ run: "importRows", fn: run, args: ["$input"], as: "plan" },
				...(job === undefined
					? []
					: [
							{
								enqueue: job,
								input: "$plan.job",
								when: { exists: "$plan.job" },
							},
						]),
				{ return: "$plan.answer" },
			],
		} satisfies UseCaseCompilation;
		compiledPairs.set(compiled, {
			kind: "import",
			side: "ask",
			job: job as string | undefined,
			options: plan.pair,
		});
		return compiled;
	},
});

/** Stores the rows of an `import` that was too large to answer at once: the run of its job. */
export const importRun = useCasePluginOf<"importRun", ImportRunMaker>(
	"importRun",
	{
		description: "The run of the job of import. Experimental.",
		requires: { actions: ["create"] },
		compile: (target, options) => {
			noRoute(target, options);
			const plan = planOf(target, options, "ImportRun");
			const storage = storageOf(target, options);
			const { meta, owner } = plan;
			const source = String(meta.name);
			if (plan.secret.size > 0) {
				target.unavailable(
					`column "${[...plan.secret][0]}" is sensitive, and a job would keep the file as it is`,
				);
			}
			if (!target.actions.includes("findById")) {
				target.unavailable(
					"a job needs findById, to tell which rows are stored when it is tried again",
				);
			}
			const notFound = errorOf(
				target,
				plan.options,
				"notFound",
				UseCaseEntityNotFound,
			);

			const run = async (
				{ transfer }: Readonly<{ transfer: string }>,
				{ context, dependencies }: RunOptions & { readonly context?: unknown },
			) => {
				const files = dependencies.files as TransferStorage;
				const state = await readState(files, transfer);
				const known = (context ?? {}) as Readonly<Record<string, unknown>>;
				const refused = () => new notFound({ source });
				if (
					state?.kind !== "import" ||
					state.entity !== target.entityName ||
					(target.scope && state.tenant !== known[target.scope.context]) ||
					(owner &&
						(state.owner === undefined || state.owner !== known[owner.context]))
				) {
					throw refused();
				}
				if (isExpired(state)) {
					if (state.status !== "expired") await expire(files, state);
					return;
				}
				const { repository } = dependencies;
				const stands = (found: TransferState) => isCommitted(repository, found);
				// The command of the run that said done may not have committed.
				if (state.status === "done" && (await stands(state))) return;
				const running: TransferState = {
					...state,
					status: "running",
					attempts: (state.attempts ?? 0) + 1,
					rows: 0,
					stored: undefined,
					failed: undefined,
					issues: undefined,
					truncated: undefined,
					error: undefined,
					proof: undefined,
					confirmed: undefined,
					expiresAt: inSeconds(KEPT),
				};
				if (state.fingerprint !== plan.fingerprint) {
					await saveRun(
						files,
						{
							...running,
							status: "failed",
							error: "the job was declared with other options than the import",
						},
						stands,
					);
					throw refused();
				}
				const input = await files.get(inputKeyOf(state.id));
				if (input === undefined || (plan.ids && !state.ids)) {
					// No attempt can store these rows any more.
					await saveRun(
						files,
						{ ...running, status: "failed", error: "the file is not there" },
						stands,
					);
					throw refused();
				}
				await saveRun(files, running, stands);
				try {
					const rows = rowsOf(plan, source, await input.text());
					const outcome = await storeRows(target, plan, rows, {
						dependencies,
						context,
						ids: state.ids,
						again: running.attempts !== 1,
						progress: async (read) => {
							running.rows = read;
							await saveRun(files, running, stands);
						},
					});
					await saveRun(
						files,
						{
							...running,
							status: "done",
							rows: rows.length,
							...outcome,
							proof: spreadOf(outcome.proof, PROOF),
							expiresAt: inSeconds(KEPT),
						},
						stands,
					);
				} catch (error) {
					await saveRun(
						files,
						{ ...running, status: "failed", error: "the job failed" },
						stands,
					);
					throw error;
				}
			};

			const compiled = runCompilation(
				target,
				meta,
				notFound,
				storage,
				run,
				owner ? { [owner.context]: owner.field } : {},
			);
			const paired = {
				...compiled,
				dependencies: { ...plan.dependencies, files: storage },
			};
			compiledPairs.set(paired, {
				kind: "import",
				side: "run",
				options: plan.pair,
			});
			return paired;
		},
	},
);
