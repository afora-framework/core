import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Value } from "typebox/value";
import {
	compactSpec,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { BIOME, makeProject, removeProject, run } from "./project";

// #373: `flags`, `access.flag` and `useCases.*.flags` in afora.json.

const spec: Spec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	properties: { Plan: { enum: ["free", "pro"] } },
	flags: {
		newCheckout: { field: "boolean", default: false, visible: true },
		plan: { field: "Plan", default: "free" },
		limits: { field: { fields: { max: "integer" } }, default: { max: 1 } },
	},
	useCases: {
		Checkout: {
			input: { fields: {} },
			response: { fields: { next: "boolean", plan: "string" } },
			access: { public: true, flag: "newCheckout" },
			flags: ["newCheckout", "plan"],
			route: { method: "post", path: "/checkout" },
			implementation: {
				steps: [
					{ return: { next: "$flags.newCheckout", plan: "$flags.plan" } },
				],
			},
		},
	},
	commands: { Shop: { useCases: { checkout: "Checkout" } } },
	outputs: { Api: { commands: ["Shop"], pipe: [] } },
};

const codes = (given: unknown) =>
	validateSpec(given as Spec).map(
		(issue) => `${issue.code}@${issue.path.join(".")}`,
	);

const withUseCase = (useCase: object) => ({
	...spec,
	useCases: { Checkout: { ...spec.useCases?.Checkout, ...useCase } },
});

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

describe("afora.json flags", () => {
	test("is valid, and in the schema of the spec (#373)", () => {
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test("tells an unknown flag and one access cannot take (#373)", () => {
		expect(
			codes(withUseCase({ access: { public: true, flag: "newChekout" } })),
		).toContain("unknown_flag@useCases.Checkout.access.flag");
		expect(
			codes(withUseCase({ access: { public: true, flag: "plan" } })),
		).toContain("invalid_access@useCases.Checkout.access.flag");
		expect(codes(withUseCase({ flags: ["newCheckout", "nope"] }))).toContain(
			"unknown_flag@useCases.Checkout.flags.1",
		);
		expect(codes(withUseCase({ flags: ["newCheckout"] }))).toContain(
			"unknown_key@useCases.Checkout.implementation.steps.0.return.plan",
		);
		expect(
			codes({
				...spec,
				flags: { ...spec.flags, plan: { field: "Plann", default: "free" } },
			}).join(),
		).toContain("@flags.plan.field");
		expect(
			codes({
				...spec,
				flags: {
					...spec.flags,
					newCheckout: { field: "boolean", default: "no" },
				},
			}),
		).toContain("invalid_flag@flags.newCheckout.default");
		expect(
			codes({ ...spec, flags: { ...spec.flags, other: { field: "boolean" } } }),
		).toContain("invalid_flag@flags.other");
	});

	test("a spec without flags generates the same code (#373)", () => {
		const {
			flags: _,
			useCases: __,
			commands: ___,
			outputs: ____,
			...plain
		} = spec;
		expect(generate({ ...plain, flags: {} } as Spec)).toEqual(
			generate(plain as Spec),
		);
	});

	test("generates, type checks, serves and is extracted back (#373)", async () => {
		const files = generate(spec);
		expect(files.map(({ path }) => path)).toContain("src/domain/flags.ts");
		const dir = await makeProject(files, {});
		projects.push(dir);
		const checked = await run(dir, "bun", "check");
		expect(checked.code).toBe(0);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const description = App.describe();
		expect(Object.keys(description.flags)).toEqual([
			"limits",
			"newCheckout",
			"plan",
		]);
		expect(description.useCases.Checkout.flags).toEqual([
			"newCheckout",
			"plan",
		]);
		expect(await App.commands.Shop.run("checkout", {})).toEqual({
			next: false,
			plan: "free",
		});
		const canonical = (given: Spec) => compactSpec(normalizeSpec(given));
		expect(canonical(extractSpec(App))).toEqual(canonical(spec));
		await Bun.write(
			join(dir, "biome.json"),
			JSON.stringify({
				formatter: { indentStyle: "tab" },
				javascript: { formatter: { quoteStyle: "double" } },
				assist: { actions: { source: { organizeImports: "on" } } },
			}),
		);
		const linted = await run(
			dir,
			BIOME,
			"check",
			`--config-path=${dir}`,
			join(dir, "src/domain"),
		);
		expect(linted.code).toBe(0);
	});

	test("a flag of an extended spec is named and imported from it (#373)", () => {
		const site: Spec = {
			version: 1,
			name: "site",
			extends: ["../shop"],
			output: { dir: "src/site" },
			useCases: {
				Again: {
					input: { fields: {} },
					response: { fields: { next: "boolean" } },
					access: { public: true, flag: "newCheckout" },
					flags: ["newCheckout"],
					implementation: {
						steps: [{ return: { next: "$flags.newCheckout" } }],
					},
				},
			},
		};
		const extended = { "../shop": { spec } };
		expect(validateSpec(site, extended)).toEqual([]);
		const written = generate(site, extended)
			.map(({ contents }) => contents)
			.join("\n");
		expect(written).toMatch(
			/import \{ NewCheckoutFlag \} from "[./]*shop\/src\/domain"/,
		);
		// A spec that extends this one imports it from here.
		expect(written).toMatch(/export \{[^}]*NewCheckoutFlag/);
		expect(written).not.toContain("flagOf");
	});

	test("checks the default of every flag against its field (#373)", () => {
		const at = (field: unknown, value: unknown) =>
			codes({
				...spec,
				flags: { ...spec.flags, other: { field, default: value } },
			});
		for (const [field, value] of [
			["number", "lots"],
			["string", 3],
			["number", null],
			["Plan", "gold"],
			[{ fields: { max: "integer" } }, { max: "many" }],
			[{ fields: { max: "integer" } }, {}],
		] as const) {
			expect(at(field, value).join()).toContain("invalid_flag@flags.other");
		}
		for (const [field, value] of [
			["number", 1.5],
			["string", "$x"],
			["Plan", "pro"],
			[{ fields: { max: "integer" } }, { max: 2 }],
		] as const) {
			expect(at(field, value)).toEqual([]);
		}
	});

	test("takes an optional flag with no default, and extracts it back (#373)", async () => {
		const optional: Spec = {
			...spec,
			flags: {
				...spec.flags,
				note: { field: "boolean?", visible: true } as never,
			},
		};
		expect(validateSpec(optional)).toEqual([]);
		expect(Value.Check(specSchema, optional)).toBe(true);
		const dir = await makeProject(generate(optional), {});
		projects.push(dir);
		const checked = await run(dir, "bun", "check");
		expect(checked.code).toBe(0);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const canonical = (given: Spec) => compactSpec(normalizeSpec(given));
		expect(canonical(extractSpec(App))).toEqual(canonical(optional));
	});
});
