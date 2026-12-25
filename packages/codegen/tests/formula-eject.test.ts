import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StdFormulas } from "@afora/core/experimental";
import { type Spec, validateSpec } from "../src";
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

afterAll(cleanProjects);

const signed = { context: { userId: "subject" } };
const NAMES = Object.keys(StdFormulas.formulas);
const GIVES: Readonly<Record<string, readonly string[]>> = {
	publishable: ["publish", "unpublish"],
	archivable: ["archive", "unarchive"],
	taggable: ["tag", "untag"],
	ownable: [],
	authenticatable: ["register", "login", "refresh", "logout"],
	softDeletable: ["restore"],
};

const specWith = (formulas: readonly string[]): Any => ({
	version: 1,
	name: "desk",
	provider: "inMemory",
	entities: {
		Item: {
			fields: { title: "text" },
			change: ["title"],
			formulas: formulas.map((name) =>
				name === "authenticatable"
					? {
							use: name,
							token: {
								secret: { env: "JWT_SECRET" },
								refresh: { expiresIn: 3600 },
							},
						}
					: name,
			),
		},
	},
	repositories: { Items: { entity: "Item", deletion: "soft" } },
	commands: {
		Desk: {
			resources: {
				Items: {
					path: "/items",
					actions: ["get", "list", "update", "delete"],
					access: {
						get: { public: true },
						list: { public: true },
						...Object.fromEntries(
							formulas
								.flatMap((name) => GIVES[name] ?? [])
								.map((name) => [name, signed]),
						),
					},
				},
			},
		},
	},
});

const eject = (spec: Any, formula: string, only?: string): Any => {
	const result = ejectFormula(
		spec as Spec,
		{},
		{ formula, entity: "Item", ...(only === undefined ? {} : { only }) },
	);
	if (typeof result === "string") throw new Error(result);
	expect(validateSpec(result.spec)).toEqual([]);
	return result.spec;
};

/** `describe()` with nothing of who gave what. */
function described(description: Any): Any {
	const strip = (value: Any): Any =>
		Array.isArray(value)
			? value.map(strip)
			: typeof value === "object" && value !== null
				? Object.fromEntries(
						Object.entries(value)
							.filter(([key]) => key !== "origin")
							.map(([key, inner]) => [key, strip(inner)]),
					)
				: value;
	const told = strip(description);
	for (const entity of Object.values<Any>(told.entities)) {
		delete entity.formulas;
		// One written out comes before those that formulas still give.
		entity.plugins.sort((a: Any, b: Any) => a.name.localeCompare(b.name));
	}
	for (const command of Object.values<Any>(told.commands)) {
		delete command.resources;
	}
	return told;
}
const describeOf = async (spec: Any) => {
	const project = await buildProject([{ root: ".", spec }]);
	return described(project.domains["."].App.describe());
};

describe("a formula written out", () => {
	test.each(NAMES)(
		"%s gives the same describe() but for the origins (#688)",
		async (formula) => {
			const spec = specWith([formula]);
			const after = eject(spec, formula);
			expect(after.entities.Item.formulas).toBeUndefined();
			expect(await describeOf(after)).toEqual(await describeOf(spec));
		},
		60_000,
	);

	test.each(NAMES)(
		"%s leaves every other formula as it was (#688)",
		async (formula) => {
			const spec = specWith(NAMES);
			const after = eject(spec, formula);
			expect(after.entities.Item.formulas).toHaveLength(NAMES.length - 1);
			expect(await describeOf(after)).toEqual(await describeOf(spec));
		},
		60_000,
	);

	test("every one in turn leaves a spec with no formula, typed and clean (#688)", async () => {
		const spec = specWith(NAMES);
		const after = NAMES.reduce((each, name) => eject(each, name), spec);
		expect(after.entities.Item.formulas).toBeUndefined();
		const project = await buildProject([{ root: ".", spec: after }]);
		await lintAndTypecheck(project);
		expect(described(project.domains["."].App.describe())).toEqual(
			await describeOf(spec),
		);
	}, 60_000);

	test("one part alone: the rest stays, and no use case is there twice (#688)", async () => {
		const spec = specWith(["publishable", "ownable"]);
		const after = eject(spec, "publishable", "publish");
		expect(after.entities.Item.formulas).toEqual([
			{ use: "publishable", without: ["publish"] },
			"ownable",
		]);
		expect(Object.keys(after.useCases)).toEqual(["PublishItem"]);
		expect(after.useCases.PublishItem.options).toEqual({
			owner: { context: "userId" },
		});
		expect(after.commands.Desk.useCases).toEqual({ publish: "PublishItem" });
		expect(after.commands.Desk.resources.Items.access.publish).toBeUndefined();
		const told = await describeOf(after);
		expect(told).toEqual(await describeOf(spec));
		expect(
			Object.values<Any>(told.useCases).filter(({ route }) =>
				route.path.endsWith("/publish"),
			),
		).toHaveLength(1);
		// The same part twice is refused, not written twice.
		expect(
			ejectFormula(
				after,
				{},
				{
					formula: "publishable",
					entity: "Item",
					only: "publish",
				},
			),
		).toContain('"publish" is not a part');
	}, 60_000);

	test.each(NAMES)(
		"%s gives the same with several commands over one repository (#688)",
		async (formula) => {
			const spec = specWith(NAMES);
			spec.commands.Office = structuredClone(spec.commands.Desk);
			// One resource of a repository in two commands is the same use cases.
			spec.commands.Office.resources.Items.actions = ["get", "update"];
			expect(validateSpec(spec)).toEqual([]);
			const after = eject(spec, formula);
			expect(await describeOf(after)).toEqual(await describeOf(spec));
		},
		60_000,
	);

	test("says why it cannot (#688)", () => {
		const spec = specWith(["publishable"]);
		const why = (formula: string, entity: string) =>
			ejectFormula(spec, {}, { formula, entity });
		expect(why("ownable", "Item")).toContain('no formula "ownable"');
		expect(why("publishable", "Nope")).toContain('no entity "Nope"');
	});
});

describe("afora eject", () => {
	const folders: string[] = [];
	afterEach(() => {
		for (const folder of folders.splice(0)) rmSync(folder, { recursive: true });
	});
	const written = (spec: unknown) => {
		const dir = mkdtempSync(join(tmpdir(), "afora-eject-"));
		folders.push(dir);
		const file = join(dir, "afora.json");
		writeFileSync(file, `${JSON.stringify(spec, null, "\t")}\n`);
		return { dir, file, text: () => readFileSync(file, "utf8") };
	};
	const run = async (args: string[], options: MainOptions = {}) => {
		const events: CodegenEvent[] = [];
		const code = await main([...args, "--no-discover"], {
			reporter: (event) => void events.push(event),
			...options,
		});
		const text = events
			.flatMap(linesOf)
			.map((line) => line.text)
			.join("\n");
		return { code, text };
	};
	const args = (file: string, ...more: string[]) => [
		"eject",
		"publishable",
		"--from",
		"Item",
		file,
		...more,
	];

	test("writes the spec and the code, and says first that it goes one way (#688)", async () => {
		const spec = written(specWith(["publishable"]));
		const asked: string[] = [];
		const { code, text } = await run(args(spec.file), {
			confirm: async (question) => {
				asked.push(question);
				return true;
			},
		});
		expect(code).toBe(0);
		expect(asked).toHaveLength(1);
		expect(text.indexOf("one way")).toBeLessThan(text.indexOf("wrote"));
		expect(JSON.parse(spec.text())).toEqual(
			eject(specWith(["publishable"]), "publishable"),
		);
		expect(
			readFileSync(join(spec.dir, "src/domain/entities.ts"), "utf8"),
		).toContain("ctx.publishable");
	});

	test("nothing is written with --dry, nor unless confirmed (#688)", async () => {
		const spec = written(specWith(["publishable"]));
		const before = spec.text();
		expect((await run(args(spec.file, "--dry"))).code).toBe(0);
		expect((await run(args(spec.file))).code).toBe(1);
		expect(
			(await run(args(spec.file), { confirm: async () => false })).code,
		).toBe(1);
		expect(spec.text()).toBe(before);
		expect(existsSync(join(spec.dir, "src"))).toBe(false);
	});

	test("a file written by hand in the way stops it before the spec changes (#688)", async () => {
		const spec = written(specWith(["publishable"]));
		mkdirSync(join(spec.dir, "src/domain"), { recursive: true });
		const mine = join(spec.dir, "src/domain/use-cases.ts");
		writeFileSync(mine, "export const mine = 1;\n");
		const before = spec.text();
		const { code, text } = await run(args(spec.file, "--yes"));
		expect(code).toBe(1);
		expect(text).toContain("refused src/domain/use-cases.ts");
		expect(spec.text()).toBe(before);
		expect(readFileSync(mine, "utf8")).toBe("export const mine = 1;\n");
	});

	test("an application in TypeScript gets the declarations, and no file changes (#688)", async () => {
		const project = await buildProject([
			{ root: ".", spec: specWith(["publishable"]) },
		]);
		const { code, text } = await run(
			args(`${project.dir}/src/domain/application.ts#App`, "--yes"),
		);
		expect(code).toBe(0);
		expect(text).toContain("plugins: (ctx) => [ctx.publishable],");
		expect(text).toContain("PublishItem");
		expect(text).toContain("Nothing was written");
	}, 60_000);

	/** A spec over `desk`, in a workspace, that serves its items with `more` in the command. */
	const extender = (dir: string, more: Any) => {
		writeFileSync(join(dir, "package.json"), '{ "workspaces": ["*"] }');
		mkdirSync(join(dir, "top/mid"), { recursive: true });
		writeFileSync(
			join(dir, "top/mid/afora.json"),
			JSON.stringify({
				version: 1,
				name: "mid",
				extends: ["../../afora.json"],
			}),
		);
		writeFileSync(
			join(dir, "top/afora.json"),
			JSON.stringify({
				version: 1,
				name: "top",
				extends: ["./mid/afora.json"],
				...more,
			}),
		);
	};
	const owned = () => {
		const spec = specWith(["ownable"]);
		spec.commands.Desk.resources.Items.actions = ["get", "list"];
		spec.repositories.Items.actions = ["findById", "findPage", "update"];
		return spec;
	};
	const ejectOwner = (file: string, ...more: string[]) => [
		...["eject", "ownable", "--from", "Item", file],
		...more,
	];
	const LOST = /extends this one.*"Item".*"ownable".*update \(owner/;

	test("a spec that extends it and would lose the owner stops it (#688)", async () => {
		const spec = written(owned());
		const before = spec.text();
		const resource = (more: Any) => ({
			commands: {
				Counter: {
					resources: {
						Items: {
							path: "/counter",
							actions: ["update"],
							access: { update: signed },
						},
					},
					...more,
				},
			},
		});
		extender(spec.dir, resource({}));
		for (const flag of ["--dry", "--yes"]) {
			const { code, text } = await run(ejectOwner(spec.file, flag));
			expect(code).toBe(1);
			expect(text).toMatch(LOST);
			expect(text).toContain("top/afora.json would not stay the same");
			expect(text).toMatch(/weaker Counter\.update: .*owner/);
			expect(text).toContain("top/mid/afora.json stays the same");
			expect(spec.text()).toBe(before);
		}
		// Written by hand there with the same owner, nothing is lost.
		extender(spec.dir, {
			useCases: {
				Change: {
					generic: "update",
					repository: "Items",
					route: { method: "patch", path: "/counter/{id}" },
					options: { owner: { context: "userId" } },
					access: signed,
				},
			},
			commands: { Counter: { useCases: { update: "Change" } } },
		});
		const { code, text } = await run(ejectOwner(spec.file, "--yes"));
		expect(text).toContain("top/afora.json stays the same");
		expect(code).toBe(0);
	});

	test("what a spec that extends it no longer gets is said before it asks (#688)", async () => {
		const spec = written(owned());
		const asked = mock(async () => false);
		const { text } = await run(ejectOwner(spec.file), { confirm: asked });
		expect(asked).toHaveBeenCalledTimes(1);
		expect(text).toMatch(LOST);
		expect(text).toContain("No spec under");
		expect(text.search(LOST)).toBeLessThan(text.indexOf("Nothing was written"));
		expect(
			(await run(args(written(specWith(["publishable"])).file, "--dry"))).text,
		).toContain('from "publishable": publish; unpublish');
	});

	test("used wrongly is 2 (#688)", async () => {
		expect((await run(["eject", "publishable"])).code).toBe(2);
	});
});
