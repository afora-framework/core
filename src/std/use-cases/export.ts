/**
 * `export`, the listing of `list` as a file, `exportRun`, the job that makes
 * a large one, and the walk they share.
 */
import { optionalOf } from "../../core/blueprint/optional";
import { ownInputOf } from "../../core/record/mask";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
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
import { checkOptions, errorOf, fields, metaOf, type Options } from "./shared";
import {
	CONTENT_TYPES,
	type Column,
	columnNamesOf,
	columnValueOf,
	countOf,
	exportColumnOf,
	fileKeyOf,
	formatOf,
	inSeconds,
	readState,
	requesterOf,
	scopeFieldOf,
	storageOf,
	type TransferFormat,
	type TransferStorage,
	writeState,
} from "./transfer";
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
		"Gives the entities of a listing as a CSV or JSON Lines file, with the filters of list; past inlineRows, stores it by a job. Experimental.",
	requires: { actions: ["findCursor"] },
	compile: (target, options) => {
		readsByCursor(target);
		checkOptions(target, options, [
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
		const { owner, filters, meta, optional, search, orderBy } = listingOf(
			target,
			options,
			"Export",
		);
		const columns = columnNamesOf(target, options).map((name) =>
			exportColumnOf(target, name),
		);
		const { format, delimiter } = formatOf(target, options);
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
				...(target.scope ? { tenant } : {}),
				status: "queued",
				rows: 0,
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
		return {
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
	},
});

/** Makes the file of an `export` that was too large to answer at once: the run of its job. */
export const exportRun = useCasePluginOf<"exportRun", ExportRunMaker>(
	"exportRun",
	{
		description:
			"Makes the file of an export that was too large to answer, and stores it: the run of its job, refused when called otherwise. Experimental.",
		requires: { actions: ["findCursor"] },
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
			const { orderBy = [{ key: "createdAt", direction: "desc" }] } = options;
			if (!Array.isArray(orderBy) || orderBy.some((order) => !isPlain(order))) {
				target.unavailable("the option orderBy must be a list of orders");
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
				const state = await readState(files, transfer);
				const known = (context ?? {}) as Readonly<Record<string, unknown>>;
				if (
					state?.kind !== "export" ||
					state.entity !== target.entityName ||
					(target.scope && state.tenant !== known[target.scope.context])
				) {
					throw new notFound({ source: String(meta.name) });
				}
				if (state.status === "done") return;
				const columns = (state.columns ?? []).map((name) =>
					exportColumnOf(target, name),
				);
				const progress = async (rows: number): Promise<void> => {
					state.status = "running";
					state.rows = rows;
					await writeState(files, state);
				};
				try {
					await progress(0);
					const written = await linesOf(
						dependencies.repository as Cursor,
						state.where,
						orderBy,
						columns,
						format,
						delimiter,
						{ maxRows, maxBytes },
						progress,
					);
					state.rows = written.rows;
					if (written.over) {
						state.status = "failed";
						state.error =
							written.over === "rows"
								? `more than ${maxRows} rows match`
								: `the file would be larger than ${maxBytes} characters`;
					} else {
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
					state.expiresAt = inSeconds(expiresIn);
					await writeState(files, state);
				} catch (error) {
					// The job is tried again, and says so until it is.
					state.status = "failed";
					state.error = "the job failed";
					state.expiresAt = undefined;
					await writeState(files, state);
					throw error;
				}
			};

			return runCompilation(target, meta, notFound, storage, run);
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
