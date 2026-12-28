import { expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	propertyOf,
	repositoryOf,
} from "@afora/core";
import {
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
} from "@afora/core/experimental";
import { Type } from "typebox";
import {
	environmentVariablesOf,
	extractSpec,
	type Spec,
	validateSpec,
} from "../src";

const Secret = propertyOf({
	name: "Secret",
	schema: Type.String(),
	sensitive: true,
});

const Keyed = formulaCatalogOf(
	formulaOf("keyed", {
		options: { key: { type: "value", field: Secret, optional: true } },
		sensitive: {},
		indexes: { byTitle: { where: ["title"] } },
	}),
);
const catalogs = {
	formulas: JSON.parse(
		JSON.stringify(
			formulaEntriesOf(Keyed, { module: "../keyed", export: "Keyed" }),
		),
	),
};

const specWith = (key: unknown): Spec =>
	({
		version: 1,
		name: "notes",
		provider: "inMemory",
		entities: {
			Note: {
				fields: { title: "text" },
				formulas: [{ use: "keyed", key }],
			},
		},
	}) as Spec;

test("a sensitive option is a variable of the environment in a spec, never a literal (#676)", () => {
	const [refused, ...more] = validateSpec(specWith("hunter2"), {}, catalogs);
	expect(more).toEqual([]);
	expect(refused?.code).toBe("invalid_formula_option");
	expect(refused?.message).toContain('{ "env": "NAME" }');
	expect(refused?.message).not.toContain("hunter2");
	expect(validateSpec(specWith({ env: "NOTE_KEY" }), {}, catalogs)).toEqual([]);
});

test("the variable a sensitive option names is one the application declares (#676)", () => {
	expect(
		environmentVariablesOf(specWith({ env: "NOTE_KEY" })).map(
			({ name }) => name,
		),
	).toEqual(["NOTE_KEY"]);
});

test("extraction keeps the name of the variable, and refuses a literal without showing it (#676)", () => {
	const app = (key: string | { env: string }) => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Note", formulas: [Keyed.context.keyed({ key })] },
		) {}
		const provider = inMemoryProvider();
		const Notes = repositoryOf({ entity: Note, provider, actions: ["create"] });
		return applicationOf({
			name: "notes",
			provider,
			entities: { Note },
			repositories: { Notes },
		});
	};
	const spec = extractSpec(app({ env: "NOTE_KEY" }), catalogs);
	expect(spec.entities?.Note?.formulas).toEqual([
		{ use: "keyed", key: { env: "NOTE_KEY" } },
	]);
	let message = "";
	try {
		extractSpec(app("hunter2"), catalogs);
	} catch (error) {
		message = (error as Error).message;
	}
	expect(message).toContain('{ env: "NAME" }');
	expect(message).not.toContain("hunter2");
});
