/**
 * The example of teams and API keys (`examples/team`, #642, #643). As the
 * rental one, it is committed, so it is generated, compared, type checked and
 * extracted where it is. Its behavior over HTTP is in
 * `examples/team/team.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
	extractSpec,
	generate,
	loadSpec,
	specWarnings,
	validateSpec,
} from "../../src";
import { run } from "../project";
import { canonical } from "./harness";

const EXAMPLE = resolve(import.meta.dir, "../../../../examples/team");

const load = async () => {
	const { spec } = await loadSpec(join(EXAMPLE, "afora.json"));
	const { stages } = await import(join(EXAMPLE, "catalogs.ts"));
	return { spec, stages };
};

describe("examples/team", () => {
	test("the spec is valid, with no warning (#642)", async () => {
		const { spec, stages } = await load();
		expect(validateSpec(spec, undefined, { stages })).toEqual([]);
		expect(
			specWarnings(spec, undefined, { stages }).map((w) => [w.code, w.path]),
		).toEqual([]);
	});

	test("no use case is hand-written (#642)", async () => {
		const { spec } = await load();
		for (const useCase of Object.values(spec.useCases ?? {})) {
			expect(useCase).toHaveProperty("generic");
		}
	});

	test("the committed code is what the spec generates, and type checks (#642)", async () => {
		const { spec, stages } = await load();
		const files = generate(spec, undefined, { stages });
		for (const file of files) {
			expect(await Bun.file(join(EXAMPLE, file.path)).text()).toBe(
				file.contents,
			);
		}
		expect((await readdir(join(EXAMPLE, "src/domain"))).length).toBe(
			files.length,
		);
		const tsc = await run(EXAMPLE, "bunx", "tsc", "--noEmit", "-p", EXAMPLE);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	}, 180_000);

	test("extraction gives the same spec back (#642)", async () => {
		const { spec } = await load();
		const { App } = await import(join(EXAMPLE, "src/domain/index.ts"));
		const extracted = extractSpec(App, {
			outputDir: "src/domain",
			imports: { "services.mail": "../mail.ts#mail" },
		});
		expect(canonical(extracted)).toEqual(canonical(spec));
	});
});
