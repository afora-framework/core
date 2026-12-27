/**
 * `import`, the rows of a file through the rules of `create`, and `importRun`,
 * the job that stores those of a large one.
 */
import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import type { AnyBlueprint } from "../../core/blueprint/types/blueprint.interface";
import {
	assignsIdsOnInsert,
	EntityClock,
	generatesIds,
} from "../../core/entity/abstract-entity";
import { ExceptionLayers } from "../../core/exception/enums/exception-layers";
import { Exception, UNEXPECTED_ERROR } from "../../core/exception/exception";
import { ownInputOf } from "../../core/record/mask";
import { sensitivePathOf } from "../../core/record/sensitive";
import { atomicOf } from "../../core/use-case/atomic";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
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
	columnNamesOf,
	countOf,
	formatOf,
	inputKeyOf,
	inSeconds,
	readState,
	requesterOf,
	storageOf,
	type TransferIssue,
	type TransferState,
	type TransferStorage,
	writeState,
} from "./transfer";
import type { ImportMaker, ImportRunMaker } from "./types";

/** The rows between two writes of the progress. */
const PROGRESS = 100;
const INLINE_ROWS = 1000;
const MAX_ROWS = 10_000;
const MAX_BYTES = 1_000_000;
const MAX_CELL = 10_000;
const MAX_ISSUES = 100;
/** How long the state of a finished import is read, in seconds. */
const KEPT = 86_400;

/** The key of the input of a row with the id it is stored under. */
const ID = "importedId";

/** The options `create` has, which each row is created by. */
const CREATE = ["owner", "omit", "values", "relations", "computed"] as const;

const SHARED = [
	...CREATE,
	"before",
	"dependencies",
	"throws",
	"errors",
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
	options: Options,
	verb: "Import" | "ImportRun",
) {
	checkOptions(target, options, SHARED);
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
	for (const column of columns) {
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
	// `importRun` takes the options of its `import`, a name among them.
	const meta = metaOf(
		target,
		verb === "ImportRun" && options.name !== undefined
			? { ...options, name: `${options.name}Run` }
			: options,
		verb,
	);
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
	const steps = [...created.steps.slice(0, -1), { return: null }] as never[];
	const fingerprint = JSON.stringify([
		columns,
		mode,
		format,
		delimiter,
		limits.maxCellLength,
		...CREATE.map((key) => options[key]),
	]);
	return {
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
		/** The steps of `create`, and the same ones without the write. */
		steps,
		checking: steps.filter(
			(step) => !Object.hasOwn(step as object, "create"),
		) as never[],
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
	if (
		!(error instanceof Exception) ||
		error.name === UNEXPECTED_ERROR ||
		error.name === "InvalidUseCaseContext" ||
		!(
			OF_A_ROW.has(error.layer) ||
			error.name === "RepositoryUniqueViolation" ||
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

const isTakenId = (error: unknown): boolean =>
	error instanceof Exception &&
	error.name === "RepositoryUniqueViolation" &&
	(error.details as { readonly key?: unknown }).key === "id";

interface Outcome {
	stored: number;
	failed: number;
	readonly issues: TransferIssue[];
	truncated: boolean;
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

	/** One row, in a transaction of its own; `false` when it was refused. */
	const write = async (
		row: FileRow,
		at: number,
		call: Call,
	): Promise<boolean> => {
		if (row.issue) {
			refuse([row.issue]);
			return false;
		}
		try {
			await atomic.run(() => call(inputOf(row, at)));
			return true;
		} catch (error) {
			// Stored by an earlier attempt, and deleted since.
			if (again === true && isTakenId(error)) return true;
			refuse(issuesOf(target, plan, row.row, error));
			return false;
		}
	};
	const each = async (
		run: (row: FileRow, at: number) => Promise<void>,
	): Promise<void> => {
		for (const [at, row] of rows.entries()) {
			if (await isStored(at)) outcome.stored++;
			else await run(row, at);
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

	if (plan.mode === "valid") {
		await each(async (row, at) => {
			if (await write(row, at, create)) outcome.stored++;
		});
		return outcome;
	}

	if (atomic.transactional) {
		let refused = false;
		try {
			await atomic.run(async () => {
				await each(async (row, at) => {
					if (await write(row, at, create)) outcome.stored++;
				});
				if (outcome.failed > 0) {
					refused = true;
					throw new Error("the import stores nothing");
				}
			});
		} catch (error) {
			if (!refused) throw error;
			outcome.stored = 0;
		}
		return outcome;
	}

	// No transaction: every row is checked before any is stored.
	const unique = target.fields.filter(
		(field) =>
			target.uniqueKeys.includes(field.key) &&
			plan.columns.includes(field.input.key),
	);
	const seen = new Map(unique.map((field) => [field.key, new Set<unknown>()]));
	const pending: [FileRow, number][] = [];
	await each(async (row, at) => {
		if (!(await write(row, at, check))) return;
		const taken: TransferIssue[] = [];
		for (const { key, input } of unique) {
			const value = row.values[input.key];
			if (value === undefined) continue;
			const find = repository[`findBy${capitalize(key)}`] as Call | undefined;
			const known = seen.get(key) as Set<unknown>;
			if (known.has(value) || (await find?.(value)) !== undefined) {
				taken.push({
					row: row.row,
					column: input.key,
					code: "RepositoryUniqueViolation",
					message: "is taken",
				});
			}
			known.add(value);
		}
		if (taken.length > 0) refuse(taken);
		else pending.push([row, at]);
	});
	if (outcome.failed === 0) {
		for (const [row, at] of pending) {
			// A row refused now was taken since it was checked: it stops here.
			if (!(await write(row, at, create))) break;
			outcome.stored++;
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
	issues: optionalOf(
		listOf(
			fields(() => ({
				row: Integer,
				column: optionalOf(StringProperty),
				code: StringProperty,
				message: StringProperty,
			})),
		) as never,
	),
	truncated: optionalOf(BooleanProperty),
});

/** Creates an entity for each row of a file. */
export const import_ = useCasePluginOf<"import", ImportMaker>("import", {
	description:
		"Creates an entity for each row of a CSV or JSON Lines file, by the rules of create, and tells the refused ones by row and column; past inlineRows, by a job. Experimental.",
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
			if (plan.ids && !target.actions.includes("findById")) {
				target.unavailable(
					"a job needs findById, to store no row twice when it is tried again",
				);
			}
		}

		const run = async (
			{ content }: Readonly<{ content: string }>,
			{ context, dependencies }: RunOptions & { readonly context?: unknown },
		) => {
			const rows = rowsOf(plan, source, content);
			if (rows.length <= limits.inlineRows) {
				const outcome = await storeRows(target, plan, rows, {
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
				...(target.scope ? { tenant } : {}),
				status: "queued",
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
		return {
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
	},
});

/** Stores the rows of an `import` that was too large to answer at once: the run of its job. */
export const importRun = useCasePluginOf<"importRun", ImportRunMaker>(
	"importRun",
	{
		description:
			"Stores the rows of an import that was too large to store at once: the run of its job, refused when called otherwise. Experimental.",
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
			if (plan.ids && !target.actions.includes("findById")) {
				target.unavailable(
					"a job needs findById, to store no row twice when it is tried again",
				);
			}
			const notFound = errorOf(
				target,
				options,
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
				if (
					state?.kind !== "import" ||
					state.entity !== target.entityName ||
					(target.scope && state.tenant !== known[target.scope.context]) ||
					(owner && state.requester !== known[owner.context]) ||
					state.fingerprint !== plan.fingerprint
				) {
					throw new notFound({ source });
				}
				if (state.status === "done") return;
				const input = await files.get(inputKeyOf(state.id));
				if (input === undefined) throw new notFound({ source });
				const again = (state.attempts ?? 0) > 0;
				const running: TransferState = {
					...state,
					status: "running",
					attempts: (state.attempts ?? 0) + 1,
				};
				await writeState(files, running);
				try {
					const rows = rowsOf(plan, source, await input.text());
					const outcome = await storeRows(target, plan, rows, {
						dependencies,
						context,
						ids: state.ids,
						again,
						progress: async (read) => {
							running.rows = read;
							await writeState(files, running);
						},
					});
					await writeState(files, {
						...running,
						status: "done",
						rows: rows.length,
						...outcome,
						ids: undefined,
						expiresAt: inSeconds(KEPT),
					});
				} catch (error) {
					await writeState(files, {
						...running,
						status: "failed",
						error: "the job failed",
					});
					throw error;
				}
				await files.delete(inputKeyOf(state.id));
			};

			const compiled = runCompilation(
				target,
				meta,
				notFound,
				storage,
				run,
				owner ? { [owner.context]: owner.field } : {},
			);
			return {
				...compiled,
				dependencies: { ...plan.dependencies, files: storage },
			};
		},
	},
);
