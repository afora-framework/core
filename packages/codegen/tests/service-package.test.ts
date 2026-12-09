import { afterAll, describe, expect, test } from "bun:test";
import { generate, type Spec, validateSpec } from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** The spec of a library, extended as a package: its service is imported by a relative path. */
const lib: Spec = {
	version: 1,
	name: "lib",
	output: { dir: "src/domain" },
	services: { priceSources: { import: "../sources/index#priceSources" } },
};

const app = (extra: Record<string, unknown> = {}): Spec =>
	({
		version: 1,
		name: "shop",
		output: { dir: "src/domain" },
		extends: ["@acme/lib"],
		useCases: {
			Quote: {
				input: { fields: { sku: "string" } },
				response: { fields: { price: "number" } },
				dependencies: { sources: "priceSources" },
				implementation: { import: "../handlers/quote#Quote" },
			},
		},
		commands: { Shop: { useCases: { quote: "Quote" } } },
		...extra,
	}) as Spec;

const fileOf = (files: { path: string; contents: string }[], end: string) =>
	files.find((file) => file.path.endsWith(end))?.contents as string;

describe("a service of a spec extended as a package", () => {
	test("is typed by what the library application gives for it, not left unknown (#280)", () => {
		const files = generate(app(), { "@acme/lib": { spec: lib } });
		const useCase = fileOf(files, "quote.use-case.ts");
		expect(useCase).toContain(
			'sources:\n\t\t\tserviceOf<ServiceOf<typeof LibApp, "priceSources">>("priceSources")',
		);
		expect(useCase).not.toContain('serviceOf("priceSources")');
	});

	test("the use case file imports ServiceOf from core and the library application as a type (#280)", () => {
		const files = generate(app(), { "@acme/lib": { spec: lib } });
		const useCase = fileOf(files, "quote.use-case.ts");
		expect(useCase).toMatch(
			/import \{[^}]*\bServiceOf\b[^}]*\} from "@afora\/core";/,
		);
		expect(useCase).toMatch(
			/import type \{ App as LibApp \} from "@acme\/lib";/,
		);
	});

	test("the application still imports the library application for extends (#280)", () => {
		const files = generate(app(), { "@acme/lib": { spec: lib } });
		const application = fileOf(files, "application.ts");
		expect(application).toContain('import { App as LibApp } from "@acme/lib";');
		expect(application).toContain("extends: [LibApp]");
	});

	test("a service of the spec itself keeps its factory type, and a package spec may name another service (#280)", () => {
		const files = generate(
			app({
				services: { clock: { import: "../clock#clock" } },
				useCases: {
					Quote: {
						input: { fields: { sku: "string" } },
						response: { fields: { price: "number" } },
						dependencies: { sources: "priceSources", clock: "clock" },
						implementation: { import: "../handlers/quote#Quote" },
					},
				},
			}),
			{ "@acme/lib": { spec: lib } },
		);
		const useCase = fileOf(files, "quote.use-case.ts");
		expect(useCase).toContain(
			'clock: serviceOf<Awaited<ReturnType<typeof clock>>>("clock")',
		);
		expect(useCase).toContain(
			'sources:\n\t\t\tserviceOf<ServiceOf<typeof LibApp, "priceSources">>("priceSources")',
		);
	});

	test("the alias of the library application is the one the application file uses, even when it is renamed (#280)", () => {
		const files = generate(app({ extends: ["@acme/lib", "@acme/other"] }), {
			"@acme/lib": { spec: lib },
			"@acme/other": { spec: { ...lib, services: undefined } as Spec },
		});
		const useCase = fileOf(files, "quote.use-case.ts");
		const application = fileOf(files, "application.ts");
		const alias = /import \{ App as (\w+) \} from "@acme\/lib"/.exec(
			application,
		)?.[1];
		expect(alias).toBeDefined();
		expect(useCase).toContain(
			`serviceOf<ServiceOf<typeof ${alias}, "priceSources">>("priceSources")`,
		);
	});
});

describe("the types of @afora/core the generated code imports", () => {
	test("are reserved names, so a declaration cannot shadow the ServiceOf a use case imports (#280)", () => {
		for (const name of ["ServiceOf", "EventDefinition"]) {
			const issues = validateSpec(
				app({ blueprints: { [name]: { fields: { sku: "string" } } } }),
				{ "@acme/lib": { spec: lib } },
			);
			expect(
				issues.map(({ code, path }) => `${code}@${path.join(".")}`),
			).toContain(`reserved_name@blueprints.${name}`);
		}
	});
});

describe("a service of a spec extended as a package, type-checked", () => {
	const factory = `export const priceSources = () => ({
	priceOf: (sku: string): number => sku.length,
});
`;
	const quote = (
		body: string,
	) => `import { QuoteBase } from "../domain/quote.use-case";

export class Quote extends QuoteBase {
	override async execute() {
		${body}
	}
}
`;

	async function check(handler: string) {
		const libFiles = generate(lib).map((file) => ({
			...file,
			path: `node_modules/@acme/lib/${file.path}`,
		}));
		const files = generate(app(), { "@acme/lib": { spec: lib } });
		const dir = await makeProject(
			[...libFiles, ...files],
			{
				"node_modules/@acme/lib/package.json": JSON.stringify({
					name: "@acme/lib",
					types: "./src/domain/index.ts",
					main: "./src/domain/index.ts",
				}),
				"node_modules/@acme/lib/src/sources/index.ts": factory,
				"src/handlers/quote.ts": quote(handler),
			},
			["src"],
		);
		projects.push(dir);
		return run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
	}

	test("the dependency is typed as the factory returns, so a hand-written execute compiles (#280)", async () => {
		const tsc = await check(
			"return { price: this.dependencies.sources.priceOf(this.input.sku) };",
		);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 60_000);

	test("and a use that the factory does not allow does not (#280)", async () => {
		const tsc = await check(
			"return { price: this.dependencies.sources.priceOf(1) };",
		);
		expect(tsc.code).not.toBe(0);
		expect(tsc.output).toContain("quote.ts");
		expect(tsc.output).not.toContain("'unknown'");
		expect(tsc.output).toContain("number");
	}, 60_000);
});
