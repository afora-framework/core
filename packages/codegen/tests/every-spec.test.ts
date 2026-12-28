import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { formulaPlanOf, StdFormulas } from "@afora/core/experimental";
import { ENTITY_IDENTITY_KEYS } from "../../../src/core/entity/abstract-entity";
import { classModelOf } from "../../../src/core/formula/model";
import {
	type CodegenOptions,
	generate,
	loadSpec,
	type ResolvedSpec,
	type Spec,
	validateSpec,
} from "../src";
import { recordPlugin } from "../src/catalog";
import { scopeOf } from "../src/scope";
import { DeclarationBuilder } from "../src/validators/build";
import { makeProject, removeProject } from "./project";

/**
 * Every afora.json under version control: the examples, the templates, the
 * conformance suite, the benchmark and the runs of the agent-built
 * evaluation. None has a formula: the example of a store, which has nothing
 * else, is in `roundtrip/store.test.ts`, and that of a chat in its own suite.
 */
const root = join(import.meta.dir, "../../..");
/** A run of an old beta the validator refuses now: `count` with a field for an option. */
const REFUSED =
	"examples/agent-built/runs/2026-12-15T18-49-58-claude-sonnet-5-5-b2-memory-10/afora.json";
const STORE = "examples/store/afora.json";
const CHAT = "examples/chat/afora.json";
const PATHS = Bun.spawnSync(["git", "ls-files", "*afora.json"], { cwd: root })
	.stdout.toString()
	.trim()
	.split("\n")
	.filter((path) => path !== REFUSED && path !== STORE && path !== CHAT);

const catalogs = Bun.spawnSync(["git", "ls-files", "packages/*/package.json"], {
	cwd: root,
})
	.stdout.toString()
	.trim()
	.split("\n")
	.map((path) => JSON.parse(readFileSync(join(root, path), "utf8")).afora);
const of = <Key extends keyof CodegenOptions>(key: Key) =>
	catalogs.flatMap((catalog) => catalog?.[key] ?? []);
const OPTIONS = {
	providers: of("providers"),
	stages: of("stages"),
	policies: of("policies"),
	services: of("services"),
} as CodegenOptions;

const hash = (value: unknown): string =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
/** The runs count as one: there are many, and what they show is the same. */
const groupOf = (path: string): string => path.replace(/\/runs\/.*/, "/runs/*");

function grouped(values: ReadonlyMap<string, string>): Record<string, string> {
	const groups = new Map<string, string[]>();
	for (const [path, value] of values) {
		groups.set(groupOf(path), [...(groups.get(groupOf(path)) ?? []), value]);
	}
	return Object.fromEntries(
		[...groups].map(([group, all]) => [
			group,
			all.length === 1 ? (all[0] as string) : `${all.length}: ${hash(all)}`,
		]),
	);
}

interface Loaded {
	readonly spec: Spec;
	readonly extended: Readonly<Record<string, ResolvedSpec>>;
}
const specs = new Map<string, Loaded>();
const directories: string[] = [];

beforeAll(async () => {
	for (const path of PATHS) {
		specs.set(path, await loadSpec(join(root, path), OPTIONS));
	}
});
afterAll(() => Promise.all(directories.map(removeProject)));

/** Generates every spec `change` gives one for into one project; its directory, and that of each. */
async function projectOf(
	change: (loaded: Loaded) => Spec | undefined,
	more: ReadonlyMap<string, Loaded> = new Map(),
): Promise<ReadonlyMap<string, { readonly spec: Spec; readonly dir: string }>> {
	const files: { path: string; contents: string }[] = [];
	const made = new Map<string, { spec: Spec; dir: string }>();
	for (const [path, loaded] of [...specs, ...more]) {
		const spec = change(loaded);
		if (spec === undefined) continue;
		const dir = `spec-${made.size}`;
		for (const file of generate(spec, loaded.extended, OPTIONS)) {
			files.push({ ...file, path: posix.join(dir, file.path) });
		}
		made.set(path, { spec, dir });
	}
	const project = await makeProject(files as never);
	directories.push(project);
	return new Map(
		[...made].map(([path, { spec, dir }]) => [
			path,
			{
				spec,
				dir: join(project, dir, spec.output?.dir ?? "src/domain"),
			},
		]),
	);
}

/** Whether all of the spec is generated: nothing in it is written by hand. */
const isWhole = ({ spec, extended }: Loaded): boolean =>
	!JSON.stringify(spec).includes('"import":') &&
	Object.keys(extended).length === 0;

describe("every afora.json of the repository", () => {
	test("generates the code it did before formulas (#652)", () => {
		expect(PATHS.length).toBeGreaterThan(100);
		const code = new Map<string, string>();
		for (const [path, { spec, extended }] of specs) {
			expect([path, validateSpec(spec, extended, OPTIONS)]).toEqual([path, []]);
			code.set(path, hash(generate(spec, extended, OPTIONS)));
		}
		// Taken from the generator before #652. Update with `-u` only for a
		// change of the generated code meant in the CHANGELOG.
		expect(grouped(code)).toMatchSnapshot();
	});

	test("is described as it was before formulas (#652)", async () => {
		// Without its outputs, whose sinks are other packages.
		const projects = await projectOf((loaded) => {
			const { outputs: _, ...spec } = loaded.spec;
			return isWhole(loaded) ? spec : undefined;
		});
		expect(projects.size).toBeGreaterThan(100);
		const described = new Map<string, string>();
		for (const [path, { dir }] of projects) {
			const { App } = await import(join(dir, "index.ts"));
			described.set(path, hash(App.describe()));
		}
		expect(grouped(described)).toMatchSnapshot();
	}, 120_000);
});

describe("the entities of every afora.json, with a formula", () => {
	/** `spec` with only what its entities are made of, `publishable` on each that can have it. */
	function withFormulas({ spec, extended }: Loaded): Spec | undefined {
		if (Object.keys(extended).length > 0) return undefined;
		const { version, properties, blueprints, records, entities } = spec;
		if (entities === undefined) return undefined;
		const plugin = recordPlugin("publishable");
		const taken = [...(plugin?.keys ?? []), ...(plugin?.members ?? [])];
		const own = (declared: Record<string, unknown>): object => {
			// What is written by hand: a model does not depend on it.
			const { implementation: _, events: __, ...rest } = declared;
			return rest;
		};
		return {
			version,
			...(properties === undefined ? {} : { properties }),
			...(blueprints === undefined ? {} : { blueprints }),
			...(records === undefined
				? {}
				: {
						records: Object.fromEntries(
							Object.entries(records).map(([name, record]) => [
								name,
								own(record as never),
							]),
						),
					}),
			entities: Object.fromEntries(
				Object.entries(entities).map(([name, entity]) => [
					name,
					{
						...own(entity as never),
						...(taken.some((key) => Object.hasOwn(entity.fields, key)) ||
						entity.plugins?.includes("publishable")
							? {}
							: { formulas: ["publishable"] }),
					},
				]),
			),
		} as unknown as Spec;
	}

	/** A field of each kind a formula tells apart, with every flag. */
	const KINDS: Loaded = {
		extended: {},
		spec: {
			version: 1,
			properties: {
				Price: { money: { currency: "BRL" } },
			},
			blueprints: { Size: { fields: { width: "number" } } },
			records: { Tag: { fields: { label: "text" } } },
			entities: {
				Author: { fields: { email: "email" }, unique: ["email"] },
				Post: {
					fields: {
						title: "text",
						born: "date",
						seen: "dateTime?",
						price: "Price",
						cheapest: "Price?",
						open: "boolean",
						weight: "number",
						pages: "integer",
						size: "Size",
						tag: "Tag",
						tags: "Tag[]",
						author: "Author",
						state: { enum: ["a", "b"] },
						secret: "text",
					},
					change: ["title"],
					sensitive: ["secret"],
					plugins: ["archivable"],
				},
			},
		} as unknown as Spec,
	};

	/** What a formula reads of an entity class, and what it gives it. */
	const readingOf = (name: string, Entity: never) => ({
		model: {
			...classModelOf(name, Entity, [
				...ENTITY_IDENTITY_KEYS,
				"version",
				"expiresAt",
			]),
		},
		plan: formulaPlanOf(Entity),
	});

	test("have one model and one plan, read from the class and from the spec (#652)", async () => {
		const projects = await projectOf(withFormulas, new Map([["kinds", KINDS]]));
		expect(projects.size).toBeGreaterThan(100);
		const kinds = new Set<string>();
		const opaque = new Set<string>();
		let read = 0;
		for (const [path, { spec, dir }] of projects) {
			const scope = scopeOf(spec as unknown as Record<string, unknown>, {}, []);
			const builder = new DeclarationBuilder(scope, (entity) => ({
				spec: entity,
				formulas:
					entity.formulas === undefined
						? []
						: [StdFormulas.context.publishable],
			}));
			const domain = await import(join(dir, "index.ts"));
			for (const name of Object.keys(spec.entities ?? {})) {
				const fromSpec = readingOf(name, builder.declaration(name) as never);
				const fromClass = readingOf(name, domain[name] as never);
				// The one thing a spec does not say is what an opaque property holds.
				const properties = (
					builder.declaration(name) as {
						readonly blueprint: {
							readonly properties: Readonly<Record<string, object>>;
						};
					}
				).blueprint.properties;
				for (const [key, held] of Object.entries(fromClass.model.keys)) {
					if (!builder.opaque.has(properties[key] as object)) continue;
					expect(fromSpec.model.keys[key]?.kind).toBe("other");
					opaque.add(`${name}.${key}`);
					Object.assign(fromClass.model, {
						keys: {
							...fromClass.model.keys,
							[key]: { ...held, kind: "other" },
						},
					});
				}
				expect([path, name, JSON.parse(JSON.stringify(fromSpec))]).toEqual([
					path,
					name,
					JSON.parse(JSON.stringify(fromClass)),
				]);
				read++;
				for (const { kind } of Object.values(fromClass.model.keys)) {
					kinds.add(kind);
				}
			}
		}
		expect(read).toBeGreaterThan(300);
		// The specs exercise the kinds, so that equal models say something.
		expect([...kinds].sort()).toEqual([
			"boolean",
			"date",
			"dateTime",
			"email",
			"entity",
			"integer",
			"list",
			"money",
			"number",
			"object",
			"other",
			"record",
			"text",
		]);
		expect([...opaque]).toEqual(["Ticket.eventId"]);
	}, 120_000);
});
