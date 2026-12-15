import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { GUIDE } from "../src/guide";
import { around } from "../src/tools";
import { type Connected, connect, makeProject, removeProject } from "./project";

const ROOT = resolve(import.meta.dir, "../../..");
const doc = (path: string) => readFile(join(ROOT, path), "utf8");

/** The paragraph of the guide that starts with `start`, up to the next item. */
function paragraph(text: string, start: string): string {
	const from = text.indexOf(start);
	expect(from).toBeGreaterThanOrEqual(0);
	const next = text.indexOf("\n- ", from + start.length);
	return text.slice(from, next < 0 ? undefined : next);
}

describe("owner keys named by the domain (#424)", () => {
	test("guide: the owner paragraph suggests a domain-named owner key with owner.key (#424)", () => {
		const options = paragraph(GUIDE, "Options: `as`");
		expect(options).toContain('"organizerId": "id"');
		expect(options).toContain(
			'"owner": { "key": "organizerId", "context": "userId" }',
		);
		expect(options).toContain("ownerId");
		expect(options).toContain("ownable");
	});

	test("guide: the plugins line says ownable adds ownerId (#424)", () => {
		const plugins = paragraph(GUIDE, "- `plugins`: Std record plugins");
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
	test("guide says a read-then-write use case belongs in a command with transaction: true (#425)", () => {
		const commands = paragraph(GUIDE, "- `commands`: `useCases` maps");
		expect(commands).toContain("reads and then writes");
		expect(commands).toContain(
			"the command that holds it sets `transaction: true`",
		);
		const steps = GUIDE.slice(GUIDE.indexOf("## Steps or code"));
		expect(steps).toContain("`transaction: true`");
	});

	test("guide states which providers serialize transactions: in memory and SQLite yes, Postgres/MySQL no, DynamoDB refuses (#425)", () => {
		const commands = paragraph(GUIDE, "- `commands`: `useCases` maps");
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

	test("guide says the validator warns about a read-then-write use case without transaction (#425)", () => {
		const commands = paragraph(GUIDE, "- `commands`: `useCases` maps");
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
	test("guide lists the ordering ensure kinds and the count guard pattern (#426)", () => {
		const steps = paragraph(GUIDE, "- Steps run in order");
		for (const kind of ["lessThan", "atMost", "atLeast", "greaterThan"]) {
			expect(steps).toContain(kind);
		}
		expect(steps).toContain("invalid_comparison");
		expect(steps).toContain(
			"a count guard is `find <repo>.count` + `ensure lessThan`",
		);
	});
});
