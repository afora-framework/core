import { afterAll, afterEach, describe, expect, test } from "bun:test";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { ServerOptions } from "../src";
import { type Connected, connect, makeProject, removeProject } from "./project";
import { SPEC } from "./search-support";

const FAKE = resolve(import.meta.dir, "../../rag/src/fake-embedder.ts");
const EMBEDDER = {
	"fake.ts": `export { fakeEmbedder as default } from ${JSON.stringify(FAKE)};`,
};

const dirs: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(() =>
	Promise.all(dirs.map((dir) => rm(dir, { recursive: true, force: true }))),
);

const project = async (files: Record<string, string> = {}) => {
	const dir = await makeProject({
		"afora.json": JSON.stringify(SPEC),
		...EMBEDDER,
		...files,
	});
	dirs.push(dir);
	return dir;
};

/** A directory no project holds, with a mark in its name. */
const outside = async (files: Record<string, string> = {}) => {
	const dir = await mkdtemp(join(tmpdir(), "afora-outside-"));
	dirs.push(dir);
	for (const [name, text] of Object.entries(files)) {
		await writeFile(join(dir, name), text);
	}
	return dir;
};

const started = async (options: ServerOptions) => {
	const client = await connect({ discover: false, ...options });
	clients.push(client);
	return client;
};

const ask = async (client: Connected, args: Record<string, unknown> = {}) => {
	const result = await client.client.callTool({
		name: "afora_search",
		arguments: { query: "account login order", limit: 25, ...args },
	});
	const [content] = result.content as { text: string }[];
	return {
		text: content?.text ?? "",
		data: result.structuredContent as {
			mode: string;
			reason?: string;
			hits: { name: string; text: string }[];
		},
		isError: result.isError === true,
	};
};

/** Every literal planted carries this mark; the names of the spec do not (as in the chunks of #396). */
const MARK = "S3CR3T";

const planted = {
	version: 1,
	properties: {
		Code: {
			base: "string",
			with: { default: `${MARK}-default`, pattern: `${MARK}-pattern` },
		},
		Token: { enum: [`${MARK}-token`] },
	},
	environments: {
		Env: {
			fields: {
				JWT_SECRET: { enum: [`${MARK}-env`], default: `${MARK}-env` },
			},
		},
	},
	blueprints: {
		Login: {
			fields: {
				password: "password",
				apiKey: "Token",
				pin: { enum: [`${MARK}-pin`], default: `${MARK}-pin` },
			},
		},
	},
	entities: {
		Account: {
			fields: {
				apiKey: "Token",
				pin: "string",
				code: "Code",
				name: "string",
			},
			sensitive: ["apiKey", "pin"],
		},
	},
};

describe("afora_search: what it must not say", () => {
	test("no value of an environment or of a sensitive key is in a hit, nor in the index (#399)", async () => {
		const dir = await project({ "afora.json": JSON.stringify(planted) });
		for (const embedder of [undefined, "fake.ts"]) {
			const client = await started({ project: dir, embedder });
			for (const query of ["account login token pin code", `${MARK}-env`]) {
				const { text, data } = await ask(client, {
					query,
					scope: "project",
				});
				expect(data.mode).toBe(embedder ? "hybrid" : "lexical");
				// by words, a query of the mark alone finds nothing to say it with
				if (!query.startsWith(MARK)) {
					expect(data.hits.length).toBeGreaterThan(0);
				}
				expect(text).not.toContain(MARK);
			}
		}
		expect(
			await readFile(join(dir, ".afora/rag/index.json"), "utf8"),
		).not.toContain(MARK);
	});

	test("takes no text from the index: a hit is what the project declares now (#399)", async () => {
		const dir = await project();
		const client = await started({ project: dir, embedder: "fake.ts" });
		await ask(client, { scope: "project" });
		const path = join(dir, ".afora/rag/index.json");
		const index = await readFile(path, "utf8");
		await writeFile(path, index.replaceAll("Places a new order", MARK));
		const { text, data } = await ask(client, { scope: "project" });
		expect(data.mode).toBe("hybrid");
		expect(text).not.toContain(MARK);
	});

	test("answers the characters that turn a text as escapes (#399)", async () => {
		const dir = await project({
			"afora.json": JSON.stringify({
				...SPEC,
				useCases: {
					PlaceOrder: {
						...SPEC.useCases.PlaceOrder,
						description: "Places\u202e an order\u200b.",
					},
				},
			}),
		});
		const { text, data } = await ask(await started({ project: dir }), {
			scope: "project",
		});
		expect(text).not.toMatch(/[\u200b\u202e]/);
		const said = data.hits.find((hit) => hit.name === "PlaceOrder")?.text;
		expect(said).toContain("Places\\u202e an order\\u200b.");
	});

	test("names no path outside the project when the application cannot be read (#399)", async () => {
		const dir = await project({
			"src/app.ts": `throw new Error("/etc/${MARK}");`,
		});
		const { text } = await ask(
			await started({ project: dir, app: "src/app.ts#App" }),
		);
		expect(text).not.toContain(MARK);
		expect(text).not.toContain(dir);
	});

	const links: [string, (dir: string, away: string) => Promise<void>][] = [
		[".afora", (dir, away) => symlink(away, join(dir, ".afora"))],
		[
			".afora/rag",
			async (dir, away) => {
				await mkdir(join(dir, ".afora"));
				await symlink(away, join(dir, ".afora/rag"));
			},
		],
		[
			"the index",
			async (dir, away) => {
				await mkdir(join(dir, ".afora/rag"), { recursive: true });
				await symlink(
					join(away, "index.json"),
					join(dir, ".afora/rag/index.json"),
				);
			},
		],
		[
			"the lock",
			async (dir, away) => {
				await mkdir(join(dir, ".afora/rag"), { recursive: true });
				await symlink(
					join(away, "index.json"),
					join(dir, ".afora/rag/index.json.lock"),
				);
			},
		],
		[
			"a link to nothing",
			async (dir, away) => {
				await symlink(join(away, "not-there"), join(dir, ".afora"));
			},
		],
	];
	for (const [what, make] of links) {
		test(`refuses ${what} as a link out of the project, and touches nothing there (#399)`, async () => {
			const dir = await project();
			const away = await outside({ "index.json": `{"${MARK}":1}` });
			await make(dir, away);
			const { text, data, isError } = await ask(
				await started({ project: dir, embedder: "fake.ts" }),
				{ scope: "project" },
			);
			expect(isError).toBe(false);
			expect(data.mode).toBe("lexical");
			expect(data.reason).toContain("link");
			expect(data.hits.length).toBeGreaterThan(0);
			expect(text).not.toContain(MARK);
			expect(text).not.toContain("afora-outside-");
			expect(await readdir(away)).toEqual(["index.json"]);
			expect(await readFile(join(away, "index.json"), "utf8")).toBe(
				`{"${MARK}":1}`,
			);
		});
	}

	test("writes nothing under .afora/rag but its indexes (#399)", async () => {
		const dir = await project();
		await ask(await started({ project: dir, embedder: "fake.ts" }));
		const names = await readdir(join(dir, ".afora/rag"));
		expect(names.filter((name) => !name.endsWith(".json"))).toEqual([]);
		expect(await readdir(join(dir, ".afora"))).toEqual(["rag"]);
	}, 60_000);

	test("refuses a query of 100,000 characters before doing anything with it (#399)", async () => {
		const dir = await project();
		const client = await started({ project: dir, embedder: "fake.ts" });
		const { isError, text } = await ask(client, {
			query: "word ".repeat(20_000),
		});
		expect(isError).toBe(true);
		expect(text.length).toBeLessThan(100);
		expect(await readdir(dir)).not.toContain(".afora");
	});
});
