/** `ollamaEmbedder` against a local server that answers as Ollama does. */
import { afterAll, describe, expect, it, test } from "bun:test";
import { EmbeddingRequestFailed, InvalidEmbedder } from "@afora/embed-local";
import { ollamaEmbedder } from "@afora/embed-local/ollama";
import { embedderContract, fakeEmbedder } from "@afora/rag/testing";

const DIMENSIONS = 64;
const fake = fakeEmbedder({ dimensions: DIMENSIONS });
const asked: { path: string; body: { model: string; input: string[] } }[] = [];

/** What the next answer is, when a test wants a broken server. */
let answer: ((input: string[]) => Response) | undefined;

const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	async fetch(request) {
		const path = new URL(request.url).pathname;
		if (path === "/elsewhere") return Response.json({ embeddings: [] });
		const body = (await request.json()) as { model: string; input: string[] };
		asked.push({ path, body });
		return (
			answer?.(body.input) ??
			Response.json({ embeddings: await fake.embed(body.input) })
		);
	},
});
afterAll(() => server.stop(true));

const baseUrl = `http://127.0.0.1:${server.port}`;
const embedder = () =>
	ollamaEmbedder({ model: "tiny", dimensions: DIMENSIONS, baseUrl });

embedderContract({ describe, it, expect }, embedder, {
	name: "ollamaEmbedder, a fake server (#398)",
});

describe("ollamaEmbedder (#398)", () => {
	const failure = async (
		reply: (input: string[]) => Response,
	): Promise<string> => {
		answer = reply;
		try {
			await embedder().embed(["a"]);
			return "no error";
		} catch (error) {
			expect(error).toBeInstanceOf(EmbeddingRequestFailed);
			return (error as Error).message;
		} finally {
			answer = undefined;
		}
	};

	test("asks /api/embed for batches of 32, and names itself by the model (#398)", async () => {
		asked.length = 0;
		await embedder().embed(Array.from({ length: 70 }, (_, at) => `t${at}`));
		expect(asked.map(({ path, body }) => [path, body.input.length])).toEqual([
			["/api/embed", 32],
			["/api/embed", 32],
			["/api/embed", 6],
		]);
		expect(asked[0]?.body.model).toBe("tiny");
		expect(embedder().name).toBe("ollama:tiny");
		expect(embedder().dimensions).toBe(DIMENSIONS);
	});

	test("keeps the path of the base URL (#398)", async () => {
		asked.length = 0;
		await ollamaEmbedder({
			model: "tiny",
			dimensions: DIMENSIONS,
			baseUrl: `${baseUrl}/ollama/`,
		}).embed(["a"]);
		expect(asked[0]?.path).toBe("/ollama/api/embed");
	});

	test("refuses a redirect (#398)", async () => {
		asked.length = 0;
		await failure(() => Response.redirect(`${baseUrl}/elsewhere`, 307));
		expect(asked).toHaveLength(1);
	});

	test("says the status, and nothing of the body, of a refusal (#398)", async () => {
		const message = await failure(
			() => new Response("secret of the server", { status: 500 }),
		);
		expect(message).toContain("500");
		expect(message).not.toContain("secret");
	});

	test("bounds the body it reads (#398)", async () => {
		const chunk = new Uint8Array(1024 * 1024).fill(32);
		let sent = 0;
		const message = await failure(
			() =>
				new Response(
					new ReadableStream({
						pull(controller) {
							if (++sent > 200) return controller.close();
							controller.enqueue(chunk);
						},
					}),
				),
		);
		expect(message).toContain("larger");
		expect(sent).toBeLessThan(200);
	});

	test("refuses an answer that is not one finite vector of the dimensions per text (#398)", async () => {
		const vector = new Array(DIMENSIONS).fill(1);
		for (const body of [
			"not json",
			"{}",
			'{"embeddings":[]}',
			JSON.stringify({ embeddings: [vector, vector] }),
			JSON.stringify({ embeddings: [[1, 2]] }),
			JSON.stringify({ embeddings: [vector.map(() => "1")] }),
			JSON.stringify({ embeddings: [vector.map(() => null)] }),
		]) {
			await failure(() => new Response(body));
		}
	});

	test("gives up on a server that does not answer (#398)", async () => {
		const silent = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			fetch: () => new Promise<Response>(() => {}),
		});
		const slow = ollamaEmbedder({
			model: "tiny",
			dimensions: 2,
			baseUrl: `http://127.0.0.1:${silent.port}`,
			timeoutMs: 50,
		});
		await expect(slow.embed(["a"])).rejects.toThrow(EmbeddingRequestFailed);
		silent.stop(true);
	});

	test("refuses options it cannot use (#398)", () => {
		const good = { model: "tiny", dimensions: 2 };
		for (const options of [
			{ ...good, model: "" },
			{ ...good, dimensions: 0 },
			{ ...good, dimensions: 1.5 },
			{ ...good, baseUrl: "file:///etc/passwd" },
			{ ...good, baseUrl: "not a url" },
			{ ...good, baseUrl: "http://user:pass@127.0.0.1" },
			{ ...good, baseUrl: "http://127.0.0.1/?a=1" },
			{ ...good, timeoutMs: 0 },
		]) {
			expect(() => ollamaEmbedder(options)).toThrow(InvalidEmbedder);
		}
	});
});

describe("ollamaEmbedder, the prefixes (#398)", () => {
	const made = (more: object = {}) =>
		ollamaEmbedder({
			model: "tiny",
			dimensions: DIMENSIONS,
			baseUrl,
			...more,
		});

	test("sends a text as it is unless a prefix is given (#398)", async () => {
		asked.length = 0;
		await made().embed(["x"], { as: "query" });
		const prefixed = made({ queryPrefix: "q: ", documentPrefix: "d: " });
		await prefixed.embed(["x"], { as: "query" });
		await prefixed.embed(["x"]);
		await made({ queryPrefix: "q: " }).embed(["x"]);
		expect(asked.map(({ body }) => body.input)).toEqual([
			["x"],
			["q: x"],
			["d: x"],
			["x"],
		]);
	});

	test("names the prefixes, so that an index of others is refused (#398)", () => {
		expect(made().name).toBe("ollama:tiny");
		expect(made({ queryPrefix: "", documentPrefix: "" }).name).toBe(
			"ollama:tiny",
		);
		const names = [
			made({ queryPrefix: "a" }),
			made({ documentPrefix: "a" }),
			made({ queryPrefix: "a", documentPrefix: "b" }),
		].map((embedder) => embedder.name);
		expect(new Set([...names, "ollama:tiny"]).size).toBe(4);
		expect(() => made({ queryPrefix: 1 })).toThrow(InvalidEmbedder);
	});
});
