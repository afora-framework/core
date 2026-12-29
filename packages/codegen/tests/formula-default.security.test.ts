import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { linesOf, main } from "../src/main";

// A key of a formula that starts with another value is a change the lock
// refuses, and a lock written before that was told is not refused for it.

const base = join(import.meta.dir, ".tmp");
mkdirSync(base, { recursive: true });
const root = mkdtempSync(join(base, "formula-default-"));
afterAll(() => rmSync(root, { recursive: true }));

const entryOf = (more: object, values = ["member", "admin"]) => ({
	name: "roled",
	version: "1.0.0",
	module: "roles",
	export: "Roles",
	recordPlugins: [
		{
			name: "roled",
			version: "1.0.0",
			fields: { role: { name: "role", schema: { enum: values }, ...more } },
		},
	],
});
const SPEC = {
	version: 1,
	// So that the only warnings `check` can tell are those of the lock (#695).
	experimental: ["formulas"],
	name: "desk",
	provider: "inMemory",
	entities: { User: { fields: { name: "text" }, formulas: ["roled"] } },
	repositories: { Users: { entity: "User", actions: ["findById"] } },
};

let count = 0;
function project(accepted: object, installed: object) {
	const dir = join(root, String(count++));
	mkdirSync(dir);
	const [file, catalog, lock] = [
		"afora.json",
		"catalog.ts",
		"afora.lock.json",
	].map((name) => join(dir, name)) as [string, string, string];
	writeFileSync(file, JSON.stringify(SPEC));
	writeFileSync(
		catalog,
		`export const formulas = ${JSON.stringify([installed])};`,
	);
	writeFileSync(
		lock,
		JSON.stringify({
			lockVersion: 1,
			entities: {},
			formulas: { roled: accepted },
		}),
	);
	return {
		run: async (...command: string[]) => {
			const lines: string[] = [];
			const code = await main(
				[...command, file, "--formulas", catalog, "--no-discover"],
				{
					reporter: (event) =>
						void lines.push(...linesOf(event).map(({ text }) => text)),
				},
			);
			return { code, text: lines.join("\n") };
		},
		locked: () => JSON.parse(readFileSync(lock, "utf8")).formulas.roled,
	};
}

describe("the default of a key, and the lock", () => {
	test("SEC-138: check refuses another default under the same version", async () => {
		const { run } = project(
			entryOf({ default: "member" }),
			entryOf({ default: "admin" }),
		);
		const { code, text } = await run("check");
		expect(code).toBe(1);
		expect(text).toContain("[formula_version_changed]");
		expect(text).toContain('a default of "admin"');
	});

	test("SEC-138: a lock that does not say it is warned about, and upgrade-formula records it", async () => {
		const { run, locked } = project(
			entryOf({}),
			entryOf({ default: "member" }),
		);
		const before = await run("check");
		expect(before).toMatchObject({ code: 0 });
		expect(before.text).toContain("[formula_not_recorded]");
		expect(before.text).toContain('a default of "member"');
		expect((await run("upgrade-formula", "roled", "--yes")).code).toBe(0);
		expect(locked()).toEqual(entryOf({ default: "member" }));
		const after = await run("check");
		expect(after.code).toBe(0);
		expect(after.text).not.toContain("warning");
	});

	test("SEC-138: a lock that does not say it still refuses what else changed", async () => {
		const { run } = project(
			entryOf({}),
			entryOf({ default: "member" }, ["member", "admin", "owner"]),
		);
		const { code, text } = await run("check");
		expect(code).toBe(1);
		expect(text).toContain("[formula_version_changed]");
	});

	test("SEC-138: a default that is none of the values is not read", async () => {
		const { run } = project(entryOf({}), entryOf({ default: "root" }));
		const { code, text } = await run("check");
		expect(code).toBe(1);
		expect(text).toContain("is not one of its values");
	});
});
