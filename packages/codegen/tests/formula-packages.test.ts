import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { formulaEntriesOf } from "@afora/core/experimental";
import { Reviews } from "../../../src/std/formulas/entries.fixtures";
import {
	type CodegenOptions,
	compactSpec,
	type DiagramOptions,
	diagramOf,
	discoverCatalog,
	extractSpec,
	generate,
	generateValidators,
	mergeCatalogs,
	normalizeSpec,
	type Spec,
	specWarnings,
	validateSpec,
} from "../src";
import { ejectFormula } from "../src/formula-eject";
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

const FIXTURE = resolve(
	import.meta.dir,
	"../../../src/std/formulas/entries.fixtures.ts",
);
/** As a package.json has it: read as JSON, with nothing of the code. */
const entries = JSON.parse(
	JSON.stringify(
		formulaEntriesOf(Reviews, { module: "../../reviews", export: "Reviews" }),
	),
);
const catalogs: CodegenOptions = { formulas: entries };
/** The package of those entries, in a project. */
const extra = {
	"reviews.ts": `export { Reviews } from ${JSON.stringify(FIXTURE)};\n`,
};
const folders: string[] = [];
afterAll(async () => {
	for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
	await cleanProjects();
});

const open = { public: true };
const reviewable = { use: "reviewable", by: "title" };
const specWith = (formulas: readonly unknown[], fields: object = {}): Any => ({
	version: 1,
	name: "desk",
	provider: "inMemory",
	entities: {
		Item: {
			fields: { title: "text", ...fields },
			change: ["title"],
			formulas,
		},
	},
	repositories: { Items: { entity: "Item" } },
	commands: {
		Desk: {
			resources: {
				Items: {
					path: "/items",
					actions: ["create", "get"],
					access: { create: open, get: open, review: open },
				},
			},
		},
	},
});
const canonical = (spec: Spec) =>
	compactSpec(normalizeSpec(spec, {}, catalogs));

describe("a formula of a package in afora.json", () => {
	test("is applied by name, typed, runs, and is extracted back (#654)", async () => {
		const spec = specWith([reviewable, "archivable"]);
		spec.commands.Desk.resources.Items.access.archive = open;
		spec.commands.Desk.resources.Items.access.unarchive = open;
		expect(validateSpec(spec, {}, catalogs)).toEqual([]);
		expect(
			specWarnings(spec, {}, catalogs).filter(({ code }) =>
				/formula/.test(code),
			),
		).toEqual([]);
		const project = await buildProject([{ root: ".", spec }], catalogs, extra);
		await lintAndTypecheck(project);
		const { App } = project.domains["."];
		const { item } = await App.commands.Desk.run("create", {
			title: "a",
			stars: 4,
		});
		const reviewed = await App.commands.Desk.run("review", {
			id: item.id,
		});
		expect(typeof reviewed.item.reviewedAt).toBe("string");

		const back = extractSpec(App, catalogs);
		expect(canonical(back)).toEqual(canonical(spec));
		expect(back.entities?.Item?.formulas).toEqual([reviewable, "archivable"]);
		expect(generate(back, {}, catalogs)).toEqual(generate(spec, {}, catalogs));
		expect(() => extractSpec(App)).toThrow('has the formula "reviewable"');
		expect(() =>
			extractSpec(App, {
				formulas: [{ ...entries[0], version: "2.0.0" }],
			}),
		).toThrow("nor what a package of the project tells");
	}, 60_000);

	test("ejected, it is the plugins of the package, and the same application (#654)", async () => {
		const spec = specWith([reviewable]);
		const ejected = ejectFormula(
			spec,
			{},
			{ formula: "reviewable", entity: "Item" },
			catalogs,
		) as Any;
		expect(typeof ejected).not.toBe("string");
		expect(ejected.spec.entities.Item.formulas).toBeUndefined();
		expect(ejected.spec.entities.Item.plugins).toEqual(["reviewable"]);
		expect(validateSpec(ejected.spec, {}, catalogs)).toEqual([]);
		const project = await buildProject(
			[{ root: ".", spec: ejected.spec }],
			catalogs,
			extra,
		);
		await lintAndTypecheck(project);
		const { App } = project.domains["."];
		const { item } = await App.commands.Desk.run("create", {
			title: "a",
			stars: 4,
		});
		const reviewed = await App.commands.Desk.run("review", {
			id: item.id,
		});
		expect(typeof reviewed.item.reviewedAt).toBe("string");
		expect(canonical(extractSpec(App, catalogs))).toEqual(
			canonical(ejected.spec),
		);
	}, 60_000);

	test("a resource with secondFactor alone takes a formula (#668)", async () => {
		// The package gives its operation the access the resource gives every one.
		const given = structuredClone(entries);
		given[0].gives.useCases.review.access = { secondFactor: true };
		const catalog: CodegenOptions = { formulas: given };
		const spec = specWith([reviewable]);
		spec.commands.Desk.resources.Items.access = { secondFactor: true };
		expect(validateSpec(spec, {}, catalog)).toEqual([]);
		const project = await buildProject([{ root: ".", spec }], catalog, extra);
		const { App } = project.domains["."];
		const { useCases } = App.describe();
		expect(
			Object.entries<Any>(useCases)
				.filter(([name]) => /review/i.test(name))
				.map(([, { access }]) => access),
		).toEqual([{ secondFactor: true }]);
	}, 60_000);

	test("a resource with a flag alone takes a formula", async () => {
		// The package gives its operation the access the resource gives every one.
		const access = { public: true, flag: "beta" };
		const given = structuredClone(entries);
		given[0].gives.useCases.review.access = { flag: "beta" };
		const catalog: CodegenOptions = { formulas: given };
		const spec = specWith([reviewable]);
		spec.flags = { beta: { field: "boolean", default: true } };
		spec.commands.Desk.resources.Items.access = { flag: access.flag };
		expect(validateSpec(spec, {}, catalog)).toEqual([]);
		const project = await buildProject([{ root: ".", spec }], catalog, extra);
		const { useCases } = project.domains["."].App.describe();
		expect(
			Object.entries<Any>(useCases)
				.filter(([name]) => /review/i.test(name))
				.map(([, described]) => described.access),
		).toEqual([{ flag: "beta" }]);
	}, 60_000);

	test("without its package it is unknown, and with it what it requires is checked (#654)", () => {
		const codes = (spec: Any, options?: CodegenOptions) =>
			validateSpec(spec, {}, options).map(({ code }) => code);
		expect(codes(specWith([reviewable]))).toContain("unknown_formula");
		expect(codes(specWith(["reviewable"]), catalogs)).toContain(
			"invalid_formula_option",
		);
		const lacking = specWith([{ use: "reviewable", by: "name" }]);
		lacking.entities.Item.fields = { name: "text" };
		lacking.entities.Item.change = [];
		const [missing] = validateSpec(lacking, {}, catalogs);
		expect(missing?.code).toBe("formula_requirement_missing");
		expect(missing?.message).toContain('"title"');
		expect(
			codes(specWith([reviewable], { stars: "integer" }), catalogs),
		).toContain("formula_conflict");
	});

	test("the diagram and the validators know its keys (#654)", () => {
		const spec = normalizeSpec(specWith([reviewable]), {}, catalogs);
		expect(diagramOf(spec, {} as DiagramOptions)).toBeString();
		const { files } = generateValidators(specWith([reviewable]), {}, catalogs);
		expect(files.map(({ contents }) => contents).join("\n")).toContain(
			"reviewedAt",
		);
	});

	test("entries that cannot be read are told, and break nothing else (#654)", () => {
		const told = (...formulas: unknown[]) =>
			validateSpec(specWith([]), {}, { formulas } as Any)
				.filter(({ code }) => code === "invalid_formula_catalog")
				.map(({ message }) => message)
				.join("\n");
		const [entry] = entries;
		expect(told(...entries)).toBe("");
		for (const [bad, message] of [
			[null, "an entry is"],
			[{ ...entry, module: undefined }, '"module"'],
			[{ ...entry, export: "a-b" }, '"export"'],
			[{ ...entry, version: 1 }, "cannot be read"],
			[{ ...entry, name: "publishable" }, "name of a standard formula"],
			[{ ...entry, useCasePlugins: undefined }, "useCasePlugins"],
			[{ ...entry, recordPlugins: ["unheardOf"] }, "nor told"],
			[
				{
					...entry,
					recordPlugins: [{ name: "reviewable", fields: { a: "nope" } }],
				},
				"is not a Std property",
			],
		] as const) {
			expect(told(bad)).toContain(message);
		}
		expect(
			told(entry, { ...entry, name: "other", module: "another" }),
		).toContain("has the name of one of ../../reviews");
		expect(told(entry, { ...entry, module: "another" })).toContain(
			"gives a formula of that name too",
		);
	});
});

test("a use case that copies a key is refused one with a secret at any depth (SEC-137)", () => {
	const copying = entries.map((entry: Any) => ({
		...entry,
		useCasePlugins: entry.useCasePlugins.map((plugin: Any) => ({
			...plugin,
			copies: { repository: ["label"] },
		})),
	}));
	const told = (label: string) =>
		validateSpec(
			{
				...specWith([reviewable], { label }),
				records: {
					Secret: { fields: { text: "string" }, sensitive: ["text"] },
				},
				blueprints: {
					Holder: { fields: { inner: "Secret[]" } },
					Plain: { fields: { text: "string" } },
				},
			},
			{},
			{ formulas: copying },
		).filter(({ message }) => message.includes("a copy in clear"));
	for (const label of ["Secret", "Secret[]", "Holder", "Holder[]"]) {
		expect(told(label)[0]?.message).toContain(
			'"label" has something sensitive in it in "Item"',
		);
	}
	expect(told("Plain")).toEqual([]);
});

describe("the formulas of installed packages", () => {
	const project = (afora: unknown) => {
		const dir = mkdtempSync(join(tmpdir(), "afora-formulas-"));
		folders.push(dir);
		const write = (path: string, value: unknown) =>
			Bun.write(join(dir, path), JSON.stringify(value, null, "\t"));
		return Promise.all([
			write("package.json", { name: "app", dependencies: { reviews: "*" } }),
			write("node_modules/reviews/package.json", { name: "reviews", afora }),
		]).then(() => dir);
	};
	const { module: _module, ...entry } = entries[0];

	test("are read from the package.json, by the name of the package (#654)", async () => {
		const found = await discoverCatalog(await project({ formulas: [entry] }));
		expect(found.issues).toEqual([]);
		expect(found.formulas).toEqual([
			{ ...entry, module: "reviews", package: "reviews" },
		]);
		const { options } = mergeCatalogs(found, {});
		const [entities] = generate(specWith([reviewable]), {}, options).filter(
			({ path }) => path.endsWith("entities.ts"),
		);
		expect(entities?.contents).toContain('import { Reviews } from "reviews";');
		expect(entities?.contents).toContain(
			'formulas: [Reviews.context.reviewable({ by: "title" })]',
		);
		const bad = await discoverCatalog(await project({ formulas: {} }));
		expect(bad.issues.map(({ code }) => code)).toEqual([
			"invalid_formula_catalog",
		]);
	});

	const run = async (args: string[], options: MainOptions = {}) => {
		const events: CodegenEvent[] = [];
		const module = join(
			mkdtempSync(join(tmpdir(), "afora-formulas-")),
			"catalog.ts",
		);
		folders.push(resolve(module, ".."));
		writeFileSync(
			module,
			`export const formulas = ${JSON.stringify(entries)};\n`,
		);
		const code = await main([...args, "--formulas", module, "--no-discover"], {
			reporter: (event) => void events.push(event),
			...options,
		});
		const text = events
			.flatMap(linesOf)
			.map((line) => line.text)
			.join("\n");
		return { code, text };
	};
	const written = (spec: unknown) => {
		const dir = mkdtempSync(join(tmpdir(), "afora-formulas-"));
		folders.push(dir);
		const file = join(dir, "afora.json");
		writeFileSync(file, `${JSON.stringify(spec, null, "\t")}\n`);
		return { file, text: () => readFileSync(file, "utf8") };
	};
	const withoutAny = (fields: object = {}) => {
		const spec = specWith([], fields);
		delete spec.entities.Item.formulas;
		delete spec.commands.Desk.resources.Items.access.review;
		return spec;
	};
	const add = (file: string, ...more: string[]) => [
		"add",
		"reviewable",
		"--to",
		"Item",
		file,
		"--access",
		JSON.stringify({ review: open }),
		...more,
	];

	test("afora add shows what one gives, and writes it (#654)", async () => {
		const spec = written(withoutAny());
		const { code, text } = await run(
			add(spec.file, "--options", '{"by":"title"}', "--yes"),
		);
		expect(text).toContain("Desk.review: POST /items/{id}/review");
		for (const given of ["reviewedAt", "stars", "byIt"]) {
			expect(text).toContain(given);
		}
		expect(code).toBe(0);
		expect(JSON.parse(spec.text()).entities.Item.formulas).toEqual([
			reviewable,
		]);
		const explained = await run(["explain", "Item", spec.file]);
		expect(explained.code).toBe(0);
		expect(explained.text).toContain("reviewable");
		const ejected = await run([
			"eject",
			"reviewable",
			"--from",
			"Item",
			spec.file,
			"--yes",
		]);
		expect(ejected.code).toBe(0);
		expect(JSON.parse(spec.text()).entities.Item.plugins).toEqual([
			"reviewable",
		]);
	});

	test("afora add refuses one whose requirements the entity lacks, and says which (#654)", async () => {
		const lacking = withoutAny({ name: "text" });
		delete lacking.entities.Item.fields.title;
		delete lacking.entities.Item.change;
		const spec = written(lacking);
		const before = spec.text();
		const { code, text } = await run(
			add(spec.file, "--options", '{"by":"name"}', "--yes"),
		);
		expect(code).toBe(1);
		expect(text).toMatch(/requires.*"title"/);
		expect(spec.text()).toBe(before);
		const unknown = await run(["add", "nope", "--to", "Item", spec.file]);
		expect(unknown.text).toContain("reviewable.");
	});

	test("afora add says what to write in an application in TypeScript, and extract reads it (#654)", async () => {
		const made = await buildProject([{ root: ".", spec: withoutAny() }]);
		const target = `${made.dir}/src/domain/application.ts#App`;
		const { text } = await run(add(target, "--options", '{"by":"title"}'));
		expect(text).toContain('import { Reviews } from "../../reviews";');
		expect(text).toContain(
			'formulas: [Reviews.context.reviewable({"by":"title"})],',
		);
		const applied = await buildProject(
			[{ root: ".", spec: specWith([reviewable]) }],
			catalogs,
			extra,
		);
		const extracted = await run([
			"extract",
			`${applied.dir}/src/domain/application.ts#App`,
		]);
		expect(extracted.code).toBe(0);
		expect(extracted.text).toContain('"reviewable"');
	}, 60_000);
});
