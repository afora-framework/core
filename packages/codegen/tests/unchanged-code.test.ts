import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	type CodegenOptions,
	deriveSpec,
	generate,
	loadSpec,
	validateSpec,
} from "../src";

const root = join(import.meta.dir, "../../..");
const packageCatalog = (path: string) =>
	JSON.parse(readFileSync(join(root, path, "package.json"), "utf8")).afora ??
	{};

/**
 * Specs written before a spec could leave anything out: those of the examples
 * and the conformance suite, and runs of the agent-built evaluation. The
 * hashes were taken from the generator as it was then (the base of #466). A
 * change here is a change in the code of every application: update with `-u`
 * only for one meant in the CHANGELOG.
 */
const SAMPLE: readonly (readonly [path: string, packages: string[]])[] = [
	["examples/agent-built/afora.json", ["packages/hono"]],
	["examples/blog/afora.json", ["packages/hono"]],
	["examples/interop/quickstart.afora.json", ["packages/hono"]],
	["tests/conformance/specs/shapes.afora.json", ["packages/hono"]],
	["tests/conformance/specs/std.afora.json", ["packages/hono"]],
	["bench/aot/realistic/afora.json", ["packages/hono"]],
	[
		"examples/agent-built/runs/2026-12-14T18-25-07-claude-sonnet-5-5-b2-memory-13/afora.json",
		["packages/hono"],
	],
	[
		"examples/agent-built/runs/2026-12-15T03-30-32-claude-sonnet-5-5-b3-memory-13/afora.json",
		["packages/hono"],
	],
	[
		"examples/agent-built/runs/2026-12-15T18-49-22-claude-sonnet-5-5-b3-memory-6/afora.json",
		["packages/hono"],
	],
];

describe("a spec with everything written", () => {
	for (const [path, packages] of SAMPLE) {
		test(`${path} derives nothing and generates the code it did (#466)`, async () => {
			const catalogs = packages.map(packageCatalog);
			const options: CodegenOptions = {
				providers: catalogs.flatMap(({ providers }) => providers ?? []),
				stages: catalogs.flatMap(({ stages }) => stages ?? []),
			};
			const { spec, extended } = await loadSpec(join(root, path), options);
			expect(validateSpec(spec, extended, options)).toEqual([]);
			expect(deriveSpec(spec, extended, options).derived).toEqual([]);
			const files = generate(spec, extended, options);
			expect(
				createHash("sha256").update(JSON.stringify(files)).digest("hex"),
			).toMatchSnapshot();
		});
	}
});
