import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	InvalidEmbedder,
	localEmbedder,
	ModelDownloadFailed,
	ModelFileMismatch,
	ModelNotDownloaded,
} from "@afora/embed-local";
import {
	fakeHub,
	REVISION,
	removeTemporaryFolders,
	temporaryFolder,
} from "./hub";

let hub: ReturnType<typeof fakeHub> | undefined;
afterEach(() => hub?.restore());
afterAll(removeTemporaryFolders);

const custom = (cacheDir: string) => ({
	model: "acme/tiny",
	revision: REVISION,
	cacheDir,
});
const folderOf = (cacheDir: string) => join(cacheDir, "acme", "tiny", REVISION);

describe("localEmbedder, what it is (#398)", () => {
	test("names the default model, its revision and its weights (#398)", () => {
		const embedder = localEmbedder();
		// with the prefix scheme, so that an index of another is refused
		expect(embedder.name).toBe(
			"Xenova/multilingual-e5-small@761b726dd34fb83930e26aab4e9ac3899aa1fa78:q8:query-passage",
		);
		expect(localEmbedder({ model: "acme/tiny", revision: REVISION }).name).toBe(
			`acme/tiny@${REVISION}:q8`,
		);
		expect(embedder.dimensions).toBe(384);
	});

	test("asks a commit for another model, and refuses a path (#398)", () => {
		for (const options of [
			{ model: "acme/tiny" },
			{ model: "acme/tiny", revision: "main" },
			{ model: "../tiny", revision: REVISION },
			{ model: "a/b/c", revision: REVISION },
			{ model: "acme/..", revision: REVISION },
			{ revision: "main" },
			{ cacheDir: "" },
		]) {
			expect(() => localEmbedder(options)).toThrow(InvalidEmbedder);
		}
	});
});

describe("localEmbedder, offline (#398)", () => {
	test("fails with what to do, and asks the network nothing (#398)", async () => {
		hub = fakeHub();
		const embedder = localEmbedder({ cacheDir: temporaryFolder() });
		const error = await embedder.embed(["a"]).then(
			() => undefined,
			(thrown: Error) => thrown,
		);
		expect(error).toBeInstanceOf(ModelNotDownloaded);
		expect(error?.message).toContain("download()");
		expect(error?.message).toContain("afora-embed-local download");
		expect(hub.asked).toEqual([]);
		expect(await embedder.embed([])).toEqual([]);
	});

	test("does not know the dimensions of another model before its files (#398)", () => {
		const embedder = localEmbedder(custom(temporaryFolder()));
		expect(() => embedder.dimensions).toThrow(ModelNotDownloaded);
	});
});

describe("download() (#398)", () => {
	test("keeps the files it needs under the model and the revision (#398)", async () => {
		hub = fakeHub();
		const cacheDir = temporaryFolder();
		const embedder = localEmbedder(custom(cacheDir));
		await embedder.download();
		expect(readdirSync(folderOf(cacheDir)).sort()).toEqual([
			"afora-files.json",
			"config.json",
			"onnx",
			"tokenizer.json",
			"tokenizer_config.json",
		]);
		expect(readdirSync(join(folderOf(cacheDir), "onnx"))).toEqual([
			"model_quantized.onnx",
		]);
		expect(embedder.dimensions).toBe(4);
		const asked = hub.asked.length;
		await embedder.download();
		expect(hub.asked.length).toBe(asked);
	});

	test("refuses a file whose hash is not the one listed, and keeps none of it (#398)", async () => {
		for (const path of ["onnx/model_quantized.onnx", "tokenizer.json"]) {
			const wrong = path === "tokenizer.json" ? "Tokenizer" : "the Weights";
			hub = fakeHub({ [path]: wrong });
			const cacheDir = temporaryFolder();
			await expect(localEmbedder(custom(cacheDir)).download()).rejects.toThrow(
				ModelFileMismatch,
			);
			expect(existsSync(join(folderOf(cacheDir), path))).toBe(false);
			expect(existsSync(join(folderOf(cacheDir), "afora-files.json"))).toBe(
				false,
			);
			hub.restore();
		}
	});

	test("stops a file that is longer than listed (#398)", async () => {
		hub = fakeHub({ "tokenizer.json": "x".repeat(1_000_000) });
		await expect(
			localEmbedder(custom(temporaryFolder())).download(),
		).rejects.toThrow(ModelFileMismatch);
	});

	test("checks the default model against the hashes it carries (#398)", async () => {
		hub = fakeHub();
		const cacheDir = temporaryFolder();
		await expect(localEmbedder({ cacheDir }).download()).rejects.toThrow(
			ModelFileMismatch,
		);
	});

	test("says that the download failed (#398)", async () => {
		hub = fakeHub();
		globalThis.fetch = (async () => {
			throw new TypeError("no network");
		}) as unknown as typeof fetch;
		await expect(
			localEmbedder(custom(temporaryFolder())).download(),
		).rejects.toThrow(ModelDownloadFailed);
	});

	test("a changed file in the cache is refused when it is loaded (#398)", async () => {
		hub = fakeHub();
		const cacheDir = temporaryFolder();
		await localEmbedder(custom(cacheDir)).download();
		writeFileSync(
			join(folderOf(cacheDir), "onnx", "model_quantized.onnx"),
			"the Weights",
		);
		await expect(localEmbedder(custom(cacheDir)).embed(["a"])).rejects.toThrow(
			ModelFileMismatch,
		);
	});
});
