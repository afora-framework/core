import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StdFormulas } from "@afora/core/experimental";
import {
	apiDiffFails,
	checkSpec,
	diffApi,
	explainEntity,
	generate,
	previewFormulas,
	previewText,
	type Spec,
	validateSpec,
} from "../src";
import {
	type CodegenEvent,
	linesOf,
	type MainOptions,
	main,
} from "../src/main";
import {
	type Any,
	buildProject,
	cleanProjects,
	lintAndTypecheck,
} from "./roundtrip/harness";

afterAll(cleanProjects);

const none = { before: {}, after: {} };
const signed = { context: { userId: "subject" } };

const ACCESS: Readonly<Record<string, readonly string[]>> = {
	publishable: ["publish", "unpublish"],
	archivable: ["archive", "unarchive"],
	taggable: ["tag", "untag"],
	ownable: [],
	authenticatable: ["register", "login", "refresh", "logout"],
	softDeletable: ["restore"],
	searchable: ["search"],
};
const NAMES = Object.keys(StdFormulas.formulas);

const entryOf = (name: string) =>
	name === "searchable"
		? { use: name, keys: ["title"] }
		: name === "authenticatable"
			? {
					use: name,
					token: {
						secret: { env: "JWT_SECRET" },
						refresh: { expiresIn: 3600 },
					},
				}
			: name;

/** An entity served by a resource, with `formulas`, and `access` for what they give. */
function specWith(formulas: readonly Any[], access: Any = {}): Any {
	return {
		version: 1,
		name: "desk",
		provider: "inMemory",
		entities: {
			Item: {
				fields: { title: "text" },
				change: ["title"],
				...(formulas.length > 0 ? { formulas } : {}),
			},
		},
		repositories: { Items: { entity: "Item", deletion: "soft" } },
		commands: {
			Desk: {
				resources: {
					Items: {
						path: "/items",
						actions: ["get", "update", "delete"],
						access: { get: { public: true }, ...access },
					},
				},
			},
		},
	};
}

/** `formula` and the access of what it gives. */
const applied = (formula: string): Any =>
	specWith(
		[entryOf(formula)],
		Object.fromEntries(
			(ACCESS[formula] ?? []).map((name) => [
				name,
				name === "login" ? { public: true } : signed,
			]),
		),
	);

const previewOf = (after: unknown, before: unknown = specWith([])) =>
	previewFormulas(before, after, none);

/** Everything `describe()` says a formula gave, as a preview lists it. */
function givenIn(description: Any): string[] {
	const found: string[] = [];
	const add = (kind: string, name: string, { option }: Any) =>
		found.push(`${kind} ${name}${option === undefined ? "" : ` (${option})`}`);
	for (const entity of Object.values<Any>(description.entities)) {
		for (const { keys, origin } of entity.plugins) {
			if (origin) for (const key of keys) add("key", key, origin);
		}
	}
	for (const [name, { indexes = {} }] of Object.entries<Any>(
		description.repositories,
	)) {
		for (const [index, { origin }] of Object.entries<Any>(indexes)) {
			if (origin) add("index", `${name}.${index}`, origin);
		}
	}
	for (const [command, { operations }] of Object.entries<Any>(
		description.commands,
	)) {
		for (const [operation, { ref }] of Object.entries<Any>(operations)) {
			const { origin } = description.useCases[ref];
			if (origin) add("useCase", `${command}.${operation}`, origin);
		}
	}
	return found.sort();
}

describe("what a formula gives, before it is applied", () => {
	test("every standard formula is known here (#687)", () => {
		expect(Object.keys(ACCESS).sort()).toEqual([...NAMES].sort());
	});

	test.each(NAMES)(
		"the list of %s is what describe() gives once it is applied (#687)",
		async (formula) => {
			const spec = applied(formula);
			expect(validateSpec(spec)).toEqual([]);
			const preview = previewOf(spec);
			expect(preview.valid).toBe(true);
			expect(preview.issues).toEqual([]);
			const [told] = preview.formulas;
			const project = await buildProject([{ root: ".", spec }]);
			const description = project.domains["."].App.describe();
			expect(
				told?.gives
					// An operation the formula changes is a use case of describe() too.
					.map(
						({ kind, name, option }) =>
							`${kind === "operation" ? "useCase" : kind} ${name}${option === undefined ? "" : ` (${option})`}`,
					)
					.sort(),
			).toEqual(givenIn(description));

			// A route or an access that the formula gives or changes is never missing.
			const useCaseOf = (at: string) => {
				const [command, operation] = at.split(".") as [string, string];
				const { ref } = description.commands[command].operations[operation];
				return description.useCases[ref];
			};
			const called = (told?.gives ?? []).filter(({ kind }) =>
				["useCase", "operation"].includes(kind),
			);
			for (const { name, route, access } of called) {
				const { route: served, access: declared } = useCaseOf(name);
				expect(route).toBe(`${served.method.toUpperCase()} ${served.path}`);
				expect(access).toEqual(declared);
			}
			const owned = Object.keys(description.commands.Desk.operations)
				.map((operation) => `Desk.${operation}`)
				.filter((at) => useCaseOf(at).generic.options?.owner !== undefined);
			if (formula === "ownable") {
				expect(called.map(({ name }) => name).sort()).toEqual(owned.sort());
				expect(owned).not.toBeEmpty();
			}
		},
		60_000,
	);

	test("what anyone may call comes first (#687)", () => {
		const preview = previewOf(
			specWith(["publishable"], {
				publish: { public: true },
				unpublish: signed,
			}),
		);
		expect(preview.formulas[0]?.attention).toEqual([
			"OPEN: anyone may call POST /items/{id}/publish (Desk.publish).",
		]);
		expect(previewText(preview).split("\n")[0]).toBe(
			"! OPEN: anyone may call POST /items/{id}/publish (Desk.publish).",
		);
	});

	test("one access for all of the resource opens what the formula adds, and is told (#687)", () => {
		const spec = specWith(["publishable"]);
		spec.commands.Desk.resources.Items.access = { public: true };
		const { attention } = previewOf(spec).formulas[0] ?? { attention: [] };
		expect(attention).toHaveLength(2);
		expect(attention.every((line) => line.startsWith("OPEN"))).toBe(true);
	});

	test("every use case no one may call yet is told at once, with the rest of the list (#687)", () => {
		const preview = previewOf(specWith(["publishable"]));
		expect(preview.valid).toBe(false);
		expect(preview.issues).toEqual([]);
		const [told] = preview.formulas;
		expect(told?.attention.map((line) => line.split(":")[0])).toEqual([
			"NEEDS AN ACCESS",
			"NEEDS AN ACCESS",
		]);
		expect(told?.gives.map(({ name, access }) => [name, access])).toEqual([
			["publishedAt", undefined],
			["Desk.publish", null],
			["Desk.unpublish", null],
		]);
	});

	test("what no command serves is told (#687)", () => {
		const spec = specWith(["publishable"]);
		spec.commands = {};
		spec.repositories.Items.actions = ["findById"];
		const before = structuredClone(spec);
		delete before.entities.Item.formulas;
		const preview = previewOf(spec, before);
		expect(preview.valid).toBe(true);
		expect(preview.formulas[0]?.attention[0]).toStartWith(
			"NOT SERVED: no command of this spec",
		);
		// Another may extend it and serve the entity.
		expect(preview.formulas[0]?.attention[0]).toContain("extends this one");
	});

	test("rows stored before it: a required key, an optional one, and the column (#687)", () => {
		const rows = (formula: string) =>
			previewOf(applied(formula)).formulas[0]?.rows ?? [];
		expect(rows("ownable")[0]).toMatch(/^"ownerId": required\. .*whole list/);
		expect(rows("authenticatable")[0]).toStartWith(
			'"email", "password": required.',
		);
		expect(rows("publishable")[0]).toStartWith('"publishedAt": optional.');
		expect(rows("publishable").at(-1)).toContain(
			"app.migrate does not add the column of a plugin",
		);
		// No key, and an entity that is new.
		expect(rows("softDeletable")).toEqual([]);
		const fresh = specWith([]);
		fresh.entities = {};
		fresh.repositories = {};
		fresh.commands = {};
		expect(previewOf(applied("ownable"), fresh).formulas[0]?.rows).toEqual([]);
	});

	test("an upgrade step is what gives the required key (#687)", () => {
		const spec = applied("ownable");
		spec.entities.Item.schemaVersion = 2;
		spec.entities.Item.upgrade = { "2": { import: "./upgrade#owner" } };
		expect(previewOf(spec).formulas[0]?.rows[0]).toContain('"upgrade" step');
	});

	test("a formula already there is not told again, one whose options change is (#687)", () => {
		const both = specWith(["publishable", "archivable"], {
			...Object.fromEntries(
				["publish", "unpublish", "archive", "unarchive"].map((name) => [
					name,
					signed,
				]),
			),
		});
		const told = previewOf(both, applied("publishable")).formulas;
		expect(told.map(({ formula }) => formula)).toEqual(["archivable"]);
		expect(previewOf(both, both).formulas).toEqual([]);
	});

	test("a spec that cannot be valid says why, and does not throw (#687)", () => {
		const preview = previewOf(specWith([{ use: "publishable", wrong: 1 }]));
		expect(preview.valid).toBe(false);
		expect(preview.issues).not.toBeEmpty();
	});
});

describe("where each part of an entity comes from", () => {
	test("written here, a plugin, or a formula and its version (#687)", () => {
		const spec = applied("publishable");
		spec.entities.Item.plugins = ["archivable"];
		spec.entities.Item.formulas.push("ownable");
		const parts = explainEntity(checkSpec(spec as Spec), "Item") ?? [];
		const from = (name: string) =>
			parts.find((part) => part.name === name)?.from;
		expect(from("title")).toBe("written here");
		expect(from("archivedAt")).toBe("the plugin archivable");
		expect(from("publishedAt")).toBe("the formula publishable 1.0.0");
		expect(from("Desk.get")).toBe("a resource");
		expect(from("Desk.publish")).toStartWith("the formula publishable 1.0.0; ");
		expect(from("Desk.update")).toContain("from the formula ownable 1.0.0");
		expect(explainEntity(checkSpec(spec as Spec), "Nope")).toBeUndefined();
	});

	test("the generated code says it beside what each formula adds (#687)", async () => {
		const spec = applied("publishable");
		spec.entities.Item.formulas.push("ownable");
		const code = generate(spec)
			.map(({ contents }) => contents)
			.join("\n");
		expect(code).toContain("// publishable 1.0.0 gives publishedAt\n");
		expect(code).toContain("// publishable 1.0.0 gives publish, unpublish\n");
		expect(code).toContain("// ownable 1.0.0 gives ownerId\n");
		expect(code).toMatch(/\/\/ ownable 1\.0\.0 adds to .*update/);
		await lintAndTypecheck(await buildProject([{ root: ".", spec }]));
	}, 60_000);
});

describe("a formula in afora diff", () => {
	const diff = (before: unknown, after: unknown) =>
		diffApi({ value: before }, { value: after });

	test("is one line with what it gave, not every line it changed (#687)", async () => {
		const { changes } = diff(specWith([]), applied("publishable"));
		expect(changes.map(({ name, detail }) => `${name}: ${detail}`)).toEqual([
			"entities.Item.formulas.publishable: formula added: it gives publishedAt, Desk.publish, Desk.unpublish",
			'Desk.publish: added, access restricted {"context":{"userId":"subject"}}',
			'Desk.unpublish: added, access restricted {"context":{"userId":"subject"}}',
		]);
		const [one, other] = await Promise.all(
			[specWith([]), applied("publishable")].map(async (spec) => {
				const project = await buildProject([{ root: ".", spec }]);
				return project.domains["."].App.describe();
			}),
		);
		// Two descriptions say the same.
		expect(
			diff(one, other).changes.map(({ name, detail }) => `${name}: ${detail}`),
		).toEqual(changes.map(({ name, detail }) => `${name}: ${detail}`));
	}, 60_000);

	test("an added formula still fails the gate: it may give more than operations (#687)", () => {
		expect(
			apiDiffFails(diff(specWith([]), applied("publishable")), "weaker"),
		).toBe(true);
	});

	test("what else changed in the entity and the command is still told (#687)", () => {
		const after = applied("publishable");
		after.entities.Item.plugins = ["archivable"];
		after.commands.Desk.resources.Items.access.get = signed;
		const names = diff(specWith([]), after).changes.map(({ name }) => name);
		expect(names).toContain("entities.Item");
		expect(names).toContain("Desk.get");
	});
});

describe("afora add and afora explain", () => {
	const folders: string[] = [];
	afterEach(() => {
		for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
	});
	const written = (spec: unknown) => {
		const folder = mkdtempSync(join(tmpdir(), "afora-add-"));
		folders.push(folder);
		const file = join(folder, "afora.json");
		writeFileSync(file, `${JSON.stringify(spec, null, "\t")}\n`);
		return { file, text: () => readFileSync(file, "utf8") };
	};
	const run = async (args: string[], options: MainOptions = {}) => {
		const events: CodegenEvent[] = [];
		const code = await main([...args, "--no-discover"], {
			reporter: (event) => void events.push(event),
			...options,
		});
		return {
			code,
			text: events
				.flatMap(linesOf)
				.map(({ text }) => text)
				.join("\n"),
		};
	};
	const access = JSON.stringify({ publish: signed, unpublish: signed });
	const add = (file: string, ...more: string[]) => [
		"add",
		"publishable",
		"--to",
		"Item",
		file,
		...more,
	];

	test("--dry writes nothing (#687)", async () => {
		const spec = written(specWith([]));
		const before = spec.text();
		const { code, text } = await run(
			add(spec.file, "--access", access, "--dry"),
		);
		expect(code).toBe(0);
		expect(text).toContain("Desk.publish: POST /items/{id}/publish");
		expect(text).toContain('+\t\t\t"formulas"');
		expect(spec.text()).toBe(before);
	});

	test("nothing is written unless told to, or confirmed (#687)", async () => {
		const spec = written(specWith([]));
		const before = spec.text();
		const args = add(spec.file, "--access", access);
		expect((await run(args)).code).toBe(1);
		expect((await run(args, { confirm: async () => false })).code).toBe(1);
		expect(spec.text()).toBe(before);
		expect((await run(args, { confirm: async () => true })).code).toBe(0);
		expect(JSON.parse(spec.text())).toEqual(applied("publishable"));
	});

	test("a use case without an access stops it, --yes or not (#687)", async () => {
		const spec = written(specWith([]));
		const before = spec.text();
		const { code, text } = await run(add(spec.file, "--yes"));
		expect(code).toBe(1);
		expect(text).toStartWith("! NEEDS AN ACCESS");
		expect(text).toContain("--access");
		expect(spec.text()).toBe(before);
	});

	test("a file changed while the person reads is not written over (#687)", async () => {
		const spec = written(specWith([]));
		const { code } = await run(add(spec.file, "--access", access), {
			confirm: async () => {
				writeFileSync(spec.file, "{}");
				return true;
			},
		});
		expect(code).toBe(1);
		expect(spec.text()).toBe("{}");
	});

	test("--format json is one document, and asks nothing (#687)", async () => {
		const spec = written(specWith([]));
		const { text } = await run(
			add(spec.file, "--access", access, "--format", "json"),
			{ confirm: () => Promise.reject(new Error("asked")) },
		);
		const told = JSON.parse(text);
		expect(told).toMatchObject({ written: false, valid: true });
		expect(told.formulas[0].gives).toHaveLength(3);
	});

	test("refuses what is no standard formula, no entity, there already, or used wrongly (#687)", async () => {
		const spec = written(applied("publishable"));
		const before = spec.text();
		const said = async (...args: string[]) => {
			const { code, text } = await run(args);
			return [code, text] as const;
		};
		expect((await said("add", "nope", "--to", "Item", spec.file))[1]).toContain(
			"not a standard formula",
		);
		expect(
			(await said("add", "ownable", "--to", "Nope", spec.file))[1],
		).toContain('no entity "Nope"');
		expect((await said(...add(spec.file)))[1]).toContain("already");
		// It would be another formula than the one that was asked for.
		const replaced = await said(
			...["add", "ownable", "--to", "Item", spec.file, "--yes"],
			...["--options", '{ "use": "taggable" }'],
		);
		expect(replaced[0]).toBe(1);
		expect(replaced[1]).toContain('"use" is not an option');
		expect((await said("add", "ownable", spec.file))[0]).toBe(2);
		expect((await said(...add(spec.file, "--options", "[1]")))[0]).toBe(2);
		expect(spec.text()).toBe(before);
	});

	test("a flag alone is one access for all of a resource (#687)", async () => {
		const given = specWith([]);
		given.flags = { beta: { field: "boolean" } };
		given.commands.Desk.resources.Items.access = { flag: "beta" };
		const spec = written(given);
		const { code, text } = await run(
			add(spec.file, "--access", access, "--yes"),
		);
		expect(code).toBe(1);
		expect(text).toContain("one access for all of it");
		expect(JSON.parse(spec.text())).toEqual(given);
	});

	test("one access for all of a resource is never replaced (#687)", async () => {
		const given = specWith([]);
		given.commands.Desk.resources.Items.access = { public: true };
		const spec = written(given);
		const { code, text } = await run(
			add(spec.file, "--access", access, "--yes"),
		);
		expect(code).toBe(1);
		expect(text).toContain("one access for all of it");
		expect(JSON.parse(spec.text())).toEqual(given);
	});

	test("one access of secondFactor alone is for all of the resource (#668)", async () => {
		const given = specWith([]);
		given.commands.Desk.resources.Items.access = { secondFactor: true };
		const spec = written(given);
		const { code, text } = await run(
			add(spec.file, "--access", access, "--yes"),
		);
		expect(code).toBe(1);
		expect(text).toContain("one access for all of it");
		expect(JSON.parse(spec.text())).toEqual(given);
	});

	test("an application in TypeScript gets what to write, and no file changes (#687)", async () => {
		const project = await buildProject([{ root: ".", spec: specWith([]) }]);
		const { code, text } = await run([
			...add(`${project.dir}/src/domain/application.ts#App`),
			"--access",
			access,
			"--yes",
		]);
		expect([code, text]).toEqual([0, expect.any(String)]);
		expect(text).toContain("formulas: (ctx) => [ctx.publishable],");
		expect(text).toContain('publish: {"context":{"userId":"subject"}},');
		expect(text).toContain("Nothing was written");
	}, 60_000);

	test("explain lists each part and where it comes from (#687)", async () => {
		const spec = written(applied("publishable"));
		const { code, text } = await run(["explain", "Item", spec.file]);
		expect(code).toBe(0);
		expect(text).toContain("title: written here");
		expect(text).toContain("publishedAt: the formula publishable 1.0.0");
		expect((await run(["explain", "Nope", spec.file])).code).toBe(1);
		expect((await run(["explain"])).code).toBe(2);
	});
});

describe("a preview of a spec that is not valid", () => {
	const broken = () => {
		const spec = specWith([]);
		spec.entities.Item.fields.more = "nothing";
		return spec;
	};

	test("says that the API was not compared (#687)", () => {
		const good = previewOf(applied("ownable"));
		expect(good.notCompared).toBeUndefined();
		expect(previewText(good)).not.toContain("not compared");

		const before = previewOf(applied("ownable"), broken());
		expect(before.api).toEqual([]);
		expect(before.notCompared).toContain("not valid as it was before");
		expect(previewText(before)).toContain(String(before.notCompared));

		const after = applied("ownable");
		after.commands.Desk.useCases = { more: "Nothing" };
		expect(previewOf(after).notCompared).toContain("not valid with it");
	});
});
