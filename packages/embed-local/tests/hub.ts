/** A fake of the two addresses of the Hub that a download asks. */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REVISION = "0123456789abcdef0123456789abcdef01234567";

export const FILES: Record<string, string> = {
	"config.json": JSON.stringify({ hidden_size: 4 }),
	"tokenizer.json": "tokenizer",
	"tokenizer_config.json": "{}",
	"onnx/model_quantized.onnx": "the weights",
	"onnx/model.onnx": "not asked for",
};

const sha = (algorithm: string, content: string) =>
	createHash(algorithm).update(content).digest("hex");

/** The tree as the Hub lists it: LFS files by SHA-256, the others by git. */
const tree = () =>
	Object.entries(FILES).map(([path, content]) => ({
		type: "file",
		path,
		size: content.length,
		oid: sha("sha1", `blob ${content.length}\0${content}`),
		...(path.endsWith(".onnx")
			? { lfs: { oid: sha("sha256", content), size: content.length } }
			: {}),
	}));

/**
 * Replaces `fetch` until `restore`; `asked` holds every address asked.
 * `served` changes what a file answers with.
 */
export function fakeHub(served: Record<string, string> = {}) {
	const original = globalThis.fetch;
	const asked: string[] = [];
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = String(input instanceof Request ? input.url : input);
		asked.push(url);
		if (url.includes("/api/models/")) return Response.json(tree());
		const path = url.split(`/resolve/`)[1]?.split("/").slice(1).join("/") ?? "";
		const content = served[path] ?? FILES[path];
		return content === undefined
			? new Response("not found", { status: 404 })
			: new Response(content);
	}) as typeof fetch;
	return {
		asked,
		restore: () => {
			globalThis.fetch = original;
		},
	};
}

const folders: string[] = [];

export function temporaryFolder(): string {
	const folder = mkdtempSync(join(tmpdir(), "afora-embed-"));
	folders.push(folder);
	return folder;
}

export function removeTemporaryFolders(): void {
	for (const folder of folders.splice(0)) {
		rmSync(folder, { recursive: true, force: true });
	}
}
