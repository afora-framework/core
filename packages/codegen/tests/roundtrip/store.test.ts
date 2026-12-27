/**
 * The example of a store made of the formulas of `@afora/store`
 * (`examples/store`, #656). As the other ones, it is committed, so it is
 * generated, compared, type checked and extracted where it is. Its behavior
 * over HTTP is in `examples/store/store.test.ts`.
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

const EXAMPLE = resolve(import.meta.dir, "../../../../examples/store");

const load = async () => {
	const { spec } = await loadSpec(join(EXAMPLE, "afora.json"));
	const { stages, formulas } = await import(join(EXAMPLE, "catalogs.ts"));
	return { spec, stages, formulas };
};

describe("examples/store", () => {
	test("the spec is valid, with no warning (#656)", async () => {
		const { spec, stages, formulas } = await load();
		expect(validateSpec(spec, undefined, { stages, formulas })).toEqual([]);
		expect(
			specWarnings(spec, undefined, { stages, formulas }).map((w) => [
				w.code,
				w.path,
			]),
		).toEqual([]);
	});

	test("a key of a product that an order copies, or the store adds to, is not encrypted (SEC-126, SEC-137)", async () => {
		const { spec, stages, formulas } = await load();
		const codes = (key: string) => {
			// biome-ignore lint/suspicious/noExplicitAny: a spec edited into an invalid one
			const edited = structuredClone(spec) as any;
			edited.entities.Product.encrypted = [key];
			return validateSpec(edited, undefined, { stages, formulas }).filter(
				({ message }) => message.includes(`"${key}" is encrypted in "Product"`),
			);
		};
		expect(codes("name").length).toBeGreaterThan(0);
		expect(codes("price").length).toBeGreaterThan(0);
		expect(codes("stock").length).toBeGreaterThan(0);
	});

	test("no use case is hand-written (#656)", async () => {
		const { spec } = await load();
		expect(spec.useCases ?? {}).toEqual({});
	});

	test("the committed code is what the spec generates, and type checks (#656)", async () => {
		const { spec, stages, formulas } = await load();
		const files = generate(spec, undefined, { stages, formulas });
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

	test("extraction gives the same spec back (#656)", async () => {
		const { spec, formulas } = await load();
		const { App } = await import(join(EXAMPLE, "src/domain/index.ts"));
		const extracted = extractSpec(App, {
			formulas,
			outputDir: "src/domain",
			imports: { "services.payments": "../gateway.ts#payments" },
		});
		expect(canonical(extracted)).toEqual(canonical(spec));
	});
});
