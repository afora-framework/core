/** What the review of #911 found in the download and the options. */
import { afterAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localEmbedder, ModelNotDownloaded } from "@afora/embed-local";
import {
	FILES,
	fakeHub,
	REVISION,
	removeTemporaryFolders,
	temporaryFolder,
} from "./hub";

afterAll(removeTemporaryFolders);

const custom = (cacheDir: string, more: object = {}) =>
	localEmbedder({
		model: "acme/tiny",
		revision: REVISION,
		cacheDir,
		...more,
	});

describe("localEmbedder (#398)", () => {
	test("downloads only when offline is false, not for what reads as false (#398)", async () => {
		const hub = fakeHub();
		try {
			for (const offline of [null, 0, ""]) {
				await expect(
					custom(temporaryFolder(), { offline }).embed(["a"]),
				).rejects.toThrow(ModelNotDownloaded);
			}
			expect(hub.asked).toEqual([]);
		} finally {
			hub.restore();
		}
	});

	test("removes what a killed download left, and not what one is writing (#398)", async () => {
		const hub = fakeHub();
		try {
			const cacheDir = temporaryFolder();
			const folder = join(cacheDir, "acme", "tiny", REVISION);
			await custom(cacheDir).download();
			const old = "onnx/model_quantized.onnx.0-0.partial";
			const live = "onnx/model_quantized.onnx.1-1.partial";
			writeFileSync(join(folder, old), "half");
			writeFileSync(join(folder, live), "half");
			const hourAgo = new Date(Date.now() - 3_600_000);
			utimesSync(join(folder, old), hourAgo, hourAgo);
			await custom(cacheDir).download();
			expect(readdirSync(join(folder, "onnx")).sort()).toEqual([
				"model_quantized.onnx",
				"model_quantized.onnx.1-1.partial",
			]);
		} finally {
			hub.restore();
		}
	});

	test("writes every chunk of a file that arrives in many (#398)", async () => {
		const hub = fakeHub();
		const answer = globalThis.fetch;
		globalThis.fetch = (async (input: string) => {
			const response = await answer(input);
			if (input.includes("/api/models/")) return response;
			const bytes = new Uint8Array(await response.arrayBuffer());
			return new Response(
				new ReadableStream({
					start(controller) {
						for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
						controller.close();
					},
				}),
			);
		}) as unknown as typeof fetch;
		try {
			const cacheDir = temporaryFolder();
			await custom(cacheDir).download();
			expect(
				readFileSync(
					join(cacheDir, "acme", "tiny", REVISION, "tokenizer.json"),
					"utf8",
				),
			).toBe(FILES["tokenizer.json"] as string);
		} finally {
			hub.restore();
		}
	});
});
