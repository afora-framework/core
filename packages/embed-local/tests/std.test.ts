import { expect, test } from "bun:test";
import { applicationOf } from "@afora/core";
import {
	localEmbedderService,
	ollamaEmbedderService,
	services,
} from "@afora/embed-local/std";
import { generate, type Spec, validateSpec } from "../../codegen/src";

const spec = (use: string, options?: Record<string, unknown>) =>
	({
		version: 1,
		name: "search",
		output: { dir: "src/domain" },
		services: { embedder: { use, ...(options && { options }) } },
	}) as Spec;

test("a spec names each embedder with its JSON options, checked and generated (#398)", () => {
	for (const [use, options] of [
		["localEmbedder", undefined],
		["localEmbedder", { cacheDir: ".models", offline: false }],
		["ollamaEmbedder", { model: "all-minilm", dimensions: 384 }],
		[
			"ollamaEmbedder",
			{ model: "m", dimensions: 2, queryPrefix: "q: ", documentPrefix: "" },
		],
	] as const) {
		const given = spec(use, options);
		expect(validateSpec(given, {}, { services })).toEqual([]);
		const files = generate(given, {}, { services });
		expect(files.map((file) => file.contents).join("\n")).toContain(
			`${use}Service`,
		);
	}
	for (const wrong of [
		spec("localEmbedder", { revision: "main" }),
		spec("localEmbedder", { token: "x" }),
		spec("ollamaEmbedder", { model: "all-minilm" }),
		spec("ollamaEmbedder"),
	]) {
		expect(validateSpec(wrong, {}, { services })).not.toEqual([]);
	}
});

test("an application describes its embedder as the catalog entry it is (#398)", () => {
	for (const [use, factory, options] of [
		["localEmbedder", localEmbedderService(), {}],
		[
			"ollamaEmbedder",
			ollamaEmbedderService({ model: "m", dimensions: 2 }),
			{ model: "m", dimensions: 2 },
		],
	] as const) {
		const App = applicationOf({
			name: "search",
			useCases: {},
			services: { embedder: factory },
		});
		expect(App.describe().services?.embedder).toMatchObject({
			kind: "catalog",
			use,
			options,
		});
	}
});
