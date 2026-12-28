/**
 * The files of a model: where they are, how they are downloaded and how they
 * are told to be the ones expected.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import {
	mkdir,
	open,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ModelDownloadFailed, ModelFileMismatch } from "./exceptions";

const HUB = "https://huggingface.co";
/** A download that receives nothing for this long is given up. */
const IDLE_MS = 60_000;
/** A partial file untouched this long is of no download still running. */
const ABANDONED_MS = 10 * IDLE_MS;
const MANIFEST = "afora-files.json";
const SOURCE = "localEmbedder";

/** A file of a model and what tells it apart. */
interface ModelFile {
	readonly path: string;
	readonly size: number;
	/** SHA-256, or the git blob SHA-1 the Hub lists for a small file. */
	readonly hash: { readonly sha256: string } | { readonly git: string };
}

/** The files asked for, and whether a model can do without them. */
const ASKED: Readonly<Record<string, boolean>> = {
	"config.json": true,
	"tokenizer.json": true,
	"tokenizer_config.json": true,
	"onnx/model_quantized.onnx": true,
	"special_tokens_map.json": false,
	"onnx/model_quantized.onnx_data": false,
};

export const DEFAULT_MODEL = "Xenova/multilingual-e5-small";
export const DEFAULT_REVISION = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
export const DEFAULT_DIMENSIONS = 384;

/** The files of the default model at its revision. */
const DEFAULT_FILES: readonly ModelFile[] = [
	[
		"config.json",
		658,
		"cb99455288675345e1a4f411438d5d0adbba5fbd3a67ea4fb03c015433b996c1",
	],
	[
		"tokenizer.json",
		17082730,
		"0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39",
	],
	[
		"tokenizer_config.json",
		443,
		"a1d6bc8734a6f635dc158508bef000f8e2e5a759c7d92f984b2c86e5ff53425b",
	],
	[
		"special_tokens_map.json",
		167,
		"d05497f1da52c5e09554c0cd874037a083e1dc1b9cfd48034d1c717f1afc07a7",
	],
	[
		"onnx/model_quantized.onnx",
		118308185,
		"f80102d3f2a1229f387d3c81909990d8945513e347b0eab049f7de3c6f98c193",
	],
].map(([path, size, sha256]) => ({
	path: path as string,
	size: size as number,
	hash: { sha256: sha256 as string },
}));

/** A model at a revision, in a folder of the cache. */
export interface ModelSource {
	readonly model: string;
	readonly revision: string;
	readonly folder: string;
}

const isDefault = ({ model, revision }: ModelSource) =>
	model === DEFAULT_MODEL && revision === DEFAULT_REVISION;

const mismatch = (file: string) =>
	new ModelFileMismatch({ source: SOURCE, details: { file } });

const failed = (reason: string, cause?: unknown) =>
	new ModelDownloadFailed({ source: SOURCE, details: { reason }, cause });

const hasherOf = ({ size, hash }: ModelFile) =>
	"git" in hash
		? createHash("sha1").update(`blob ${size}\0`)
		: createHash("sha256");

const expected = ({ hash }: ModelFile) =>
	"git" in hash ? hash.git : hash.sha256;

const sizeOf = async (path: string): Promise<number | undefined> => {
	try {
		return (await stat(path)).size;
	} catch {
		return undefined;
	}
};

/** `true` when the file is there as expected, `false` when it is missing. */
async function check(folder: string, file: ModelFile): Promise<boolean> {
	const path = join(folder, file.path);
	const size = await sizeOf(path);
	if (size === undefined) return false;
	if (size !== file.size) throw mismatch(path);
	const hasher = hasherOf(file);
	for await (const chunk of createReadStream(path)) hasher.update(chunk);
	if (hasher.digest("hex") !== expected(file)) throw mismatch(path);
	return true;
}

/** The files a folder should hold, when it is known. */
async function listed(
	source: ModelSource,
): Promise<readonly ModelFile[] | undefined> {
	if (isDefault(source)) return DEFAULT_FILES;
	try {
		return JSON.parse(
			await readFile(join(source.folder, MANIFEST), "utf8"),
		) as ModelFile[];
	} catch {
		return undefined;
	}
}

/**
 * Whether the model is in its folder. Every file is read and checked, so that
 * one changed since its download is refused.
 *
 * @throws ModelFileMismatch
 */
export async function isThere(source: ModelSource): Promise<boolean> {
	const files = await listed(source);
	if (!files) return false;
	for (const file of files) {
		if (!(await check(source.folder, file))) return false;
	}
	return true;
}

async function get(url: string, signal: AbortSignal): Promise<Response> {
	let response: Response;
	try {
		response = await fetch(url, { signal });
	} catch (error) {
		throw failed(
			`${url} was not reached (${error instanceof Error ? error.message : error})`,
			error,
		);
	}
	if (!response.ok) throw failed(`${url} answered ${response.status}`);
	return response;
}

/** The files of another model, as the Hub lists them at the revision. */
async function listedByHub({
	model,
	revision,
}: ModelSource): Promise<ModelFile[]> {
	const url = `${HUB}/api/models/${model}/tree/${revision}?recursive=true`;
	const response = await get(url, AbortSignal.timeout(IDLE_MS));
	const tree = (await response.json()) as {
		path: string;
		size: number;
		oid: string;
		lfs?: { oid: string; size: number };
	}[];
	const files = tree
		// only the names asked for, so none can leave the folder
		.filter((entry) => Object.hasOwn(ASKED, entry.path))
		.map(({ path, size, oid, lfs }) => ({
			path,
			size: lfs?.size ?? size,
			hash: lfs ? { sha256: lfs.oid } : { git: oid },
		}));
	for (const [path, required] of Object.entries(ASKED)) {
		if (required && !files.some((file) => file.path === path)) {
			throw failed(`"${model}" has no ${path} at ${revision}`);
		}
	}
	return files;
}

/** Writes to a file of its own, checks it, and only then gives it its name. */
async function fetchFile(source: ModelSource, file: ModelFile): Promise<void> {
	const path = join(source.folder, file.path);
	await mkdir(dirname(path), { recursive: true });
	const partial = `${path}.${randomUUID()}.partial`;
	const abort = new AbortController();
	let idle = setTimeout(() => abort.abort(), IDLE_MS);
	const handle = await open(partial, "wx");
	try {
		const url = `${HUB}/${source.model}/resolve/${source.revision}/${file.path}`;
		const response = await get(url, abort.signal);
		const hasher = hasherOf(file);
		let received = 0;
		try {
			for await (const chunk of response.body ?? []) {
				clearTimeout(idle);
				idle = setTimeout(() => abort.abort(), IDLE_MS);
				received += chunk.length;
				if (received > file.size) throw mismatch(file.path);
				hasher.update(chunk);
				// all of the chunk: `write` may stop short
				await handle.writeFile(chunk);
			}
		} catch (error) {
			if (error instanceof ModelFileMismatch) throw error;
			throw failed(`${url} ended early`, error);
		}
		if (received !== file.size || hasher.digest("hex") !== expected(file)) {
			throw mismatch(file.path);
		}
		await handle.close();
		await rename(partial, path);
	} finally {
		clearTimeout(idle);
		await handle.close().catch(() => {});
		await rm(partial, { force: true });
	}
}

/** Removes the partial files of a download that was killed. */
async function sweep(path: string): Promise<void> {
	const folder = dirname(path);
	const names = await readdir(folder).catch(() => []);
	for (const name of names) {
		if (!name.startsWith(`${basename(path)}.`) || !name.endsWith(".partial")) {
			continue;
		}
		const partial = join(folder, name);
		const changed = await stat(partial).then(
			(found) => found.mtimeMs,
			() => Date.now(),
		);
		if (Date.now() - changed > ABANDONED_MS) {
			await rm(partial, { force: true });
		}
	}
}

/** Downloads what the folder does not hold yet. */
export async function downloadModel(source: ModelSource): Promise<void> {
	const known = await listed(source);
	const files = known ?? (await listedByHub(source));
	for (const file of files) {
		await sweep(join(source.folder, file.path));
		// a file of another size or hash is replaced
		const there = await check(source.folder, file).catch(() => false);
		if (!there) await fetchFile(source, file);
	}
	if (!known) {
		await writeFile(join(source.folder, MANIFEST), JSON.stringify(files));
	}
}
