/**
 * The example of #364 (`examples/rental`): an application whose use cases are
 * all steps. Unlike the other projects here it is committed, so it is
 * generated, compared, type checked and extracted where it is. Its behavior
 * over HTTP is in `examples/rental/rental.test.ts`.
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

const EXAMPLE = resolve(import.meta.dir, "../../../../examples/rental");

const load = async () => {
	const { spec } = await loadSpec(join(EXAMPLE, "afora.json"));
	const { stages } = await import(join(EXAMPLE, "catalogs.ts"));
	return { spec, stages };
};

describe("examples/rental", () => {
	test("the spec is valid, with no warning (#364)", async () => {
		const { spec, stages } = await load();
		expect(validateSpec(spec, undefined, { stages })).toEqual([]);
		expect(specWarnings(spec, undefined, { stages })).toEqual([]);
	});

	test("every use case is steps, with no hand-written implementation (#364)", async () => {
		const { spec } = await load();
		const useCases = Object.values(spec.useCases ?? {});
		expect(useCases.length).toBeGreaterThanOrEqual(12);
		for (const useCase of useCases) {
			expect(useCase).toHaveProperty("implementation.steps");
		}
	});

	test("the committed code is what the spec generates, and type checks (#364)", async () => {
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

	test("extraction gives the same spec back (#364)", async () => {
		const { spec, stages } = await load();
		const { App } = await import(join(EXAMPLE, "src/domain/index.ts"));
		const extracted = extractSpec(App, {
			outputDir: "src/domain",
			stages,
			imports: {
				"services.payments": "../services.ts#payments",
				"services.notices": "../services.ts#notices",
			},
		});
		expect(canonical(extracted)).toEqual(canonical(spec));
	});
});
