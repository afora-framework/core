import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const json = (value: unknown) => JSON.stringify(value, null, "\t");

const base = {
	version: 1,
	name: "base",
	output: { dir: "src/domain" },
	properties: { Cep: { base: "string" } },
};
const lib = {
	version: 1,
	name: "lib",
	output: { dir: "src/domain" },
	extends: ["../base/afora.json"],
	blueprints: { Address: { fields: { street: "string", cep: "Cep" } } },
};
const root = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	extends: ["./packages/lib/afora.json"],
	blueprints: { Order: { fields: { address: "Address", cep: "Cep" } } },
};
const other = { version: 1, name: "other" };

/**
 * A project whose root spec extends `packages/lib`, which extends
 * `packages/base`; `packages/other` is a spec nobody extends.
 */
async function open(files: Record<string, string> = {}) {
	const dir = await makeProject({
		"afora.json": json(root),
		"packages/lib/afora.json": json(lib),
		"packages/base/afora.json": json(base),
		"packages/other/afora.json": json(other),
		...files,
	});
	projects.push(dir);
	const client = await connect({ project: dir });
	clients.push(client);
	return { dir, client };
}

const text = (dir: string, path: string) => readFile(join(dir, path), "utf8");

/** The arguments that name the spec to work on: `spec` everywhere, `path` for the tool that takes the draft as `spec`. */
const target = (tool: string, path: string): Record<string, unknown> =>
	tool === "afora_spec_write" ? { path } : { spec: path };

const codes = (issues: { code: string; path: (string | number)[] }[]) =>
	issues.map(({ code, path }) => `${code}@${path.join(".")}`);

const TOOLS: [string, Record<string, unknown>][] = [
	["afora_spec_read", {}],
	["afora_spec_validate", {}],
	[
		"afora_spec_upsert",
		{
			kind: "blueprint",
			name: "Contact",
			declaration: { fields: { number: "string" } },
		},
	],
	["afora_spec_remove", { kind: "blueprint", name: "Address" }],
	["afora_spec_write", { spec: { version: 1, name: "x" } }],
	["afora_generate", { dryRun: true }],
];

describe("the spec argument: reading and the default", () => {
	test("afora_spec_read gives the spec of an extended file, with its path (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_read", {
			spec: "packages/lib/afora.json",
		});
		expect(result.isError, JSON.stringify(result.data)).toBe(false);
		expect(result.data.spec.name).toBe("lib");
		expect(result.data.path).toBe("packages/lib/afora.json");
	});

	test("a spec extended at any depth is reached (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_read", {
			spec: "packages/base/afora.json",
		});
		expect(result.isError, JSON.stringify(result.data)).toBe(false);
		expect(result.data.spec.name).toBe("base");
	});

	test("without spec the root afora.json is the one, as before (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_read");
		expect(result.data.spec.name).toBe("shop");
		expect(result.data.path).toBe("afora.json");
	});

	test("the root may be named, with or without ./ (#281)", async () => {
		const { client } = await open();
		for (const spec of ["afora.json", "./afora.json"]) {
			const result = await client.call("afora_spec_read", { spec });
			expect(result.isError, spec).toBe(false);
			expect(result.data.spec.name, spec).toBe("shop");
		}
	});

	test("a spec reached by a path that goes up and down again is the same file (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_read", {
			spec: "packages/other/../lib/afora.json",
		});
		expect(result.isError, JSON.stringify(result.data)).toBe(false);
		expect(result.data.spec.name).toBe("lib");
	});

	test("afora_spec_validate of an extended spec by its path validates that spec (#281)", async () => {
		const { client } = await open();
		const ok = await client.call("afora_spec_validate", {
			spec: "packages/lib/afora.json",
		});
		expect(ok.data, JSON.stringify(ok.data)).toEqual({
			valid: true,
			issues: [],
			warnings: [],
		});
	});

	test("afora_spec_validate still takes a draft object as spec (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_validate", {
			spec: { version: 1, blueprints: { A: { fields: { x: "Nope" } } } },
		});
		expect(codes(result.data.issues)).toContain(
			"unknown_type@blueprints.A.fields.x.type",
		);
	});
});

describe("the spec argument: what is refused", () => {
	const refused = [
		["a spec nobody extends", "packages/other/afora.json"],
		["a file that is not an afora.json of the chain", "package.json"],
		["a path outside the project", "../outside/afora.json"],
		["an absolute path outside the project", "/etc/afora.json"],
		["a path that leaves and comes back", "packages/../../x/afora.json"],
		["a missing file", "packages/missing/afora.json"],
		["an empty string", ""],
	] as const;

	for (const tool of TOOLS) {
		const [name, args] = tool;
		test(`${name} refuses a spec that is not the root nor in its extends chain, and writes nothing (#281)`, async () => {
			const { dir, client } = await open({
				"package.json": json({ name: "x" }),
			});
			const before = await Promise.all(
				[
					"afora.json",
					"packages/lib/afora.json",
					"packages/base/afora.json",
					"packages/other/afora.json",
				].map((path) => text(dir, path)),
			);
			for (const [why, path] of refused) {
				const result = await client.call(name, {
					...args,
					...target(name, path),
				});
				expect(result.isError, `${why}: ${JSON.stringify(result.data)}`).toBe(
					true,
				);
				expect(String(result.data), why).toContain("extend");
			}
			const after = await Promise.all(
				[
					"afora.json",
					"packages/lib/afora.json",
					"packages/base/afora.json",
					"packages/other/afora.json",
				].map((path) => text(dir, path)),
			);
			expect(after).toEqual(before);
		});
	}

	test("a spec of the chain that is a link out of the project is refused (#281)", async () => {
		const outside = await mkdtemp(join(tmpdir(), "afora-out-"));
		projects.push(outside);
		await writeFile(
			join(outside, "afora.json"),
			json({ version: 1, name: "OUTSIDE-SPEC" }),
		);
		const { dir, client } = await open();
		await mkdir(join(dir, "packages/evil"));
		await symlink(
			join(outside, "afora.json"),
			join(dir, "packages/evil/afora.json"),
		);
		await writeFile(
			join(dir, "afora.json"),
			json({
				...root,
				extends: ["./packages/lib/afora.json", "./packages/evil"],
			}),
		);
		const result = await client.call("afora_spec_read", {
			spec: "packages/evil/afora.json",
		});
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result.data)).not.toContain("OUTSIDE-SPEC");
	});
});

describe("the spec argument: editing an extended spec", () => {
	test("afora_spec_upsert changes the extended file and leaves the root as it was (#281)", async () => {
		const { dir, client } = await open();
		const rootBefore = await text(dir, "afora.json");
		const result = await client.call("afora_spec_upsert", {
			spec: "packages/lib/afora.json",
			kind: "blueprint",
			name: "Contact",
			declaration: { fields: { number: "string" } },
		});
		expect(result.data.written, JSON.stringify(result.data)).toBe(true);
		expect(result.data.path).toBe("packages/lib/afora.json");
		const written = JSON.parse(await text(dir, "packages/lib/afora.json"));
		expect(Object.keys(written.blueprints).sort()).toEqual([
			"Address",
			"Contact",
		]);
		expect(await text(dir, "afora.json")).toBe(rootBefore);
	});

	test("an extended spec is checked against its own chain: it does not see what the root declares (#281)", async () => {
		const { dir, client } = await open();
		const before = await text(dir, "packages/lib/afora.json");
		// `Order` is the root's: the lib does not extend the root.
		const result = await client.call("afora_spec_upsert", {
			spec: "packages/lib/afora.json",
			kind: "blueprint",
			name: "Wrapper",
			declaration: { fields: { order: "Order" } },
		});
		expect(result.data.written).toBe(false);
		expect(codes(result.data.issues).join()).toContain("unknown_type");
		expect(await text(dir, "packages/lib/afora.json")).toBe(before);
	});

	test("afora_spec_write with a path replaces that extended file (#281)", async () => {
		const { dir, client } = await open();
		const next = {
			...lib,
			blueprints: { Address: { fields: { cep: "Cep" } } },
		};
		const result = await client.call("afora_spec_write", {
			path: "packages/lib/afora.json",
			spec: next,
		});
		expect(result.data.written, JSON.stringify(result.data)).toBe(true);
		expect(JSON.parse(await text(dir, "packages/lib/afora.json"))).toEqual(
			next,
		);
		expect(JSON.parse(await text(dir, "afora.json")).name).toBe("shop");
	});

	test("afora_spec_write of an extended file keeps it inside the project (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_write", {
			path: "packages/lib/afora.json",
			spec: { ...lib, output: { dir: "../../../outside" } },
		});
		expect(result.data.written).toBe(false);
	});

	test("an upsert into the lib may use what the base it extends declares (#281)", async () => {
		const { dir, client } = await open();
		const result = await client.call("afora_spec_upsert", {
			spec: "packages/lib/afora.json",
			kind: "blueprint",
			name: "Place",
			declaration: { fields: { cep: "Cep" } },
		});
		expect(result.data.written, JSON.stringify(result.data)).toBe(true);
		expect(result.data.path).toBe("packages/lib/afora.json");
		expect(
			JSON.parse(await text(dir, "packages/lib/afora.json")).blueprints,
		).toHaveProperty("Place");
		expect(
			JSON.parse(await text(dir, "afora.json")).blueprints,
		).not.toHaveProperty("Place");
	});

	test("afora_generate of an extended spec writes its files under its own directory (#281)", async () => {
		const { dir, client } = await open();
		const result = await client.call("afora_generate", {
			spec: "packages/lib/afora.json",
			typecheck: false,
		});
		expect(result.data.generated, JSON.stringify(result.data)).toBe(true);
		expect(
			await Bun.file(
				join(dir, "packages/lib/src/domain/application.ts"),
			).text(),
		).toContain("Generated by @afora/codegen");
		expect(
			await Bun.file(join(dir, "src/domain/application.ts")).exists(),
		).toBe(false);
	});

	test("afora_generate dry run of an extended spec lists files under its directory (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_generate", {
			spec: "packages/lib/afora.json",
			dryRun: true,
		});
		const paths = (result.data.files as { path: string }[]).map(
			(file) => file.path,
		);
		expect(paths.length).toBeGreaterThan(0);
		for (const path of paths) {
			expect(path.startsWith("packages/lib/"), path).toBe(true);
		}
	});

	test("afora_generate without spec generates the root, under its own directory, as before (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_generate", { dryRun: true });
		const paths = (result.data.files as { path: string }[]).map(
			(file) => file.path,
		);
		expect(paths.length).toBeGreaterThan(0);
		for (const path of paths)
			expect(path.startsWith("src/domain/"), path).toBe(true);
	});
});

describe("the spec argument: a change to an extended spec is checked in the root", () => {
	test("removing a blueprint from the extended spec reports the issue in the root spec that uses it (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_remove", {
			spec: "packages/lib/afora.json",
			kind: "blueprint",
			name: "Address",
		});
		const reported = JSON.stringify(result.data);
		expect(reported).toContain("unknown_type");
		expect(reported).toContain("Order");
	});

	test("the issue of the root is told apart from the ones of the extended spec (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_remove", {
			spec: "packages/lib/afora.json",
			kind: "blueprint",
			name: "Address",
		});
		const issues = result.data.issues as { path: (string | number)[] }[];
		const mine = issues.filter((issue) => issue.path.includes("Order"));
		expect(mine.length).toBeGreaterThan(0);
		expect(JSON.stringify(mine)).toContain("afora.json");
	});

	test("afora_spec_validate of the extended spec also validates the root and reports where it uses what was removed (#281)", async () => {
		const { dir, client } = await open();
		await writeFile(
			join(dir, "packages/lib/afora.json"),
			json({ ...lib, blueprints: {} }),
		);
		const result = await client.call("afora_spec_validate", {
			spec: "packages/lib/afora.json",
		});
		expect(result.data.valid).toBe(false);
		expect(JSON.stringify(result.data.issues)).toContain("Order");
	});

	test("afora_spec_validate of the root, after the extended spec changed, reports it too (#281)", async () => {
		const { dir, client } = await open();
		await writeFile(
			join(dir, "packages/lib/afora.json"),
			json({ ...lib, blueprints: {} }),
		);
		const result = await client.call("afora_spec_validate");
		expect(codes(result.data.issues)).toContain(
			"unknown_type@blueprints.Order.fields.address.type",
		);
	});

	test("a change to a spec nobody extends validates nothing else (#281)", async () => {
		const { client } = await open();
		const result = await client.call("afora_spec_validate", {
			spec: "packages/lib/afora.json",
		});
		expect(result.data.valid).toBe(true);
	});
});

describe("what the issues of a member's extends say", () => {
	test("an absolute path in the extends of a member is not quoted (#278)", async () => {
		const outside = await mkdtemp(join(tmpdir(), "afora-abs-"));
		projects.push(outside);
		const abs = join(outside, "afora.json");
		await writeFile(abs, json({ version: 1, name: "OUT" }));
		const { dir, client } = await open();
		await writeFile(
			join(dir, "packages/lib/afora.json"),
			json({ ...lib, extends: ["../base/afora.json", abs] }),
		);
		const result = await client.call("afora_spec_validate", {
			spec: "packages/lib/afora.json",
		});
		const out = JSON.stringify(result.data.issues);
		expect(out).toContain("extends entry 1");
		expect(out).not.toContain(outside);
		expect(out).not.toContain(dir);
	});
});
