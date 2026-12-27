/** Versions of a formula (#689): the lock, `upgrade-formula` and `remove`. */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { formulaEntriesOf } from "@afora/core/experimental";
import {
	Ratings,
	RatingsBefore,
} from "../../../src/std/formulas/versions.fixtures";
import { validateSpec } from "../src";
import { removeFormula } from "../src/formula-remove";
import { type CodegenEvent, linesOf, main } from "../src/main";
import type { CodegenOptions, Spec } from "../src/spec/types";
import {
	type Any,
	buildProject,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

const folders: string[] = [];
afterAll(async () => {
	for (const folder of folders) rmSync(folder, { recursive: true });
	await cleanProjects();
});

const entriesOf = (catalog: Any, module = "ratings") =>
	JSON.parse(
		JSON.stringify(formulaEntriesOf(catalog, { module, export: "Ratings" })),
	);
const v1 = entriesOf(RatingsBefore);
const v2 = entriesOf(Ratings);

const open = { public: true };
const specWith = (formulas: unknown[], more: Any = {}): Any => ({
	version: 1,
	name: "desk",
	provider: "inMemory",
	entities: {
		Item: { fields: { title: "text" }, change: ["title"], formulas, ...more },
	},
	repositories: { Items: { entity: "Item" } },
	commands: {
		Desk: {
			resources: {
				Items: {
					path: "/items",
					access: {
						create: open,
						get: open,
						list: open,
						update: open,
						delete: open,
					},
				},
			},
		},
	},
});

function project(spec: unknown, lock?: unknown) {
	const dir = mkdtempSync(join(tmpdir(), "afora-versions-"));
	folders.push(dir);
	const file = join(dir, "afora.json");
	const lockFile = join(dir, "afora.lock.json");
	writeFileSync(file, `${JSON.stringify(spec, null, "\t")}\n`);
	if (lock !== undefined)
		writeFileSync(lockFile, `${JSON.stringify(lock, null, "\t")}\n`);
	const run = async (entries: Any, ...args: string[]) => {
		const module = join(dir, `catalog-${Bun.hash(JSON.stringify(entries))}.ts`);
		writeFileSync(
			module,
			`export const formulas = ${JSON.stringify(entries)};`,
		);
		const events: CodegenEvent[] = [];
		const code = await main([...args, "--formulas", module, "--no-discover"], {
			reporter: (event) => void events.push(event),
			bin: "afora",
		});
		const text = events
			.flatMap(linesOf)
			.map((line) => line.text)
			.join("\n");
		return { code, text };
	};
	return {
		dir,
		file,
		lockFile,
		run,
		spec: () => JSON.parse(readFileSync(file, "utf8")),
		lock: () => JSON.parse(readFileSync(lockFile, "utf8")),
	};
}

describe("the versions in afora.lock.json", () => {
	test("afora check fails for a version that is not the one accepted, with what changed (#689)", async () => {
		const at = project(specWith(["rated"]), {
			lockVersion: 1,
			entities: { Kept: { schemaVersion: 1 } },
			formulas: { rated: v1[0] },
		});
		expect((await at.run(v1, "check", at.file)).code).toBe(0);

		const { code, text } = await at.run(v2, "check", at.file);
		expect(code).toBe(1);
		expect(text).toContain("formula_version_changed");
		expect(text).toContain("is 2.0.0, and afora.lock.json accepted 1.0.0");
		for (const change of [
			'key scoredAt: was "ratedAt"',
			"key note: is gone",
			"key level: a required key",
			"/{id}/score",
			"index byRating: is gone",
			"index byScore: added",
		]) {
			expect(text).toContain(change);
		}
		// generate says it, and goes on.
		const generated = await at.run(v2, "generate", at.file);
		expect(generated.text).toContain("formula_version_changed");
		expect(generated.code).toBe(0);

		const shown = await at.run(
			v2,
			"upgrade-formula",
			"rated",
			at.file,
			"--dry",
		);
		expect(shown.code).toBe(0);
		expect(at.lock().formulas.rated.version).toBe("1.0.0");
		// Who may call it, then the keys, then the rest.
		const weaker = shown.text.indexOf("! WEAKER: Desk.rate");
		const keys = shown.text.indexOf("key scoredAt");
		expect(weaker).toBeGreaterThanOrEqual(0);
		expect(keys).toBeGreaterThan(weaker);
		expect(shown.text).toContain('"path":"/{id}/score"');

		const unsaid = await at.run(v2, "upgrade-formula", "rated", at.file);
		expect(unsaid.code).toBe(1);
		expect(unsaid.text).toContain("pass --yes");
		const accepted = await at.run(
			v2,
			"upgrade-formula",
			"rated",
			at.file,
			"--yes",
		);
		expect(accepted.code).toBe(0);
		expect(at.lock().formulas.rated.version).toBe("2.0.0");
		expect(at.lock().entities).toEqual({ Kept: { schemaVersion: 1 } });
		expect((await at.run(v2, "check", at.file)).code).toBe(0);
	});

	test("a formula with no entry is not refused, and is told to be recorded (#689)", async () => {
		const lock = { lockVersion: 1, entities: {} };
		for (const given of [undefined, lock]) {
			const at = project(specWith(["rated", "publishable"]), given);
			const spec = at.spec();
			Object.assign(spec.commands.Desk.resources.Items.access, {
				publish: open,
				unpublish: open,
			});
			writeFileSync(at.file, JSON.stringify(spec));
			const { code, text } = await at.run(v1, "check", at.file);
			expect(code).toBe(0);
			expect(text).toContain("formula_not_recorded");
			expect(text).toContain("afora upgrade-formula rated");
			for (const name of ["rated", "publishable"]) {
				const done = await at.run(
					v1,
					"upgrade-formula",
					name,
					at.file,
					"--yes",
				);
				expect(done.code).toBe(0);
			}
			expect(Object.keys(at.lock().formulas)).toEqual(["publishable", "rated"]);
			const after = await at.run(v1, "check", at.file);
			expect(after.text).not.toContain("formula_not_recorded");
			const same = await at.run(v1, "upgrade-formula", "rated", at.file);
			expect(same.code).toBe(0);
			expect(same.text).toContain("is 1.0.0, as");
		}
	});

	test("one that changed under the same version is refused too, and a description is no change (#689)", async () => {
		const at = project(specWith(["rated"]), {
			lockVersion: 1,
			entities: {},
			formulas: { rated: v1[0] },
		});
		const changed = structuredClone(v1);
		delete changed[0].gives.indexes;
		const { code, text } = await at.run(changed, "check", at.file);
		expect(code).toBe(1);
		expect(text).toContain("changed under the same version, 1.0.0");
		const said = [{ ...v1[0], description: "Other words." }];
		expect((await at.run(said, "check", at.file)).code).toBe(0);
	});

	test("a standard formula is compared with what the lock says it gave (#689)", async () => {
		const at = project(specWith([]));
		const added = await at.run(
			[],
			...["add", "publishable", "--to", "Item", at.file, "--yes"],
			...[
				"--access",
				'{"publish":{"scopes":["w"]},"unpublish":{"public":true}}',
			],
		);
		expect(added.code).toBe(0);
		expect(added.text).toContain("recorded publishable");
		const lock = at.lock();
		const { publishable } = lock.formulas;
		publishable.version = "0.9.0";
		publishable.recordPlugins[0].fields.shownAt = {
			type: "dateTime",
			optional: true,
		};
		publishable.gives.useCases.publish.route.path = "/{id}/show";
		writeFileSync(at.lockFile, JSON.stringify(lock));
		const shown = await at.run([], "upgrade-formula", "publishable", at.file);
		expect(shown.text).toContain("publishable 0.9.0 -> 1.0.0");
		expect(shown.text).toContain("key shownAt: is gone");
		expect(shown.text).toContain("! ROWS:");
		expect(shown.text).toContain('"path":"/{id}/show"');
		expect((await at.run([], "check", at.file)).code).toBe(1);
	});

	test("what a package or a lock says prints in one line, with no control character (#689)", async () => {
		const strange = structuredClone(v1);
		strange[0].version = "0.9.0\u001b[2J\n! nothing changed";
		const at = project(specWith(["rated"]), {
			lockVersion: 1,
			entities: {},
			formulas: { rated: strange[0] },
		});
		for (const args of [
			["check", at.file],
			["upgrade-formula", "rated", at.file, "--dry"],
		]) {
			const { text } = await at.run(v1, ...args);
			expect(text).toContain("0.9.0");
			expect(text).not.toContain("\u001b");
			expect(text).not.toContain("\n! nothing changed");
		}
	});

	test("a lock that cannot be read is told, not replaced (#689)", async () => {
		const at = project(specWith(["rated"]), { lockVersion: 2 });
		const before = readFileSync(at.lockFile, "utf8");
		const { code, text } = await at.run(v1, "check", at.file);
		expect(code).toBe(1);
		expect(text).toContain("invalid_lock");
		const upgrade = ["upgrade-formula", "rated", at.file, "--yes"];
		expect((await at.run(v1, ...upgrade)).code).toBe(1);
		expect(readFileSync(at.lockFile, "utf8")).toBe(before);
		expect((await at.run(v1, "upgrade-formula")).code).toBe(2);
		expect((await at.run(v1, "remove", "rated")).code).toBe(2);
	});

	test("a damaged entry of a lock is told as one (#689)", async () => {
		const broken: Any[] = [
			{ recordPlugins: 3 },
			{ recordPlugins: [null] },
			{ recordPlugins: [{ name: "rated", version: "1.0.0" }] },
			{ requiredPlugins: [3] },
			{ useCasePlugins: [null] },
			{ options: { by: 1 } },
			{ gives: [] },
			{ gives: { useCases: { rate: 1 } } },
			{ gives: { events: { onCreate: 1 } } },
			{ drops: "note" },
			{ sensitive: 1 },
		];
		for (const damage of broken) {
			const at = project(specWith(["rated"]), {
				lockVersion: 1,
				entities: {},
				formulas: { rated: { ...v1[0], ...damage } },
			});
			const what = JSON.stringify(damage);
			const checked = await at.run(v1, "check", at.file);
			expect([what, checked.code]).toEqual([what, 1]);
			expect([what, checked.text]).toEqual([
				what,
				expect.stringContaining("invalid_lock"),
			]);
			const args = ["upgrade-formula", "rated", at.file, "--yes"];
			const upgrade = await at.run(v1, ...args);
			expect([what, upgrade.code]).toEqual([what, 1]);
			expect([what, upgrade.text]).toEqual([
				what,
				expect.stringContaining("is not a lock"),
			]);
		}
	});

	test("two formulas that share a plugin are compared as both were (#689)", async () => {
		const other = structuredClone(v1[0]);
		other.name = "other";
		other.gives = { indexes: { byNote: { where: ["note"] } } };
		delete other.useCasePlugins;
		const raise = (entry: Any, edit: (copy: Any) => void = () => {}) => {
			const copy = structuredClone(entry);
			copy.version = "2.0.0";
			copy.recordPlugins[0].fields.more = { type: "text", optional: true };
			edit(copy);
			return copy;
		};
		const next = [
			raise(v1[0], (copy) => {
				copy.gives.useCases.rate.access = open;
			}),
			raise(other),
		];
		const lock = {
			lockVersion: 1,
			entities: {},
			formulas: { rated: v1[0], other },
		};
		const at = project(specWith(["rated"]), lock);
		const args = ["upgrade-formula", "rated", at.file, "--dry"];
		const { text } = await at.run(next, ...args);
		expect(text).toStartWith("! WEAKER: Desk.rate");
		expect(text).not.toContain("were not compared");

		// Without the entry of the other one, nothing says what it was.
		const alone = project(specWith(["rated"]), {
			...lock,
			formulas: { rated: v1[0] },
		});
		const said = await alone.run(
			[next[0], raise(other)],
			"upgrade-formula",
			"rated",
			alone.file,
			"--dry",
		);
		expect(said.text).toStartWith("! WEAKER: Desk.rate");
	});

	test("access comes first when the API cannot be compared (#689)", async () => {
		const spec = specWith(["rated"]);
		spec.commands.Desk.resources.Items.access = open;
		const at = project(spec, {
			lockVersion: 1,
			entities: {},
			formulas: { rated: v1[0] },
		});
		const next = structuredClone(v1);
		next[0].version = "2.0.0";
		next[0].gives.useCases.rate.access = open;
		next[0].recordPlugins[0].fields.more = "text";
		const args = ["upgrade-formula", "rated", at.file, "--dry"];
		const { text } = await at.run(next, ...args);
		expect(text).toContain("were not compared");
		expect(text).toStartWith("! WEAKER: useCase rate: access:");
	});

	test("schema lock keeps them, and schema check tells another version (#689)", async () => {
		const at = project(specWith([]), {
			lockVersion: 1,
			entities: {},
			formulas: { rated: v1[0] },
		});
		const app = join(at.dir, "app.ts");
		const root = resolve(import.meta.dir, "../../../src");
		writeFileSync(
			app,
			`import { applicationOf, blueprintOf, entityOf } from ${JSON.stringify(join(root, "index.ts"))};
import { Ratings } from ${JSON.stringify(join(root, "std/formulas/versions.fixtures.ts"))};
class Item extends entityOf(blueprintOf((ctx) => ({ title: ctx.text })), { name: "Item", formulas: [Ratings.context.rated] }) {}
export const App = applicationOf({ name: "App", entities: { Item } });
`,
		);
		const events: CodegenEvent[] = [];
		const run = (...args: string[]) =>
			main(args, { reporter: (event) => void events.push(event) });
		const target = `${app}#App`;
		expect(await run("schema", "lock", target, "--out", at.lockFile)).toBe(0);
		expect(at.lock().formulas.rated).toEqual(v1[0]);
		expect(Object.keys(at.lock().entities)).toEqual(["Item"]);
		expect(await run("schema", "check", target, "--lock", at.lockFile)).toBe(1);
		const text = events.flatMap(linesOf).map((line) => line.text);
		expect(text.join("\n")).toContain('The formula "rated" is 2.0.0');
	});
});

describe("afora remove", () => {
	const fixtures = resolve(
		import.meta.dir,
		"../../../src/std/formulas/versions.fixtures.ts",
	);
	const catalogs: CodegenOptions = {
		formulas: entriesOf(Ratings, "../../ratings"),
	};
	const build = (spec: Spec) =>
		buildProject([{ root: ".", spec }], catalogs, {
			"ratings.ts": `export { Ratings } from ${JSON.stringify(fixtures)};\n`,
		});
	const removed = (spec: Any, dropKeys: boolean, options = catalogs): Any => {
		const result = removeFormula(
			spec,
			{},
			{ formula: "rated", entity: "Item", dropKeys },
			options,
		);
		expect(typeof result).toBe("object");
		return result;
	};
	const routesOf = (App: Any): string[] =>
		Object.values(App.describe().useCases).flatMap((useCase: Any) =>
			useCase.route ? [`${useCase.route.method} ${useCase.route.path}`] : [],
		);

	test("leaves no route of the formula, and every stored row is read (#689)", async () => {
		const spec = specWith(["rated"]);
		expect(validateSpec(spec, {}, catalogs)).toEqual([]);
		const { App: Before } = (await build(spec)).domains["."] as Any;
		expect(routesOf(Before)).toContain("post /items/{id}/score");
		const { item } = await Before.commands.Desk.run("create", { title: "a" });
		// Rows of version 1, of version 2, and after a removal that kept the keys.
		const rows = [
			{ ...item.toJSON(), scoredAt: "2026-01-02T03:04:05.000Z", level: 3 },
			{
				id: "01890a5d-ac96-774b-bcce-b302099a8057",
				createdAt: "2026-01-01T00:00:00.000Z",
				title: "b",
				note: "x",
				ratedAt: "2026-01-02T03:04:05.000Z",
			},
		];
		for (const dropKeys of [false, true]) {
			const { spec: next, gone, stays } = removed(spec, dropKeys);
			expect(gone.join("\n")).toContain("POST /items/{id}/score");
			expect(stays.length > 0).toBe(!dropKeys);
			expect(gone.includes("key level")).toBe(dropKeys);
			const project = await build(next);
			await lintAndTypecheck(project);
			const { App, Items } = project.domains["."] as Any;
			expect(routesOf(App).some((route) => /score|rate/.test(route))).toBe(
				false,
			);
			expect(routesOf(App)).toHaveLength(5);
			const entity = Items.entity;
			const { upcastRows } = await import(
				"../../../src/core/repository/upcast"
			);
			for (const row of rows) {
				const [read] = upcastRows({ name: "Items", entity } as Any, [
					row,
				]) as Any;
				const value = new entity(read).toJSON();
				expect(value.title).toBe(row.title);
				expect("level" in value).toBe(!dropKeys);
				expect("note" in value).toBe(false);
			}
		}
	}, 60_000);

	test("says what lets more through first, what goes and what stays, and writes it (#689)", async () => {
		const at = project(specWith(["ownable"]));
		const spec = at.spec();
		spec.commands.Desk.resources.Items.access = {
			get: open,
			list: open,
		};
		writeFileSync(at.file, JSON.stringify(spec, null, "\t"));
		const remove = ["remove", "ownable", "--from", "Item", at.file];
		const shown = await at.run(v2, ...remove, "--dry");
		expect(shown.code).toBe(0);
		expect(shown.text.indexOf("! WEAKER: Desk.")).toBeGreaterThanOrEqual(0);
		expect(shown.text.indexOf("! WEAKER: Desk.")).toBeLessThan(
			shown.text.indexOf("loses:"),
		);
		expect(shown.text).toContain("key ownerId, and its data");
		expect(at.spec()).toEqual(spec);
		expect((await at.run(v2, ...remove)).code).toBe(1);
		const written = await at.run(v2, ...remove, "--yes");
		expect(written.code).toBe(0);
		expect(at.spec().entities.Item.formulas).toBeUndefined();
		expect(at.spec().entities.Item.plugins).toEqual(["ownable"]);
	});

	test("takes the formula out of the lock once no entity has it (#689)", async () => {
		const at = project(specWith(["rated"]), {
			lockVersion: 1,
			entities: {},
			formulas: { rated: v2[0] },
		});
		const { code, text } = await at.run(
			v2,
			...["remove", "rated", "--from", "Item", at.file],
			...["--drop-keys", "--yes"],
		);
		expect(code).toBe(0);
		expect(text).toContain("destructive: true");
		expect(text).toContain('"$v"');
		// What it does not do: the columns are of the author.
		expect(text).toContain("no command of afora touches the columns");
		expect(text).toContain("DROP COLUMN");
		expect(at.lock()).toEqual({ lockVersion: 1, entities: {} });
		const kept = project(specWith(["rated"]));
		const stays = await kept.run(
			v2,
			...["remove", "rated", "--from", "Item", kept.file, "--dry"],
		);
		expect(stays.text).toContain("the lock no longer has the formula");
		expect(at.spec().entities.Item).toEqual({
			fields: { title: "text" },
			change: ["title"],
			schemaVersion: 1,
		});
		expect((await at.run(v2, "check", at.file)).code).toBe(0);
	});

	test("refuses what would leave the spec invalid, and names it (#689)", () => {
		const spec = specWith(["rated"]);
		spec.repositories.Items.indexes = { mine: { where: ["level"] } };
		expect(validateSpec(spec, {}, catalogs)).toEqual([]);
		const result = removeFormula(
			spec,
			{},
			{ formula: "rated", entity: "Item", dropKeys: true },
			catalogs,
		);
		expect(result).toBeString();
		expect(result).toContain("so it stays: repositories.Items.indexes");
		expect(
			removeFormula(spec, {}, { formula: "nope", entity: "Item" }, catalogs),
		).toContain('has no formula "nope": it has rated');
	});
});
