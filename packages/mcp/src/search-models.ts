/**
 * The embedder and the vector store `--embedder` and `--vector-store` name,
 * loaded when a search first needs them, and what a search says when it
 * cannot use them. No sentence here carries the text of an error: it may name
 * a path outside the project.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { Embedder, VectorStore } from "@afora/rag/experimental";

/** Why a search ranked by words only: what its answer says, as `reason`. */
export class Fallback extends Error {
	constructor(readonly reason: string) {
		super(reason);
		this.name = "Fallback";
	}
}

const ANOTHER_EMBEDDER =
	"The index was made with another embedder: run `afora rag index` with this one.";
const NOT_WRITTEN = "The index could not be written under .afora/rag.";
const STORE = "The vector store could not be used.";

/** By the name of an error: of `@afora/rag`, of an embedder or of a store. */
const BY_NAME: Readonly<Record<string, string>> = {
	ModelNotDownloaded:
		"The model of the embedder is not on disk, and a search downloads nothing: download it first (bunx --no-install afora-embed-local download).",
	ModelFileMismatch:
		"A file of the model of the embedder is not the one expected.",
	EmbedderUnavailable:
		"The embedder cannot run: a package it needs may not be installed.",
	EmbedderMismatch: ANOTHER_EMBEDDER,
	UnknownIndexFormat:
		"The index has a format this version does not read: run `afora rag index --force`.",
	IndexLocked: "Another process is writing the index.",
	ForeignVectorStore:
		"The vector store holds ids the index did not write: run `afora rag index --force`.",
	VectorStoreUnavailable: STORE,
	InvalidVectorStore: STORE,
	InvalidVector: "The embedder or the index gave a vector that cannot be used.",
};

const DISK: ReadonlySet<string> = new Set([
	"EACCES",
	"EEXIST",
	"EISDIR",
	"ENOSPC",
	"ENOTDIR",
	"EPERM",
	"EROFS",
]);

export function reasonOf(error: unknown): string {
	if (error instanceof Fallback) return error.reason;
	const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
	if (typeof name === "string" && Object.hasOwn(BY_NAME, name)) {
		return BY_NAME[name] as string;
	}
	if (typeof code === "string" && DISK.has(code)) return NOT_WRITTEN;
	return "The embedder or the vector store failed.";
}

export const anotherEmbedder = (): Fallback => new Fallback(ANOTHER_EMBEDDER);

const BUILDING =
	"The index is still being built and the next search goes on with it: ranked by words for now.";

export const stillBuilding = (): Fallback => new Fallback(BUILDING);

/**
 * `work`, given `ms` and no longer than the request: a model or a store that
 * never settles is left behind, with `late` as the reason.
 */
export function within<Value>(
	work: Value | PromiseLike<Value>,
	ms: number,
	late: string,
	signal?: AbortSignal,
): Promise<Value> {
	return new Promise<Value>((done, failed) => {
		const abort = () => {
			leave();
			failed(new Error("The call was cancelled."));
		};
		const timer = setTimeout(() => {
			leave();
			failed(new Fallback(late));
		}, ms);
		const leave = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
		};
		signal?.addEventListener("abort", abort, { once: true });
		Promise.resolve(work).then(
			(value) => {
				leave();
				done(value);
			},
			(error) => {
				leave();
				failed(error);
			},
		);
		if (signal?.aborted) abort();
	});
}

export interface Retrieval {
	embedder(): Promise<Embedder>;
	/** `undefined` with no `--vector-store`. */
	vectorStore(): Promise<VectorStore | undefined>;
	/**
	 * How long a search may spend building an index before it answers by
	 * words and leaves the rest to the next: clients give up on a call.
	 */
	readonly buildMs: number;
	/** How long one call of the embedder or of the vector store may take. */
	readonly callMs: number;
	/**
	 * One run at a time in this process writes the index `name`. One whose turn
	 * has not come by `until` never runs.
	 */
	inTurn<Value>(
		name: string,
		until: number,
		run: () => Promise<Value>,
	): Promise<Value>;
}

/** What the module at `path` gives, as `--providers` names one and `afora rag index` reads it. */
async function moduleValue(
	root: string,
	flag: string,
	path: string,
	named: string,
	method: string,
): Promise<unknown> {
	let module: Record<string, unknown>;
	try {
		module = (await import(pathToFileURL(resolve(root, path)).href)) as Record<
			string,
			unknown
		>;
	} catch {
		throw new Fallback(
			`The module of ${flag} could not be loaded: it, or a package it imports, may be missing.`,
		);
	}
	let value = module.default ?? module[named];
	if (typeof value === "function") value = await value();
	if (typeof (value as Record<string, unknown>)?.[method] !== "function") {
		throw new Fallback(`The module of ${flag} exports no ${named}.`);
	}
	return value;
}

/** `load` once, and again after one that failed. */
function kept<Value>(load: () => Promise<Value>): () => Promise<Value> {
	let value: Promise<Value> | undefined;
	return () => {
		value ??= load().catch((error) => {
			value = undefined;
			throw error;
		});
		return value;
	};
}

const BUILD_MS = 30_000;
const CALL_MS = 30_000;

/** `undefined` with no embedder: a search then ranks by words. */
export function retrievalOf(
	root: string,
	{
		embedder,
		vectorStore,
	}: { readonly embedder?: string; readonly vectorStore?: string },
	buildMs = BUILD_MS,
	callMs = CALL_MS,
): Retrieval | undefined {
	if (embedder === undefined) return undefined;
	const last = new Map<string, Promise<unknown>>();
	/** A module that never loads is given up, and tried again by a next search. */
	const load = (flag: string, path: string, named: string, method: string) =>
		within(
			moduleValue(root, flag, path, named, method),
			callMs,
			`The module of ${flag} did not load in time.`,
		);
	return {
		embedder: kept(
			async () =>
				(await load("--embedder", embedder, "embedder", "embed")) as Embedder,
		),
		vectorStore: kept(async () =>
			vectorStore === undefined
				? undefined
				: ((await load(
						"--vector-store",
						vectorStore,
						"vectorStore",
						"upsert",
					)) as VectorStore),
		),
		buildMs,
		callMs,
		inTurn(name, until, run) {
			let given = false;
			return new Promise((done, failed) => {
				const timer = setTimeout(() => {
					given = true;
					failed(stillBuilding());
				}, until - Date.now());
				const turn = async () => {
					clearTimeout(timer);
					if (!given) await run().then(done, failed);
				};
				last.set(name, (last.get(name) ?? Promise.resolve()).then(turn));
			});
		},
	};
}
