import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Embedder } from "@afora/rag/experimental";
import {
	EmbedderUnavailable,
	InvalidEmbedder,
	ModelNotDownloaded,
} from "./exceptions";
import {
	DEFAULT_DIMENSIONS,
	DEFAULT_MODEL,
	DEFAULT_REVISION,
	downloadModel,
	isThere,
	type ModelSource,
} from "./files";

const SOURCE = "localEmbedder";
/** The weights used: 8-bit, the file `onnx/model_quantized.onnx`. */
const DTYPE = "q8";
/** Variable, so that the optional peer is neither typed nor bundled. */
const RUNTIME = "@huggingface/transformers";

/** What {@link localEmbedder} takes. */
export interface LocalEmbedderOptions {
	/** An id of the Hugging Face Hub. `Xenova/multilingual-e5-small` by default. */
	readonly model?: string;
	/**
	 * The commit of the model, 40 hexadecimal digits. The default model has one
	 * set here; another model needs its own.
	 */
	readonly revision?: string;
	/** Where models are kept: `$XDG_CACHE_HOME/afora/models`, or `~/.cache/afora/models`. */
	readonly cacheDir?: string;
	/**
	 * `true` by default: nothing is downloaded but by `download()`. With
	 * `false`, the first `embed` downloads what is missing.
	 */
	readonly offline?: boolean;
}

/** An {@link Embedder} whose model is downloaded when it is asked for. */
export interface LocalEmbedder extends Embedder {
	/** Downloads the files of the model that the cache does not hold. */
	download(): Promise<void>;
}

type Extractor = (
	texts: string[],
	options: { pooling: "mean"; normalize: true },
) => Promise<{ tolist(): number[][] }>;

interface Runtime {
	pipeline(
		task: "feature-extraction",
		model: string,
		options: { dtype: string; local_files_only: true },
	): Promise<Extractor>;
}

const invalid = (reason: string) =>
	new InvalidEmbedder({ source: SOURCE, details: { reason } });

const unavailable = (reason: string, cause: unknown) =>
	new EmbedderUnavailable({
		source: SOURCE,
		details: { reason },
		cause,
	});

const reasonOf = (error: unknown) =>
	(error instanceof Error ? error.message : String(error)).split("\n")[0];

const ID = /^(?!.*\.\.)[A-Za-z0-9][\w.-]*(\/[A-Za-z0-9_][\w.-]*)?$/;
const COMMIT = /^[0-9a-f]{40}$/;

const defaultCacheDir = () =>
	join(
		process.env.XDG_CACHE_HOME || join(homedir(), ".cache"),
		"afora",
		"models",
	);

/** What downloads the model by hand, for the message of an offline run. */
function commandOf({ model, revision }: ModelSource, cacheDir?: string) {
	// --no-install: never a package of this name from the registry
	const command = ["bunx --no-install afora-embed-local download"];
	if (model !== DEFAULT_MODEL || revision !== DEFAULT_REVISION) {
		command.push(`--model ${model} --revision ${revision}`);
	}
	if (cacheDir !== undefined) command.push(`--cache-dir "${cacheDir}"`);
	return command.join(" ");
}

async function load(folder: string): Promise<Extractor> {
	let runtime: Runtime;
	try {
		runtime = (await import(RUNTIME)) as Runtime;
	} catch (error) {
		throw unavailable(
			`${RUNTIME} could not be loaded (${reasonOf(error)}). Install it: bun add ${RUNTIME}, or npm install ${RUNTIME}`,
			error,
		);
	}
	try {
		return await runtime.pipeline("feature-extraction", folder, {
			dtype: DTYPE,
			local_files_only: true,
		});
	} catch (error) {
		throw unavailable(
			`the model in "${folder}" could not be loaded (${reasonOf(error)})`,
			error,
		);
	}
}

/**
 * An embedder that runs a model on the machine, with Transformers.js. The
 * default model is small and multilingual, of 384 dimensions.
 *
 * Its `name` is `<model>@<revision>:q8`, with `:query-passage` for an E5 model,
 * so an index built with another model, revision or scheme of prefixes is
 * refused by the store. An E5 model is given `"query: "` before a text that is
 * asked (`as: "query"`) and `"passage: "` before the others; vectors are the mean
 * of the tokens, at length 1. The model runs on one text at a time, so a text
 * has the same vector however many are given.
 *
 * Nothing is downloaded but by `download()`, or by the first `embed` with
 * `offline: false`.
 *
 * @experimental
 */
export function localEmbedder({
	model = DEFAULT_MODEL,
	revision: given,
	cacheDir,
	offline = true,
}: LocalEmbedderOptions = {}): LocalEmbedder {
	if (typeof model !== "string" || !ID.test(model)) {
		throw invalid('model must be an id of the Hub, such as "owner/name"');
	}
	const revision =
		given ?? (model === DEFAULT_MODEL ? DEFAULT_REVISION : undefined);
	if (revision === undefined || !COMMIT.test(revision)) {
		throw invalid(
			"revision must be the commit of the model, 40 hexadecimal digits",
		);
	}
	if (cacheDir !== undefined && (typeof cacheDir !== "string" || !cacheDir)) {
		throw invalid("cacheDir must be the name of a folder");
	}

	const source: ModelSource = {
		model,
		revision,
		// absolute: a relative one could be read as an id of the Hub
		folder: resolve(cacheDir ?? defaultCacheDir(), model, revision),
	};
	const e5 = /(^|[-/_])e5([-_]|$)/i.test(model);
	const prefixes = e5
		? { query: "query: ", document: "passage: " }
		: { query: "", document: "" };
	let dimensions =
		model === DEFAULT_MODEL && revision === DEFAULT_REVISION
			? DEFAULT_DIMENSIONS
			: undefined;
	let extractor: Promise<Extractor> | undefined;

	const notDownloaded = (cause?: unknown) =>
		new ModelNotDownloaded({
			source: SOURCE,
			details: {
				model,
				folder: source.folder,
				command: commandOf(source, cacheDir),
			},
			cause,
		});

	async function ready(): Promise<Extractor> {
		if (!(await isThere(source))) {
			// only `false` itself asks for the network: null or 0 do not
			if (offline !== false) throw notDownloaded();
			await downloadModel(source);
		}
		return load(source.folder);
	}

	return {
		// the scheme of the prefixes is part of it: other vectors, another index
		name: `${model}@${revision}:${DTYPE}${e5 ? ":query-passage" : ""}`,

		get dimensions() {
			if (dimensions === undefined) {
				let config: { hidden_size?: unknown };
				try {
					config = JSON.parse(
						readFileSync(join(source.folder, "config.json"), "utf8"),
					);
				} catch (error) {
					throw notDownloaded(error);
				}
				if (!Number.isInteger(config.hidden_size)) {
					throw invalid(`the config.json of "${model}" has no hidden_size`);
				}
				dimensions = config.hidden_size as number;
			}
			return dimensions;
		},

		download: () => downloadModel(source),

		async embed(texts, { as = "document" } = {}) {
			if (texts.length === 0) return [];
			// one load for the calls made at once; a failed one is tried again
			extractor ??= ready().catch((error: unknown) => {
				extractor = undefined;
				throw error;
			});
			const run = await extractor;
			const vectors: number[][] = [];
			// one text to a call: the 8-bit weights scale by what the call holds,
			// so a text in a batch would get another vector than on its own
			for (const text of texts) {
				const output = await run([prefixes[as] + text], {
					pooling: "mean",
					normalize: true,
				});
				vectors.push(...output.tolist());
			}
			return vectors;
		},
	};
}
