import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { extractSpec, generate, type Spec, validateSpec } from "../src";
import { BIOME, makeProject, removeProject, run } from "./project";
import { canonical } from "./roundtrip/harness";

const projects: string[] = [];
afterAll(() => Promise.all(projects.splice(0).map(removeProject)));

const IMPORT = "../handlers/list-keys#ListKeys";
const keys: Spec = {
	version: 1,
	name: "keys",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: { ApiKey: { fields: { label: "string" } } },
	repositories: { Keys: { entity: "ApiKey", actions: ["findMany"] } },
	exceptions: { Closed: { layer: "use-case", message: "Closed." } },
	useCases: {
		ListKeys: {
			input: { fields: { page: { type: "integer", with: { min: 1 } } } },
			response: { fields: { total: "integer" } },
			context: { fields: { workspaceId: "string" } },
			dependencies: { keys: "Keys" },
			errors: ["Closed"],
			route: { method: "get", path: "/keys" },
			access: {
				scopes: ["workspace:admin"],
				context: { workspaceId: "claims.workspaceId" },
			},
			implementation: { import: IMPORT },
		},
	},
};

/** A handler that repeats the declaration by hand, with its own `route` and `access`. */
const repeated = (route: string, access: string) => `import {
	blueprintOf,
	useCaseOf,
} from "@afora/core";
import { Closed } from "../domain/exceptions";
import { Keys } from "../domain/repositories";

export class ListKeys extends useCaseOf({
	name: "ListKeys",
	blueprint: blueprintOf((ctx) => ({ page: ctx.integer({ min: 1 }) })),
	response: blueprintOf((ctx) => ({ total: ctx.integer })),
	context: blueprintOf((ctx) => ({ workspaceId: ctx.string })),
	dependencies: { keys: Keys },
	errors: [Closed],
	route: ${route},
	access: ${access},
}) {
	override async execute() {
		return { total: this.input.page };
	}
}
`;
const extending = (
	member = "",
) => `import { ListKeysBase } from "../domain/list-keys.use-case";

export class ListKeys extends ListKeysBase {
${member}	override async execute() {
		return { total: this.input.page };
	}
}
`;
const ROUTE = '{ method: "get", path: "/keys" }';
const ACCESS =
	'{ scopes: ["workspace:admin"], context: { workspaceId: "claims.workspaceId" } }';

async function project(handler: string, extra: Record<string, string> = {}) {
	const dir = await makeProject(generate(keys), {
		"src/handlers/list-keys.ts": handler,
		...extra,
	});
	projects.push(dir);
	return dir;
}
const load = (dir: string) => import(join(dir, "src/domain/index.ts"));

describe("a use case written by hand is checked against its spec", () => {
	test("another path and no scope are refused when the application is declared (#603)", async () => {
		expect(validateSpec(keys)).toEqual([]);
		const dir = await project(
			repeated(
				'{ method: "get", path: "/other" }',
				'{ context: { workspaceId: "claims.workspaceId" } }',
			),
		);
		const error = await load(dir).catch((thrown: unknown) => thrown);
		expect(error).toMatchObject({
			name: "InvalidApplicationDeclaration",
			source: "ListKeys",
			message: expect.stringContaining(
				'use case "ListKeys" does not declare the same route and access',
			),
		});
	});

	test("a class that extends its base passes, unless it overrides a key (#603)", async () => {
		const { App } = await load(await project(extending()));
		expect(App.describe().useCases.ListKeys.route.path).toBe("/keys");
		const opened = await project(
			extending(
				"\tstatic override readonly access = { public: true } as const;\n",
			),
		);
		const error = await load(opened).catch((thrown: unknown) => thrown);
		expect((error as Error).message).toContain(
			"does not declare the same access as",
		);
	});

	test("a class that repeats its spec passes, type-checks, and is extracted as it was (#603)", async () => {
		const dir = await project(repeated(ROUTE, ACCESS));
		const { App } = await load(dir);
		expect(
			extractSpec(App, {
				imports: { "useCases.ListKeys": IMPORT },
			}),
		).toEqual(canonical(keys));
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		await Bun.write(
			join(dir, "biome.json"),
			JSON.stringify({
				formatter: { indentStyle: "tab" },
				linter: { rules: { preset: "recommended" } },
				assist: { actions: { source: { organizeImports: "on" } } },
			}),
		);
		const biome = await run(
			dir,
			BIOME,
			"check",
			`--config-path=${dir}`,
			join(dir, "src/domain"),
		);
		expect(biome.output).not.toContain("error");
		expect(biome.code).toBe(0);
	}, 60_000);

	test("a class made by a plugin of a package passes when it matches (#603)", async () => {
		const plugin = `import { blueprintOf, useCasePluginOf } from "@afora/core";

export const counted = useCasePluginOf("counted", {
	compile: (_target, options) => ({
		name: "ListKeys",
		blueprint: blueprintOf((ctx) => ({ page: ctx.integer({ min: 1 }) })),
		response: blueprintOf((ctx) => ({ total: ctx.integer })),
		context: blueprintOf((ctx) => ({ workspaceId: ctx.string })),
		steps: [{ return: { total: "$input.page" } }],
		...(options as object),
	}),
});
`;
		const made = (
			route: string,
		) => `import { Closed } from "../domain/exceptions";
import { Keys } from "../domain/repositories";
import { counted } from "../counted";

export const ListKeys = counted.make(Keys, {
	errors: [Closed],
	route: ${route},
	access: ${ACCESS},
} as never);
`;
		const extra = { "src/counted.ts": plugin };
		const { App } = await load(await project(made(ROUTE), extra));
		expect(App.describe().useCases.ListKeys.access.scopes).toEqual([
			"workspace:admin",
		]);
		const other = await project(
			made('{ method: "get", path: "/other" }'),
			extra,
		);
		const error = await load(other).catch((thrown: unknown) => thrown);
		expect((error as Error).message).toContain(
			"does not declare the same route as",
		);
	});

	test("only application.ts of a spec with such a use case asks for the check (#603)", () => {
		const checked = generate(keys).filter(({ contents }) =>
			contents.includes("checkedUseCase"),
		);
		expect(checked.map(({ path }) => path)).toEqual([
			"src/domain/application.ts",
		]);
		expect(checked[0]?.contents).toContain(
			"ListKeys: checkedUseCase(ListKeys, ListKeysBase)",
		);
		const useCase = keys.useCases?.ListKeys as object;
		const steps = {
			...keys,
			useCases: {
				ListKeys: {
					...useCase,
					implementation: { steps: [{ return: { total: "$input.page" } }] },
				},
			},
		} as unknown as Spec;
		for (const { contents } of generate(steps)) {
			expect(contents).not.toContain("checkedUseCase");
		}
	});
});
