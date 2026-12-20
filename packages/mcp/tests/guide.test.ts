import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GUIDE } from "../src/guide";
import { around } from "../src/tools";
import { type Connected, connect, makeProject, removeProject } from "./project";

const ROOT = resolve(import.meta.dir, "../../..");
const doc = (path: string) => readFile(join(ROOT, path), "utf8");
/** The full reference the short guide indexes, served by afora_docs as agent-guide. */
const AGENT = await doc("docs/agent-guide.md");

/** The paragraph of the guide that starts with `start`, up to the next item. */
function paragraph(text: string, start: string): string {
	const from = text.indexOf(start);
	expect(from).toBeGreaterThanOrEqual(0);
	const next = text.indexOf("\n- ", from + start.length);
	return text.slice(from, next < 0 ? undefined : next);
}

/** The `## heading` section of a page, up to the next one. */
function section(text: string, heading: string): string {
	const from = text.indexOf(`\n## ${heading}\n`);
	expect(from).toBeGreaterThanOrEqual(0);
	const next = text.indexOf("\n## ", from + heading.length + 4);
	return text.slice(from, next < 0 ? undefined : next);
}

/** The ```json fences of a page: their info string, the line before them and their body. */
function jsonBlocks(
	text: string,
): { info: string; before: string; body: string }[] {
	const blocks: { info: string; before: string; body: string }[] = [];
	const lines = text.split("\n");
	for (let i = 0; i < lines.length; i++) {
		const open = /^```(json\S*(?: \S+)?)$/.exec(lines[i] as string);
		if (!open) continue;
		const end = lines.indexOf("```", i + 1);
		blocks.push({
			info: open[1] as string,
			before: lines[i - 1] ?? "",
			body: lines.slice(i + 1, end).join("\n"),
		});
		i = end;
	}
	return blocks;
}

/** Validates `spec` with afora_spec_validate in a fresh project. */
async function validated(spec: unknown): Promise<{
	valid: boolean;
	issues: { code: string; path: unknown[]; message: string }[];
}> {
	const dir = await makeProject();
	const client = await connect({ project: dir, discover: false });
	try {
		const result = await client.call("afora_spec_validate", { spec });
		expect(result.isError).toBe(false);
		return result.data;
	} finally {
		await client.close();
		await removeProject(dir);
	}
}

describe("owner keys named by the domain (#424)", () => {
	test("agent guide: the owner paragraph suggests a domain-named owner key with owner.key (#424)", () => {
		const options = paragraph(AGENT, "Options: `as`");
		expect(options).toContain('"organizerId": "id"');
		expect(options).toContain(
			'"owner": { "key": "organizerId", "context": "userId" }',
		);
		expect(options).toContain("ownerId");
		expect(options).toContain("ownable");
	});

	test("agent guide: the plugins line says ownable adds ownerId (#424)", () => {
		const plugins = paragraph(AGENT, "- `plugins`: Std record plugins");
		expect(plugins).toContain("ownable (adds `ownerId`)");
	});

	test("docs: std-use-cases shows owner with a domain key such as organizerId (#424)", async () => {
		const page = await doc("docs/std-use-cases.md");
		const at = page.indexOf("**`owner`**");
		const section = page.slice(at, page.indexOf("### List by a key", at));
		expect(section).toContain("organizerId: ctx.id");
		expect(section).toContain('key: "organizerId"');
	});
});

describe("transaction: true and what it isolates (#425)", () => {
	test("agent guide says a read-then-write use case belongs in a command with transaction: true (#425)", () => {
		const commands = paragraph(AGENT, "- `commands`: `useCases` maps");
		expect(commands).toContain("reads and then writes");
		expect(commands).toContain(
			"the command that holds it sets `transaction: true`",
		);
		expect(section(AGENT, "Steps or code")).toContain(
			"the command that\n  holds it sets `transaction: true`",
		);
	});

	test("agent guide states which providers serialize transactions: in memory and SQLite yes, Postgres/MySQL no, DynamoDB refuses (#425)", () => {
		const commands = paragraph(AGENT, "- `commands`: `useCases` maps");
		expect(commands).toContain("in memory");
		expect(commands).toContain("synchronous SQLite");
		expect(commands).toContain("one at a time");
		expect(commands).toContain("Postgres and MySQL");
		expect(commands).toContain("default isolation");
		expect(commands).toContain("asynchronous SQLite");
		expect(commands).toContain("unique key");
		expect(commands).toContain(
			"DynamoDB has no transactions and refuses the flag",
		);
	});

	test("agent guide says the validator warns about a read-then-write use case without transaction (#425)", () => {
		const commands = paragraph(AGENT, "- `commands`: `useCases` maps");
		expect(commands).toContain("The validator warns");
		expect(commands).toContain("`read_then_write_without_transaction`");
		expect(commands).toContain("`warnings` beside `issues`");
		expect(commands).toContain("`valid` stays true");
	});

	test("docs/commands.md step 4 states the isolation of concurrent calls per provider (#425)", async () => {
		const page = await doc("docs/commands.md");
		const step = page.slice(
			page.indexOf("4. With `transaction: true`"),
			page.indexOf("5. The events are drained"),
		);
		expect(step).toContain("one at a time");
		expect(step).toContain("Postgres");
		expect(step).toContain("asynchronous SQLite");
		expect(step).toContain("DynamoDB");
		expect(step).toContain("packages/drizzle/README.md#transactions");
	});

	test("around cuts a long line at word boundaries (#425)", () => {
		const words = Array.from({ length: 80 }, (_, i) => `word${i}`);
		const line = [...words.slice(0, 40), "needle", ...words.slice(40)].join(
			" ",
		);
		const cut = around(line, "needle");
		expect(cut).toContain("needle");
		expect(cut.length).toBeLessThanOrEqual(246);
		const inner = cut.replace(/^\.\.\./, "").replace(/\.\.\.$/, "");
		for (const piece of inner.split(" ")) {
			expect(piece === "needle" || words.includes(piece)).toBe(true);
		}
		// A match outside a code span is preferred to one inside it.
		const coded = `\`needle()\` ${words.join(" ")} plain needle here ${words.join(" ")}`;
		expect(around(coded, "needle")).toContain("plain needle here");
		// A short line is given whole.
		expect(around("  a short needle  ", "needle")).toBe("a short needle");
	});
});

describe("afora_docs search (#425)", () => {
	const projects: string[] = [];
	const clients: Connected[] = [];
	afterEach(async () => {
		await Promise.all(clients.splice(0).map((client) => client.close()));
	});
	afterAll(async () => {
		await Promise.all(projects.map(removeProject));
	});

	test('afora_docs search "transaction" returns the repositories line with "one at a time" (#425)', async () => {
		const dir = await makeProject({});
		projects.push(dir);
		const client = await connect({ project: dir });
		clients.push(client);
		const found = await client.call("afora_docs", { search: "transaction" });
		expect(found.isError).toBe(false);
		const repositories = found.data.pages.find(
			(page: { name: string }) => page.name === "repositories",
		);
		expect(repositories).toBeDefined();
		expect(
			repositories.lines.some((line: string) => line.includes("one at a time")),
		).toBe(true);
	});
});

describe("ensure with an ordering kind (#426)", () => {
	test("agent guide lists the ordering ensure kinds and the count guard pattern (#426)", () => {
		const steps = paragraph(AGENT, "- Steps run in order");
		for (const kind of ["lessThan", "atMost", "atLeast", "greaterThan"]) {
			expect(steps).toContain(kind);
		}
		expect(steps).toContain("else InvalidUseCaseStep `invalid_comparison`");
		expect(steps).toContain(
			"a count guard is `find <repo>.count` + `ensure lessThan`",
		);
	});
});

describe("the short guide keeps the rules that kept applications correct", () => {
	test("it is short: the workflow, the rules, a shape and an index", () => {
		expect(GUIDE.length).toBeLessThan(8_000);
		for (const heading of [
			"## Workflow",
			"## Rules that keep an application correct",
			"## Shape",
			"## Where the rest is",
		]) {
			expect(GUIDE).toContain(heading);
		}
	});

	test("upsert one declaration at a time, what it references first", () => {
		expect(GUIDE).toContain("**one declaration at a time**");
		expect(GUIDE).toContain("each after what it references");
	});

	test("the owner key named by the domain (#424)", () => {
		const rule = paragraph(GUIDE, "- **Name the owner key by the domain.**");
		expect(rule).toContain('"organizerId": "id"');
		expect(rule).toContain(
			'"owner": { "key": "organizerId", "context": "userId" }',
		);
		expect(rule).toContain("`ownerId`, the key of the `ownable` plugin");
	});

	test('`"key": "id"` is not for create or register, as the validator says', async () => {
		const rule = paragraph(GUIDE, "- **Name the owner key by the domain.**");
		expect(rule).toContain(
			'(`"key": "id"` when the entity is the caller, not on create or register)',
		);
		const spec = (generic: string) => ({
			version: 1,
			entities: {
				User: {
					fields: { name: "text" },
					change: ["name"],
					plugins: ["authenticatable"],
				},
			},
			repositories: {
				Users: {
					entity: "User",
					actions: ["findById", "findByEmail", "create", "update"],
				},
			},
			useCases: {
				Op: {
					generic,
					repository: "Users",
					options: { owner: { key: "id", context: "userId" } },
				},
			},
		});
		for (const generic of ["create", "register"]) {
			const result = await validated(spec(generic));
			expect(result.issues).toEqual([
				expect.objectContaining({
					code: "invalid_generic_option",
					message: expect.stringContaining(
						'owner.key "id" compares an entity with the caller',
					),
				}),
			]);
		}
		expect((await validated(spec("update"))).issues).toEqual([]);
	});

	test("transaction: true on a read-then-write use case, and what each provider isolates (#425)", () => {
		const rule = paragraph(GUIDE, "- **A use case that reads and then writes");
		expect(rule).toContain("sets `transaction: true`");
		expect(rule).toContain("synchronous SQLite");
		expect(rule).toContain("one at a time");
		expect(rule).toContain("Postgres and MySQL");
		expect(rule).toContain("default isolation");
		expect(rule).toContain("asynchronous SQLite");
		expect(rule).toContain("unique key");
		expect(rule).toContain("DynamoDB has no");
		expect(rule).toContain("`read_then_write_without_transaction`");
		expect(rule).toContain("`valid` stays true");
	});

	test("the ordering comparisons of ensure and the count guard (#426)", () => {
		const rule = paragraph(GUIDE, "- **Compare in order with `ensure`.**");
		for (const kind of ["lessThan", "atMost", "atLeast", "greaterThan"]) {
			expect(rule).toContain(kind);
		}
		// A runtime error of the steps, not an issue of the validator.
		expect(rule.replace(/\s+/g, " ")).toContain(
			"else `InvalidUseCaseStep` `invalid_comparison` at run time.",
		);
		expect(rule).toContain(
			"A count guard is `find <repo>.count` + `ensure lessThan`",
		);
	});

	test("the access of every operation and the repository action rules", () => {
		expect(
			paragraph(GUIDE, "- **Decide the access of every operation.**"),
		).toContain("No `access` on a use case means nothing is checked");
		const actions = paragraph(
			GUIDE,
			"- **Repository actions follow the keys.**",
		);
		expect(actions).toContain(
			"`findBy<Key>` only for unique keys (id, `unique`, slug fields, unique plugin keys)",
		);
		expect(actions).toContain(
			"`findManyBy<Key>` only for keys that are not unique",
		);
	});

	test("a project written in code gets TypeScript in its style, not an afora.json", () => {
		const intro = GUIDE.slice(0, GUIDE.indexOf("## Workflow")).replace(
			/\s+/g,
			" ",
		);
		expect(intro).toContain(
			"In a project written in code (`--app`), write TypeScript, in its style, not a spec, and do not create an afora.json.",
		);
	});

	test("every page the index names is served by afora_docs, with the sections it names", async () => {
		const index = section(GUIDE, "Where the rest is");
		const rows = index
			.split("\n")
			.filter(
				(line) =>
					line.startsWith("| ") &&
					!line.startsWith("| Topic") &&
					!line.startsWith("| ---"),
			)
			.map((line) => (line.split(" | ")[1] as string).replace(/ \|$/, ""));
		expect(rows.length).toBe(10);
		const dir = await makeProject();
		const client = await connect({ project: dir, discover: false });
		try {
			for (const row of rows) {
				// `<page>`, then the sections of that page, if any.
				const [, name, sections = ""] =
					/^`([^`]+)`(?:, (?:sections? )?(.+))?$/.exec(row) ?? [];
				expect(name).toBeDefined();
				const page = await client.call("afora_docs", { name });
				expect(page.isError).toBe(false);
				for (const heading of sections
					.split(/ and (?=[A-Z])/)
					.filter(Boolean)) {
					expect(page.data.text).toContain(`\n## ${heading}\n`);
				}
			}
		} finally {
			await client.close();
			await removeProject(dir);
		}
	});

	test("its example is a valid spec that generates code that type-checks", async () => {
		const start = GUIDE.indexOf("```json") + "```json".length;
		const spec = JSON.parse(GUIDE.slice(start, GUIDE.indexOf("```", start)));
		const dir = await makeProject();
		const client = await connect({ project: dir, discover: false });
		try {
			const written = await client.call("afora_spec_write", { spec });
			expect(written.data.written).toBe(true);
			expect(written.data.warnings).toEqual([]);
			const generated = await client.call("afora_generate");
			expect(generated.data.generated).toBe(true);
			expect(generated.data.typecheck.diagnostics).toEqual([]);
		} finally {
			await client.close();
			await removeProject(dir);
		}
	});
});

describe("the examples of the agent guide", () => {
	test("each JSON block is checked as afora.json, or skipped because it is not a whole spec", () => {
		const blocks = jsonBlocks(AGENT);
		expect(blocks.map((block) => block.info)).toEqual([
			"json afora",
			"json afora:partial",
			"json afora:partial",
			"json",
		]);
		const skipped = blocks.filter((block) => block.info === "json");
		for (const block of skipped) {
			expect(block.before).toMatch(/^<!-- docs:code skip: .+ -->$/);
			expect(() => JSON.parse(block.body)).toThrow();
		}
	});

	test("Shape, Exceptions and use cases, and Commands and outputs are one valid spec", async () => {
		const [shape, useCases, commands] = jsonBlocks(AGENT).map((block) =>
			block.info.startsWith("json afora") ? JSON.parse(block.body) : undefined,
		);
		const spec = { ...shape, ...useCases, ...commands };
		expect(Object.keys(spec)).toContain("outputs");
		const result = await validated(spec);
		expect(result.issues).toEqual([]);
		expect(result.valid).toBe(true);
	});
});

describe("spec-issue-codes agrees with the validator", () => {
	const CODES = doc("docs/reference/spec-issue-codes.md");

	test("repositories: relations stop at an entity, as extra_relation says", async () => {
		const repos = section(await CODES, "Repositories and providers");
		expect(repos).not.toContain("directly or deeper");
		expect(repos).toContain("listing `Orgs` there is `extra_relation`");
		const spec = (relations: string[]) => ({
			version: 1,
			entities: {
				Org: { fields: { name: "text" } },
				User: { fields: { name: "text", org: "Org" } },
				Post: { fields: { title: "text", author: "User" } },
			},
			repositories: {
				Orgs: { entity: "Org", actions: ["findById"] },
				Users: { entity: "User", actions: ["findById"], relations: ["Orgs"] },
				Posts: { entity: "Post", actions: ["findById"], relations },
			},
		});
		expect((await validated(spec(["Users"]))).issues).toEqual([]);
		expect(
			(await validated(spec(["Users", "Orgs"]))).issues.map(
				(issue) => issue.code,
			),
		).toEqual(["extra_relation"]);
	});

	test("repositories: findBy<Key> takes the keys the guide names, and the keyless actions need none", async () => {
		const repos = section(await CODES, "Repositories and providers");
		expect(repos).toContain(
			"`id`, the keys in the entity's `unique`, fields whose property is always unique (`slug`) and the unique keys of its plugins (`email` of `authenticatable`)",
		);
		const keyless = [
			"create",
			"update",
			"delete",
			"restore",
			"increment",
			"count",
			"findMany",
			"exists",
			"findPage",
			"findCursor",
			"explain",
			"forEachPage",
		];
		expect(repos).toContain(
			`${keyless
				.map((action) => `\`${action}\``)
				.slice(0, -1)
				.join(", ")} and \`forEachPage\` need no key`,
		);
		const result = await validated({
			version: 1,
			entities: {
				Member: {
					fields: {
						name: "text",
						slug: "slug",
						code: "string",
						views: "integer",
					},
					unique: ["code"],
					change: ["views"],
					plugins: ["authenticatable"],
				},
			},
			repositories: {
				Members: {
					entity: "Member",
					deletion: "soft",
					actions: [
						"findById",
						"findBySlug",
						"findByCode",
						"findByEmail",
						"findManyByName",
						...keyless,
					],
				},
			},
		});
		expect(result.issues).toEqual([]);
	});

	test("errors while the steps run: the codes InvalidUseCaseStep carries, and which of them the validator also gives", async () => {
		const runtime = section(await CODES, "Errors while the steps run");
		const listed = [...runtime.matchAll(/^\| `([a-z_]+)`/gm)].map(
			(match) => match[1],
		);
		expect(listed).toEqual([
			"invalid_args",
			"invalid_comparison",
			"invalid_target",
		]);
		expect(runtime).toContain("`InvalidUseCaseStep`");
		const run = await doc("src/core/use-case/steps/actions.ts");
		for (const code of listed) expect(run).toContain(`"${code}"`);
		// invalid_args is also a spec issue (a run whose args and params differ
		// in count): the page says so, and only the other two are runtime only.
		const never = runtime
			.split(/(?<=\.)\s/)
			.find((sentence) => sentence.includes("never come back"));
		expect(never).toBe(
			"`invalid_comparison` and `invalid_target` never come back from `afora_spec_validate`.",
		);
		const validator = await doc("packages/codegen/src/use-case.ts");
		expect(validator).toContain('"invalid_args"');
		expect(validator).not.toContain('"invalid_comparison"');
		expect(validator).not.toContain('"invalid_target"');
		const issues = section(await CODES, "Steps");
		expect(issues).toMatch(/^\| `invalid_args` /m);
		expect(runtime).toContain("`invalid_args` does, as an issue (above)");
		// The short guide sends every code to this page.
		expect(section(GUIDE, "Where the rest is")).toContain(
			"`reference/spec-issue-codes`",
		);
	});
});
