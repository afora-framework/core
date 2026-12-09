import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
	applicationOf,
	blueprintOf,
	jsonOf,
	propertyOf,
	recordOf,
	SchemaProperty,
} from "@afora/core";
import { Type } from "typebox";
import {
	BANNER,
	generateApplicationValidators,
	generateValidators,
	InvalidSpecError,
	type Spec,
} from "../../src";
import { DeclarationBuilder } from "../../src/validators/build";
import { RUNTIME_SOURCE } from "../../src/validators/runtime-source";
import { runtimeSourceModule } from "../../src/validators/runtime-source-module";
import { blogSpec, quickstartSpec } from "../fixtures";
import { run } from "../project";
import { validatorsSpec } from "./fixtures";

const CLI = resolve(import.meta.dir, "../../src/cli.ts");
const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-validators-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

const json = (value: unknown) => JSON.stringify(value, null, 2);

describe("generateValidators (#301)", () => {
	test("writes one module per declaration, a runtime and an index (#301)", () => {
		const { files, validators, issues } = generateValidators(quickstartSpec);
		expect(issues).toEqual([]);
		expect(validators).toEqual(["Address", "UserJson"]);
		expect(files.map((file) => file.path)).toEqual([
			"src/domain/validators/runtime.ts",
			"src/domain/validators/address.ts",
			"src/domain/validators/user-json.ts",
			"src/domain/validators/index.ts",
		]);
		for (const file of files)
			expect(file.contents.startsWith(BANNER)).toBe(true);
	});

	test("the generated code imports neither TypeBox nor @afora/core (#301)", () => {
		const { files } = generateValidators(validatorsSpec, {}, { dir: "out" });
		for (const file of files) {
			const imports = [...file.contents.matchAll(/from\s+"([^"]+)"/g)].map(
				([, from]) => from,
			);
			expect({
				file: file.path,
				imports: imports.filter((from) => !from?.startsWith("./")),
			}).toEqual({
				file: file.path,
				imports: [],
			});
			expect(file.contents).not.toMatch(/\bimport\(|require\(/);
		}
	});

	test("--out puts the files in another folder (#301)", () => {
		const { files } = generateValidators(
			blogSpec,
			{},
			{ dir: "web/src/validators" },
		);
		expect(
			files.every((file) => file.path.startsWith("web/src/validators/")),
		).toBe(true);
	});

	test("an opaque property and a field holding a record are issues, never dropped in silence (#301)", () => {
		const { validators, issues } = generateValidators(validatorsSpec);
		expect(validators).not.toContain("Secret");
		expect(validators).not.toContain("WithSecret");
		expect(validators).not.toContain("HoldsCard");
		expect(
			issues.map(({ path, code }) => ({ path: path.join("."), code })),
		).toEqual([
			{ path: "properties.Secret", code: "opaque_property" },
			{ path: "blueprints.WithSecret.fields.secret", code: "opaque_property" },
			{ path: "blueprints.HoldsCard.fields.card", code: "record_field" },
		]);
	});

	test("two declarations whose validators would share a name are an issue (#301)", () => {
		const spec: Spec = {
			version: 1,
			blueprints: { CardJson: { fields: { a: "text" } } },
			records: { Card: { fields: { b: "text" } } },
		};
		const { issues } = generateValidators(spec);
		expect(issues.map((issue) => issue.code)).toContain("name_conflict");
	});

	test("an invalid spec throws InvalidSpecError (#301)", () => {
		expect(() =>
			generateValidators({
				version: 1,
				blueprints: { X: { fields: { a: "nope" } } },
			}),
		).toThrow(InvalidSpecError);
	});

	test("the runtime the generator writes is src/validators/runtime.ts (#301)", async () => {
		const source = await readFile(
			resolve(import.meta.dir, "../../src/validators/runtime.ts"),
			"utf8",
		);
		const generated = await readFile(
			resolve(import.meta.dir, "../../src/validators/runtime-source.ts"),
			"utf8",
		);
		// Run `bun scripts/runtime-source.ts` after a change to runtime.ts.
		expect(generated).toBe(runtimeSourceModule(source));
		expect(RUNTIME_SOURCE).toBe(source);
	});

	test("each validator implements Standard Schema V1, vendor afora (#301)", async () => {
		const dir = await temp();
		const { files } = generateValidators(quickstartSpec, {}, { dir: "." });
		for (const file of files)
			await writeFile(join(dir, file.path), file.contents);
		const { Address } = await import(join(dir, "index.ts"));
		expect(Address["~standard"].version).toBe(1);
		expect(Address["~standard"].vendor).toBe("afora");
		const ok = Address["~standard"].validate({ street: "Main", zip: "00100" });
		const bad = Address["~standard"].validate({});
		expect(ok.issues).toBeUndefined();
		expect(bad.issues.length).toBeGreaterThan(0);
		expect(Address.safeParse({})).toEqual(bad);
	});
});

describe("generateApplicationValidators (#301)", () => {
	test("a JSON with a schema of its own and a schema property are issues (#301)", () => {
		const Shaped = jsonOf({ schema: Type.Object({ a: Type.Integer() }) });
		class Doc extends recordOf(blueprintOf(() => ({ data: Shaped }))) {}
		class Shape extends recordOf(
			blueprintOf(() => ({ shape: SchemaProperty })),
		) {}
		const App = applicationOf({ name: "docs", records: { Doc, Shape } });
		const { validators, issues } = generateApplicationValidators(App);
		expect(validators).toEqual([]);
		expect(
			issues.map(({ path, code }) => ({ path: path.join("."), code })),
		).toEqual([
			{ path: "properties.Json", code: "opaque_property" },
			{ path: "properties.Schema", code: "opaque_property" },
			{ path: "records.Doc.fields.data", code: "opaque_property" },
			{ path: "records.Shape.fields.shape", code: "opaque_property" },
		]);
	});

	test("reads the spec of an application; a propertyOf with steps of its own is an issue (#301)", () => {
		const Shout = propertyOf({
			name: "shout",
			schema: Type.String(),
			preHandle: (value: string) => value.toUpperCase(),
		});
		class Note extends recordOf(
			blueprintOf((ctx) => ({ title: ctx.text, tags: ctx.list.string })),
		) {}
		class Loud extends recordOf(blueprintOf(() => ({ shout: Shout }))) {}
		const App = applicationOf({ name: "notes", records: { Note, Loud } });
		const { validators, issues } = generateApplicationValidators(App);
		expect(validators).toEqual(["NoteJson"]);
		// The property, then the field that uses it.
		expect(issues.map((issue) => issue.code)).toEqual([
			"opaque_property",
			"opaque_property",
		]);
	});
});

describe("afora-codegen validators (#301)", () => {
	test("writes the validators of afora.json, then nothing when they are fresh (#301)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), json(blogSpec));
		const first = await run(dir, "bun", CLI, "validators");
		expect(first.code).toBe(0);
		expect(first.output).toContain("wrote src/domain/validators/runtime.ts");
		const again = await run(dir, "bun", CLI, "validators");
		expect(again.code).toBe(0);
		expect(again.output).toContain("Everything is up to date.");
	});

	test("--out picks the folder (#301)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), json(quickstartSpec));
		const result = await run(
			dir,
			"bun",
			CLI,
			"validators",
			"afora.json",
			"--out",
			"client/v",
		);
		expect(result.code).toBe(0);
		expect((await readdir(join(dir, "client/v"))).sort()).toEqual([
			"address.ts",
			"index.ts",
			"runtime.ts",
			"user-json.ts",
		]);
	});

	test("fails on a declaration it cannot write, unless --allow-skipped (#301)", async () => {
		const dir = await temp();
		const spec = {
			...validatorsSpec,
			properties: { ...validatorsSpec.properties },
		};
		await writeFile(join(dir, "afora.json"), json(spec));
		const strict = await run(dir, "bun", CLI, "validators");
		expect(strict.code).toBe(1);
		expect(strict.output).toContain(
			"skipped properties.Secret: [opaque_property]",
		);
		expect(strict.output).toContain("3 declarations have no validator.");
		const allowed = await run(dir, "bun", CLI, "validators", "--allow-skipped");
		expect(allowed.code).toBe(0);
	});

	test("an invalid spec is reported, nothing written (#301)", async () => {
		const dir = await temp();
		await writeFile(
			join(dir, "afora.json"),
			json({ version: 1, blueprints: { X: { fields: { a: "nope" } } } }),
		);
		const result = await run(dir, "bun", CLI, "validators");
		expect(result.code).toBe(1);
		expect(result.output).toContain("[unknown_type]");
	});

	test("reads an application written in TypeScript (#301)", async () => {
		const dir = await temp();
		const core = resolve(import.meta.dir, "../../../../src/index.ts");
		await writeFile(
			join(dir, "app.ts"),
			`import { applicationOf, blueprintOf, recordOf } from ${JSON.stringify(core)};
class Note extends recordOf(blueprintOf((ctx) => ({ title: ctx.text, tags: ctx.list.string }))) {}
export const App = applicationOf({ name: "notes", records: { Note } });
`,
		);
		const result = await run(
			dir,
			"bun",
			CLI,
			"validators",
			"app.ts#App",
			"--out",
			"v",
		);
		expect(result.code).toBe(0);
		const { NoteJson } = await import(join(dir, "v/index.ts"));
		expect(NoteJson.safeParse({ title: " Hi ", tags: [] })).toEqual({
			value: { title: "Hi", tags: [] },
		});
	});
});

describe("the validators of the size budget (#301)", () => {
	for (const folder of ["aot", "aot/realistic"]) {
		test(`bench/${folder}/generated is what bench/${folder}/afora.json gives (#301)`, async () => {
			// After a change to the generator or the runtime, run from packages/codegen:
			// bun src/cli.ts validators ../../bench/<folder>/afora.json --out generated
			const root = resolve(import.meta.dir, "../../../../bench", folder);
			const spec = JSON.parse(await readFile(join(root, "afora.json"), "utf8"));
			const { files, issues } = generateValidators(
				spec,
				{},
				{ dir: "generated" },
			);
			expect(issues).toEqual([]);
			expect((await readdir(join(root, "generated"))).sort()).toEqual(
				files.map((file) => file.path.slice("generated/".length)).sort(),
			);
			for (const file of files) {
				expect({
					path: file.path,
					contents: await readFile(join(root, file.path), "utf8"),
				}).toEqual({
					path: file.path,
					contents: file.contents,
				});
			}
		});
	}
});

const TSC = resolve(import.meta.dir, "../../../../node_modules/.bin/tsc");

/** The flags of a strict client, without the DOM library. */
const STRICT = {
	strict: true,
	noEmit: true,
	module: "esnext",
	moduleResolution: "bundler",
	target: "es2022",
	lib: ["es2023"],
	types: [],
	exactOptionalPropertyTypes: true,
	noUncheckedIndexedAccess: true,
	noImplicitOverride: true,
	noPropertyAccessFromIndexSignature: true,
	verbatimModuleSyntax: true,
	isolatedDeclarations: true,
	declaration: true,
	erasableSyntaxOnly: true,
	skipLibCheck: false,
};

/** Writes the files of `generateValidators` and more to a folder; what `tsc` says of them with `options`. */
async function tscOf(
	files: readonly { path: string; contents: string }[],
	options: Record<string, unknown> = STRICT,
) {
	const dir = await temp();
	for (const file of files) {
		await Bun.write(join(dir, file.path), file.contents);
	}
	await Bun.write(
		join(dir, "tsconfig.json"),
		JSON.stringify({ compilerOptions: options, include: ["**/*.ts"] }),
	);
	return run(dir, TSC, "-p", dir);
}

describe("review of #349 (#301)", () => {
	test("a declaration may take the name of anything the runtime exports (#301)", async () => {
		const spec: Spec = {
			version: 1,
			properties: { Validator: { base: "text" }, JsonValue: { base: "json" } },
			blueprints: {
				Issue: { fields: { a: "Validator" } },
				ParseResult: { fields: { b: "JsonValue", c: "file?" } },
				FileLike: { fields: { d: "text" } },
				Fields: { fields: { e: "text" } },
				Node: { fields: { f: "text" } },
				Schema: { fields: { g: "text" } },
			},
		};
		const { files, validators, issues } = generateValidators(
			spec,
			{},
			{ dir: "." },
		);
		expect(issues).toEqual([]);
		expect(validators.length).toBe(8);
		const client = {
			path: "client.ts",
			contents: `import { Issue, JsonValue, ParseResult, Validator } from "./index";
const issue: Issue = Issue.safeParse({ a: "x" }).value ?? { a: "" };
const json: JsonValue = JsonValue.safeParse(1).value ?? null;
const parsed: ParseResult | undefined = ParseResult.safeParse({ b: 1 }).value;
const text: Validator | undefined = Validator.safeParse(" a ").value;
export const all: readonly unknown[] = [issue, json, parsed, text];
`,
		};
		const tsc = await tscOf([...files, client]);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 60_000);

	test("an error of @afora/core while building a declaration is an issue, and the others are written (#301)", () => {
		const declaration = DeclarationBuilder.prototype.declaration;
		const spy = spyOn(
			DeclarationBuilder.prototype,
			"declaration",
		).mockImplementation(function (this: DeclarationBuilder, name: string) {
			if (name === "Address") throw new Error("boom");
			return declaration.call(this, name);
		});
		try {
			const { validators, issues } = generateValidators(quickstartSpec);
			// User holds an Address, so it fails with it; nothing throws.
			expect(validators).toEqual([]);
			expect(
				issues.map(({ path, code }) => ({ path: path.join("."), code })),
			).toContainEqual({
				path: "blueprints.Address",
				code: "build_failed",
			});
			expect(issues[0]?.message).toContain("boom");
		} finally {
			spy.mockRestore();
		}
	});

	test("an optional property alone or as an item is typed with undefined (#301)", () => {
		const spec: Spec = {
			version: 1,
			properties: { Nick: { base: "text", optional: true } },
			blueprints: { B: { fields: { nicks: { type: "Nick", list: true } } } },
		};
		const { files } = generateValidators(spec, {}, { dir: "." });
		const text = (path: string) =>
			files.find((file) => file.path === path)?.contents ?? "";
		expect(text("nick.ts")).toContain("export type Nick = string | undefined;");
		expect(text("b.ts")).toContain("nicks: (string | undefined)[]");
	});

	test("the validators type-check on a strict client without the DOM library (#301)", async () => {
		const { files } = generateValidators(validatorsSpec, {}, { dir: "." });
		for (const file of files) {
			if (file.path === "runtime.ts") continue;
			expect(file.contents).not.toMatch(/\bFile\b(?!Like)/);
		}
		const tsc = await tscOf(files);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 60_000);

	test("a validator holds safeParse and ~standard, and nothing that can change what it does (#301)", async () => {
		const dir = await temp();
		const { files } = generateValidators(quickstartSpec, {}, { dir: "." });
		for (const file of files)
			await writeFile(join(dir, file.path), file.contents);
		const { Address } = await import(join(dir, "index.ts"));
		expect(Reflect.ownKeys(Address)).toEqual(["safeParse", "~standard"]);
	});

	test("the inline blueprints of a use case have validators; its context has none (#301)", () => {
		const { validators, issues } = generateValidators(validatorsSpec);
		expect(validators).toContain("SignUpInput");
		expect(validators).toContain("SignUpResponse");
		expect(validators).toContain("SearchInput");
		expect(validators).toContain("SearchResponse");
		expect(validators.filter((name) => name.startsWith("Ping"))).toEqual([]);
		expect(issues.filter((issue) => issue.path[0] === "useCases")).toEqual([]);
	});

	test("an application that gives an invalid spec exits 1 with its issues (#301)", async () => {
		const dir = await temp();
		const core = resolve(import.meta.dir, "../../../../src/index.ts");
		await writeFile(
			join(dir, "app.ts"),
			`import { applicationOf, blueprintOf, recordOf } from ${JSON.stringify(core)};
class Email extends recordOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
export const App = applicationOf({ name: "notes", records: { Email } });
`,
		);
		const result = await run(
			dir,
			"bun",
			CLI,
			"validators",
			"app.ts#App",
			"--out",
			"v",
		);
		expect(result.output).toMatch(/^records\.Email: \[\w+\]/m);
		expect(result.code).toBe(1);
	});
});

test("afora-codegen validators takes --services, as check does (#301)", async () => {
	const dir = await temp();
	const services = [
		{ name: "memoryMail", module: "../support/mail", export: "memoryMail" },
	];
	const spec = {
		version: 1,
		services: { mail: { use: "memoryMail" } },
		blueprints: { Letter: { fields: { to: "email" } } },
	};
	await writeFile(join(dir, "afora.json"), json(spec));
	await writeFile(
		join(dir, "services.mjs"),
		`export const services = ${JSON.stringify(services)};`,
	);
	const without = await run(dir, "bun", CLI, "validators");
	expect(without.output).toContain("services.mail.use: [unknown_service]");
	expect(without.code).toBe(1);
	const ok = await run(
		dir,
		"bun",
		CLI,
		"validators",
		"--services",
		"services.mjs",
	);
	expect(ok.output).toContain("wrote src/domain/validators/letter.ts");
	expect(ok.code).toBe(0);
});
