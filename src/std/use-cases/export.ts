/**
 * `export`, the listing of `list` as a file, `exportRun`, the job that makes
 * a large one, and the walk they share.
 */
import { optionalOf } from "../../core/blueprint/optional";
import { isEncryptedKey } from "../../core/entity/encrypted";
import { formulaPartsOf } from "../../core/formula/entity";
import {
	joinedFormulaOptions,
	TRANSFER_TAKES,
} from "../../core/formula/resource";
import { ownInputOf } from "../../core/record/mask";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { compiledPairs } from "../../core/use-case/job-pair";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import {
	BooleanProperty,
	Integer,
	StringProperty,
} from "../properties/primitives";
import type { RunOptions } from "./auth";
import { listingOf } from "./crud";
import { encodeRow } from "./csv";
import { matchedOf } from "./list-filter";
import {
	checkOptions,
	errorOf,
	fields,
	metaOf,
	type Options,
	OWNER_KEY,
} from "./shared";
import {
	anyJsonKeysOf,
	CONTENT_TYPES,
	type Column,
	columnNamesOf,
	columnValueOf,
	countOf,
	exportColumnOf,
	formatOf,
	refuseAnyJson,
	requesterOf,
	scopeFieldOf,
	storageOf,
	type TransferFormat,
	type TransferStorage,
} from "./transfer";
import {
	expire,
	fileKeyOf,
	inSeconds,
	isExpired,
	KEPT,
	readState,
	saveRun,
	type TransferState,
	writeState,
} from "./transfer-state";
import type { ExportMaker, ExportRunMaker } from "./types";

/** The rows read at once. */
const PAGE = 500;
const INLINE_ROWS = 1000;
const MAX_ROWS = 100_000;
const MAX_BYTES = 50_000_000;
const MAX_EXPIRES_IN = 604_800;

interface Cursor {
	findCursor(query: {
		readonly where: unknown;
		readonly orderBy: unknown;
		readonly limit: number;
		readonly after?: string;
	}): Promise<{
		readonly items: readonly { toJSON(): Record<string, unknown> }[];
		readonly next: string | undefined;
	}>;
}

interface Written {
	readonly parts: string[];
	rows: number;
	/** Why it stopped before the end. */
	over?: "rows" | "bytes";
}

/**
 * The rows `where` matches as the lines of a file, read a page at a time:
 * never more than `maxRows`, nor than `maxBytes` characters.
 */
async function linesOf(
	repository: Cursor,
	where: unknown,
	orderBy: unknown,
	columns: readonly Column[],
	format: TransferFormat,
	delimiter: string,
	{ maxRows, maxBytes }: { maxRows: number; maxBytes: number },
	read?: (rows: number) => Promise<void>,
): Promise<Written> {
	const written: Written = {
		// The mark that tells a spreadsheet the file is UTF-8.
		parts:
			format === "csv"
				? [
						`\ufeff${encodeRow(
							columns.map((column) => column.name),
							delimiter,
						)}`,
					]
				: [],
		rows: 0,
	};
	let bytes = 0;
	let after: string | undefined;
	do {
		const page = await repository.findCursor({
			where,
			orderBy,
			limit: Math.min(PAGE, maxRows + 1),
			...(after === undefined ? {} : { after }),
		});
		let text = "";
		for (const item of page.items) {
			if (written.rows === maxRows) {
				written.over = "rows";
				return written;
			}
			const data = item.toJSON();
			const values = columns.map((column) => columnValueOf(column, data));
			text +=
				format === "csv"
					? encodeRow(values, delimiter)
					: `${JSON.stringify(
							Object.fromEntries(
								columns.map((column, at) => [column.name, values[at]]),
							),
						)}\n`;
			written.rows++;
		}
		bytes += text.length;
		if (bytes > maxBytes) {
			written.over = "bytes";
			return written;
		}
		written.parts.push(text);
		after = page.next;
		await read?.(written.rows);
	} while (after !== undefined);
	return written;
}

/** The orders as they take effect, to compare those of the two halves. */
const ordersOf = (orderBy: unknown): unknown =>
	(orderBy as readonly Readonly<Record<string, unknown>>[]).map((order) => ({
		...order,
		direction: order.direction ?? "asc",
	}));

const nameOfFile = (entity: string, format: TransferFormat): string =>
	`${entity.replace(/[^A-Za-z0-9_-]/g, "")}.${format}`;

const readsByCursor = (target: UseCaseTargetInfo): void => {
	if (!target.actions.includes("findCursor")) {
		target.unavailable(
			"the repository must declare findCursor, which reads the rows without holding them all",
		);
	}
};

/** The listing of `list` as a CSV or JSON Lines file. */
export const export_ = useCasePluginOf<"export", ExportMaker>("export", {
	description:
		"A listing as a CSV or JSON Lines file; a job past inlineRows. Experimental.",
	requires: {
		actions: ["findCursor"],
		reads: { repository: [OWNER_KEY, { option: "orderBy.key" }] },
	},
	compile: (target, given) => {
		readsByCursor(target);
		checkOptions(target, given, [
			"owner",
			"where",
			"filter",
			"search",
			"orderBy",
			"columns",
			"format",
			"delimiter",
			"inlineRows",
			"job",
			"storage",
			"requester",
		]);
		// What the formulas of the entity give `list` holds here: the file has
		// the rows its listing would.
		const joined = joinedFormulaOptions(
			formulaPartsOf(target.entity, "operation"),
			"list",
			given,
			TRANSFER_TAKES.export,
		);
		if (joined.problem !== undefined) target.unavailable(joined.problem);
		const options = joined.options as Options;
		const { owner, filters, meta, optional, search, orderBy } = listingOf(
			target,
			options,
			"Export",
		);
		const columns = columnNamesOf(target, options).map((name) =>
			exportColumnOf(target, name),
		);
		const { format, delimiter } = formatOf(target, options);
		const anyJson = anyJsonKeysOf(target.entity.blueprint);
		for (const { name, plan } of columns) {
			refuseAnyJson(
				target,
				format,
				name,
				new Set(anyJson.has(plan.key) ? [name] : []),
			);
		}
		const inlineRows = countOf(target, options, "inlineRows", INLINE_ROWS);
		const { job } = options;
		if (job !== undefined && (typeof job !== "string" || job === "")) {
			target.unavailable("the option job must name a job of the application");
		}
		const requester = requesterOf(target, options, owner);
		const storage = job === undefined ? undefined : storageOf(target, options);
		if (job !== undefined && requester === undefined) {
			target.unavailable(
				"a job needs who the file belongs to: give the option owner, or requester: { context }",
			);
		}
		const source = String(meta.name);
		const tooMany = (): never =>
			invalidUseCaseValue(
				[
					{
						code: "invalid_value",
						path: [],
						message: `more than ${inlineRows} rows match: narrow the filters`,
						source,
					},
				],
				source,
				"input",
			);

		const run = async (
			input: Readonly<Record<string, unknown>>,
			{ context, dependencies }: RunOptions & { readonly context?: unknown },
		) => {
			const known = (context ?? {}) as Readonly<Record<string, unknown>>;
			const where = {
				...optional?.whereOf(input),
				...search?.whereOf(input),
				...Object.fromEntries(
					filters.map((plan) => [
						plan.key,
						matchedOf(source, input, plan.input.key),
					]),
				),
				...(owner ? { [owner.plan.key]: known[owner.context] } : {}),
			};
			const written = await linesOf(
				dependencies.repository as Cursor,
				where,
				orderBy,
				columns,
				format,
				delimiter,
				{ maxRows: inlineRows, maxBytes: MAX_BYTES },
			);
			if (!written.over) {
				return {
					answer: {
						status: "ready",
						filename: nameOfFile(target.entityName, format),
						contentType: CONTENT_TYPES[format],
						content: written.parts.join(""),
						rows: written.rows,
					},
				};
			}
			if (job === undefined || requester === undefined) return tooMany();
			const id = crypto.randomUUID();
			const tenant = target.scope && known[target.scope.context];
			await writeState(dependencies.storage as TransferStorage, {
				id,
				kind: "export",
				entity: target.entityName,
				requester: known[requester.context],
				...(owner ? { owner: known[owner.context] } : {}),
				...(target.scope ? { tenant } : {}),
				status: "queued",
				rows: 0,
				expiresAt: inSeconds(KEPT),
				fingerprint: JSON.stringify([format, delimiter]),
				where,
				columns: columns.map((column) => column.name),
			});
			return {
				job: {
					transfer: id,
					...(target.scope ? { [target.scope.context]: tenant } : {}),
				},
				answer: { status: "queued", id },
			};
		};

		const contextKeys: Record<string, never> = {};
		if (owner) contextKeys[owner.context] = owner.field as never;
		if (requester) contextKeys[requester.context] = requester.field as never;
		const compiled = {
			...meta,
			blueprint: ownInputOf(
				fields(() => ({
					...Object.fromEntries(
						filters.map((plan) => [plan.input.key, plan.input.field]),
					),
					...optional?.input,
					...search?.input,
				})),
			),
			response: fields(() => ({
				status: StringProperty,
				id: optionalOf(StringProperty),
				filename: optionalOf(StringProperty),
				contentType: optionalOf(StringProperty),
				content: optionalOf(StringProperty),
				rows: optionalOf(Integer),
			})),
			...(Object.keys(contextKeys).length > 0
				? { context: fields(() => contextKeys) }
				: {}),
			dependencies: {
				repository: target.repository,
				...(storage ? { storage } : {}),
			},
			steps: [
				{ run: "exportRows", fn: run, args: ["$input"], as: "plan" },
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
			kind: "export",
			side: "ask",
			job: job as string | undefined,
			options: {
				entity: target.entity,
				storage: options.storage,
				format,
				delimiter,
				orderBy: ordersOf(orderBy),
			},
		});
		return compiled;
	},
});

/** Makes the file of an `export` that was too large to answer at once: the run of its job. */
export const exportRun = useCasePluginOf<"exportRun", ExportRunMaker>(
	"exportRun",
	{
		description: "The run of the job of export. Experimental.",
		requires: {
			actions: ["findCursor"],
			reads: { repository: [{ option: "orderBy.key" }] },
		},
		compile: (target, options) => {
			readsByCursor(target);
			checkOptions(target, options, [
				"storage",
				"format",
				"delimiter",
				"orderBy",
				"maxRows",
				"maxBytes",
				"expiresIn",
			]);
			noRoute(target, options);
			const storage = storageOf(target, options);
			const { format, delimiter } = formatOf(target, options);
			const maxRows = countOf(target, options, "maxRows", MAX_ROWS);
			const maxBytes = countOf(target, options, "maxBytes", MAX_BYTES);
			const expiresIn = countOf(
				target,
				options,
				"expiresIn",
				3600,
				MAX_EXPIRES_IN,
			);
			// The order of the listing a formula gives, as that of `export`: the
			// rest is kept in the state of the transfer.
			const joined = joinedFormulaOptions(
				formulaPartsOf(target.entity, "operation").map((part) => ({
					...part,
					value:
						(part.value as Options).orderBy === undefined
							? {}
							: { orderBy: (part.value as Options).orderBy },
				})),
				"list",
				options,
				TRANSFER_TAKES.export,
			);
			if (joined.problem !== undefined) target.unavailable(joined.problem);
			const { orderBy = [{ key: "createdAt", direction: "desc" }] } =
				joined.options as Options;
			if (!Array.isArray(orderBy) || orderBy.some((order) => !isPlain(order))) {
				target.unavailable("the option orderBy must be a list of orders");
			}
			const encrypted = (orderBy as readonly { readonly key: string }[]).find(
				({ key }) => isEncryptedKey(target.entity, key),
			);
			if (encrypted) {
				target.unavailable(`orderBy "${encrypted.key}" is encrypted`);
			}
			const meta = metaOf(target, options, "ExportRun");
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
				const files = dependencies.storage as TransferStorage;
				const found = await readState(files, transfer);
				const known = (context ?? {}) as Readonly<Record<string, unknown>>;
				const refused = () => new notFound({ source: String(meta.name) });
				if (
					found?.kind !== "export" ||
					found.entity !== target.entityName ||
					(target.scope && found.tenant !== known[target.scope.context])
				) {
					throw refused();
				}
				if (isExpired(found)) {
					if (found.status !== "expired") await expire(files, found);
					return;
				}
				if (found.status === "done") return;
				// A filter that is not there is never read as no filter.
				if (
					!isPlain(found.where) ||
					found.requester === undefined ||
					!found.columns?.length
				) {
					throw refused();
				}
				const state: TransferState = {
					...found,
					status: "running",
					rows: 0,
					error: undefined,
					attempts: (found.attempts ?? 0) + 1,
					expiresAt: inSeconds(KEPT),
				};
				if (found.fingerprint !== JSON.stringify([format, delimiter])) {
					await saveRun(files, {
						...state,
						status: "failed",
						error: "the job was declared with other options than the export",
					});
					throw refused();
				}
				const progress = async (rows: number): Promise<void> => {
					state.rows = rows;
					await saveRun(files, state);
				};
				try {
					await progress(0);
					const written = await linesOf(
						dependencies.repository as Cursor,
						state.where,
						orderBy,
						(state.columns ?? []).map((name) => exportColumnOf(target, name)),
						format,
						delimiter,
						{ maxRows, maxBytes },
						progress,
					);
					state.rows = written.rows;
					state.expiresAt = inSeconds(expiresIn);
					if (written.over) {
						state.status = "failed";
						state.error =
							written.over === "rows"
								? `more than ${maxRows} rows match`
								: `the file would be larger than ${maxBytes} characters`;
					} else {
						// Another run of this transfer ended first, or it expired:
						// its file stays, or there is to be none.
						const now = (await readState(files, state.id))?.status;
						if (now === "done" || now === "expired") return;
						const contentType = CONTENT_TYPES[format];
						await files.put(
							fileKeyOf(state.id),
							new Blob(written.parts, { type: contentType }),
							{ contentType },
						);
						state.status = "done";
						state.file = {
							name: nameOfFile(target.entityName, format),
							contentType,
						};
					}
					// It may have expired as the file was stored.
					if (
						!(await saveRun(files, state)) &&
						(await readState(files, state.id))?.status === "expired"
					) {
						await files.delete(fileKeyOf(state.id));
					}
				} catch (error) {
					// The job is tried again, and says so until it is.
					await saveRun(files, {
						...state,
						status: "failed",
						error: "the job failed",
						expiresAt: inSeconds(KEPT),
					});
					throw error;
				}
			};

			const compiled = runCompilation(target, meta, notFound, storage, run);
			compiledPairs.set(compiled, {
				kind: "export",
				side: "run",
				options: {
					entity: target.entity,
					storage: options.storage,
					format,
					delimiter,
					orderBy: ordersOf(orderBy),
				},
			});
			return compiled;
		},
	},
);

/** Refuses a route: nobody calls the run of a job over HTTP. */
export function noRoute(target: UseCaseTargetInfo, options: Options): void {
	if (options.route !== undefined) {
		target.unavailable(
			"it is the run of a job, which nobody calls over HTTP: it has no route",
		);
	}
}

/**
 * What the run of a job takes, `{ transfer }` and the keys of its context,
 * and does: it is refused when no job calls it.
 */
export function runCompilation(
	target: UseCaseTargetInfo,
	meta: ReturnType<typeof metaOf>,
	refused: UseCaseCompilation["errors"] extends infer Errors
		? Errors extends readonly (infer One)[]
			? One
			: never
		: never,
	storage: NonNullable<UseCaseCompilation["dependencies"]>[string],
	run: (...args: never[]) => Promise<unknown>,
	contextKeys: Readonly<Record<string, unknown>> = {},
): UseCaseCompilation {
	const scope = target.scope
		? { [target.scope.context]: scopeFieldOf(target) }
		: {};
	const context = { ...contextKeys } as Record<string, never>;
	return {
		...meta,
		blueprint: ownInputOf(
			fields(() => ({
				transfer: StringProperty,
				...(scope as Record<string, never>),
				...context,
			})),
		),
		response: fields(() => ({ done: BooleanProperty })),
		...(Object.keys(context).length > 0
			? { context: fields(() => context) }
			: {}),
		dependencies: { repository: target.repository, storage },
		errors: [refused],
		steps: [
			{ ensure: "exists", value: "$delivery.id", error: refused },
			{ run: "runTransfer", fn: run, args: ["$input"] },
			{ return: { done: true } },
		],
	};
}
