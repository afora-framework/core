import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	BRIEF_VERSIONS,
	BRIEFS,
	BRIEFS_TEXT,
	type BriefVersion,
} from "./eval/briefs.ts";
import {
	CONTRACT_TOOL,
	calledContract,
	tableOf,
	upsertOfDraft,
	withoutContract,
} from "./eval/contract.ts";
import { EVAL_JWT_SECRET, type Evaluation } from "./eval/invariants.ts";
import { systemPrompt, toolsOf } from "./scripts/build-with-agent.ts";
import { connectMcp } from "./scripts/mcp.ts";
import { planOf } from "./scripts/plan.ts";
import { briefText } from "./scripts/storage.ts";

const TMP = resolve(import.meta.dir, ".tmp");
const made: string[] = [];
afterAll(() =>
	Promise.all(made.map((dir) => rm(dir, { recursive: true, force: true }))),
);

/** Compiles `contract` into a fresh project with `answers`, through the MCP server alone. */
async function build(
	name: string,
	contract: string,
	answers: Record<string, string>,
) {
	const dir = join(TMP, `test-contract-${name}`);
	made.push(dir);
	await rm(dir, { recursive: true, force: true });
	await mkdir(dir, { recursive: true });
	await writeFile(
		join(dir, "tsconfig.json"),
		JSON.stringify({ extends: "../../tsconfig.json", include: ["src"] }),
	);
	const mcp = await connectMcp(dir);
	try {
		const draft = await mcp.callTool("afora_from_contract", { contract });
		const upsert = upsertOfDraft(draft.text, answers);
		const written = await mcp.callTool("afora_spec_upsert", upsert);
		return { dir, draft: JSON.parse(draft.text), written: written.text };
	} finally {
		await mcp.close();
	}
}

/**
 * The answers each brief gives to what its table leaves open: anyone buys a
 * ticket, and an event is read and changed by the organizer who created it.
 * Brief 2 says the second in its table.
 */
const REFERENCE = {
	2: { q1: "a" },
	3: { q1: "a", q2: "a", q3: "a" },
} as const;

describe("the specs compiled from the briefs (#467)", () => {
	for (const brief of [2, 3] as const) {
		test(`brief ${brief}: its table and the reference answers hold every invariant, offline (#467)`, async () => {
			const table = tableOf(await briefText(brief));
			const { dir, draft, written } = await build(
				`b${brief}`,
				table,
				REFERENCE[brief],
			);
			expect(
				(draft.questions ?? []).map((question: { id: string }) => question.id),
			).toEqual(Object.keys(REFERENCE[brief]));
			expect(draft.left).toBeUndefined();
			expect(JSON.parse(written)).toMatchObject({
				written: true,
				warnings: [],
			});
			const child = Bun.spawn(
				["bun", "eval/check.ts", "afora", dir, String(brief)],
				{ cwd: import.meta.dir, stdout: "pipe", stderr: "pipe" },
			);
			const { checks, passed } = JSON.parse(
				await new Response(child.stdout).text(),
			) as Evaluation;
			expect(checks.filter((check) => !check.ok)).toEqual([]);
			expect(passed).toEqual({
				sensitive: true,
				undeclared: true,
				problems: true,
				unique: true,
				ownership: true,
				concurrency: true,
			});
		}, 60_000);
	}
});

describe("a compiled domain of another brief, over HTTP (#467)", () => {
	const LIBRARY = `Loan { status: active|returned = active }
POST /api/members { name, email, password } -> 201 { member } | 409
POST /api/login { email, password } -> 200 { member, token } | 401
POST /api/books token { title, isbn, copies: integer >= 1 } -> 201 { book } | 409 the isbn is taken
GET /api/books -> 200 { books }
POST /api/books/{bookId}/loans token -> 201 { loan } | 404 | 409 no copies left
GET /api/loans token -> 200 { items, total }
POST /api/loans/{id}/return token -> 200 { loan } | 403 | 404 | 409 already returned`;

	test("owners, limits, states and unique keys hold (#467)", async () => {
		const { dir, draft, written } = await build("library", LIBRARY, {});
		const asked = draft.questions as {
			id: string;
			ask: string;
			options: Record<string, string>;
		}[];
		// The first options are the strict ones; anyone may borrow any book.
		const borrow = asked.find(({ ask }) => ask.includes("for a given Book?"));
		const any = Object.entries(borrow?.options ?? {}).find(([, text]) =>
			text.startsWith("any caller"),
		)?.[0] as string;
		expect(JSON.parse(written)).toMatchObject({ written: true });
		await rm(dir, { recursive: true, force: true });
		await build("library", LIBRARY, { [borrow?.id as string]: any });

		process.env.JWT_SECRET = EVAL_JWT_SECRET;
		const { App } = await import(join(dir, "src/domain/index.ts"));
		// Other applications of these tests are the registered one of the process.
		await App.start({ register: false });
		const api = App.outputs.Api.build();
		const send = async (
			method: string,
			path: string,
			token?: string,
			body?: unknown,
		) => {
			const response: Response = await api.request(`/api${path}`, {
				method,
				headers: {
					...(body === undefined ? {} : { "content-type": "application/json" }),
					...(token ? { authorization: `Bearer ${token}` } : {}),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
			});
			const text = await response.text();
			return { status: response.status, json: text ? JSON.parse(text) : {} };
		};
		const member = async (name: string): Promise<string> => {
			const account = {
				email: `${name}@example.com`,
				password: "L1brary!pass",
			};
			const made = await send("POST", "/members", undefined, {
				name,
				...account,
			});
			expect(made.status).toBe(201);
			return (await send("POST", "/login", undefined, account)).json.token;
		};
		const ana = await member("ana");
		const bea = await member("bea");
		const book = { title: "Dune", isbn: "978-0", copies: 2 };
		expect((await send("POST", "/books", undefined, book)).status).toBe(401);
		const { status, json } = await send("POST", "/books", ana, book);
		expect(status).toBe(201);
		expect((await send("POST", "/books", bea, book)).status).toBe(409);
		expect((await send("GET", "/books")).json.books).toHaveLength(1);

		const loans = `/books/${json.book.id}/loans`;
		const at = await Promise.all(
			Array.from({ length: 5 }, () => send("POST", loans, bea)),
		);
		expect(at.map((one) => one.status).sort()).toEqual([
			201, 201, 409, 409, 409,
		]);
		const { id } = at.find((one) => one.status === 201)?.json.loan ?? {};
		expect((await send("GET", "/loans", bea)).json.total).toBe(2);
		expect((await send("GET", "/loans", ana)).json.total).toBe(0);
		// A 403 of the contract is told apart from a 404.
		expect((await send("POST", `/loans/${id}/return`, ana)).status).toBe(403);
		expect((await send("POST", `/loans/${id}/return`, bea)).status).toBe(200);
		expect((await send("POST", `/loans/${id}/return`, bea)).status).toBe(409);
		// What was returned no longer counts.
		expect((await send("POST", loans, bea)).status).toBe(201);
		expect((await send("POST", loans, bea)).status).toBe(409);
	}, 60_000);
});

describe("--context contract (#467)", () => {
	test("the prompt is what the server says and a few lines, and tells no guarantee (#467)", async () => {
		expect(planOf(["--context", "contract"], {}).context).toBe("contract");
		const { dir } = await build("prompt", "GET /a -> 200 { a }", {});
		const mcp = await connectMcp(dir);
		try {
			const system = await systemPrompt(mcp, "memory", 3, "contract");
			expect(system).toStartWith(mcp.client.getInstructions() ?? "-");
			expect(system).toContain("afora_from_contract");
			expect(system).not.toContain("<resource");
			expect(system.length).toBeLessThan(1_400);
			for (const told of ["hash", "409", "422", "owner", "concurren"]) {
				expect(system).not.toContain(told);
			}
		} finally {
			await mcp.close();
		}
	});

	test("--dry-run measures the turns of a contract run, and calls no model (#467)", async () => {
		const env = { ...process.env };
		delete env.ANTHROPIC_API_KEY;
		delete env.ANTHROPIC_AUTH_TOKEN;
		const child = Bun.spawn(
			[
				"bun",
				"scripts/eval.ts",
				...["--runs", "3", "--briefs", "2,3", "--sides", "afora"],
				...["--context", "contract", "--dry-run"],
			],
			{ cwd: import.meta.dir, env, stdout: "pipe", stderr: "pipe" },
		);
		const stdout = await new Response(child.stdout).text();
		expect(await child.exited).toBe(0);
		expect(stdout).toContain("context  contract");
		// The table, the draft and the sentence that ends the run.
		expect(stdout).toMatch(/afora\s+3\s+memory\s+3\s+~9 /);
	}, 60_000);

	test("lean offers afora_from_contract nowhere, so a contract run is measured against it; cold keeps the real server (#467)", async () => {
		const dir = join(TMP, "test-contract-lean");
		made.push(dir);
		await mkdir(dir, { recursive: true });
		const real = await connectMcp(dir);
		const mcp = withoutContract(real);
		try {
			const tools = await toolsOf(mcp);
			const read = await mcp.callTool("afora_spec_read", {});
			const said = JSON.stringify([
				await systemPrompt(mcp, "memory", 3, "lean"),
				tools,
				read.text,
			]);
			expect(said).not.toContain(CONTRACT_TOOL);
			expect(said).not.toContain('"draft"');
			expect(read.text).toContain("afora_catalog");
			expect(
				(await mcp.callTool(CONTRACT_TOOL, { contract: "GET /a -> 200 { a }" }))
					.isError,
			).toBe(true);
			// The real server, as cold and contract get it, offers it.
			expect((await toolsOf(real)).map(({ name }) => name)).toContain(
				CONTRACT_TOOL,
			);
		} finally {
			await mcp.close();
		}
	});

	test("the docs read through lean say nothing of afora_from_contract or its drafts (#467)", async () => {
		const dir = join(TMP, "test-contract-docs");
		made.push(dir);
		await mkdir(dir, { recursive: true });
		const real = await connectMcp(dir);
		const mcp = withoutContract(real);
		// What names the tool, its section, or a key only a draft takes.
		const TRACE =
			/from_contract|HTTP contract|route table|upserts|collisions|`replace`|`answers`|\{ ?draft|"draft":|`draft`/i;
		try {
			for (const args of [
				{ name: "agent-guide" },
				{ name: "building-with-an-agent" },
				{ name: "cli" },
				{ search: "contract" },
				{ search: "draft" },
			]) {
				const { text } = await mcp.callTool("afora_docs", args);
				expect(text).not.toMatch(TRACE);
				// The real server has it: the filter is what hides it.
				if ("name" in args) {
					expect((await real.callTool("afora_docs", args)).text).toMatch(TRACE);
				}
			}
			const cli = (await mcp.callTool("afora_docs", { name: "cli" })).text;
			// The rest of a page stays, a row about another tool with it.
			expect(cli).toContain("| `afora_spec_upsert`");
			const unknown = await mcp.callTool("afora_spec_upsert", {
				draft: "00000000",
			});
			expect(unknown.text).not.toMatch(TRACE);
		} finally {
			await mcp.close();
		}
	});

	test("run.json says whether a run called afora_from_contract (#467)", async () => {
		const dir = join(TMP, "test-contract-called");
		made.push(dir);
		await mkdir(dir, { recursive: true });
		expect(await calledContract(dir)).toBe(false);
		await writeFile(
			join(dir, "tool-calls.json"),
			JSON.stringify([{ tool: "afora_spec_read" }, { tool: CONTRACT_TOOL }]),
		);
		expect(await calledContract(dir)).toBe(true);
	});

	test("a brief is one entry of eval/briefs.ts, with its file (#467)", async () => {
		for (const version of BRIEF_VERSIONS) {
			const { file } = BRIEFS[version as BriefVersion];
			expect(await Bun.file(join(import.meta.dir, file)).exists()).toBe(true);
		}
		expect(BRIEFS_TEXT).toBe("1, 2, 3, 4 or 5");
		expect(() => planOf(["--briefs", "99"], {})).toThrow(BRIEFS_TEXT);
	});
});

describe("brief 4, the held-out brief, in the contract context (#467)", () => {
	test("its route table is the lines of its table, and a contract run is planned for it", async () => {
		const brief = await briefText(4);
		const table = tableOf(brief);
		expect(table.split("\n").every((line) => line.startsWith("|"))).toBe(true);
		expect(table).toContain("/api/jars/{jarId}/withdrawals");
		const plan = planOf(
			["--briefs", "4", "--context", "contract", "--sides", "afora"],
			{},
		);
		expect(plan.briefs).toEqual([4]);
	});

	// Not tuned to the brief: what the compiler makes of its table is a result.
	test("the compiler's reading of its table is recorded, not asserted to pass", async () => {
		const table = tableOf(await briefText(4));
		const { draft, written } = await build("held-out", table, {});
		const asked = (draft.questions ?? []).map(
			({ id, ask }: { id: string; ask: string }) => `${id}: ${ask}`,
		);
		console.log(
			"held-out contract: questions",
			JSON.stringify(asked),
			"left",
			JSON.stringify(draft.left),
			"written",
			written.slice(0, 600),
		);
		expect(typeof draft.draft).toBe("string");
	}, 60_000);
});
