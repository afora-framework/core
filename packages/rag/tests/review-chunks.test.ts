import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	propertyOf,
	useCaseOf,
} from "@afora/core";
import {
	type Chunk,
	chunksOf,
	type ProjectDescription,
} from "@afora/rag/experimental";
import { Type } from "typebox";

const textOf = (chunks: readonly Chunk[], id: string) =>
	chunks.find((chunk) => chunk.id === id)?.text as string;

/** The same value with the keys of every object in the reverse order. */
const reversed = <Value>(value: Value): Value => {
	if (Array.isArray(value)) return value.map(reversed) as Value;
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.reverse()
			.map(([key, inner]) => [key, reversed(inner)]),
	) as Value;
};

describe("a sensitive key of a type of several fields", () => {
	const Diagnosis = propertyOf({
		name: "Diagnosis",
		schema: Type.Union([Type.Literal("hiv"), Type.Literal("diabetes")]),
	});
	const Medical = blueprintOf(() => ({
		diagnosis: Diagnosis,
		blood: propertyOf({
			name: "Blood",
			schema: Type.Union([Type.Literal("a_pos"), Type.Literal("o_neg")]),
		}),
	}));
	const Visit = entityOf(blueprintOf(() => ({ diagnosis: Diagnosis })));
	const Patient = entityOf(
		blueprintOf((ctx) => ({
			medical: Medical,
			visits: ctx.listOf(Visit),
			exam: ctx.variantOf("kind", { medical: Medical }),
		})),
		{ sensitive: ["medical", "visits", "exam"] },
	);
	class Admit extends useCaseOf({
		name: "Admit",
		blueprint: Medical,
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
	}) {
		override async execute() {
			return { ok: true };
		}
	}
	const app = applicationOf({
		name: "clinic",
		properties: { Diagnosis },
		blueprints: { Medical },
		entities: { Patient, Visit },
		useCases: { Admit },
	});

	test("shows none of its literals where they are its content (#396)", () => {
		const chunks = chunksOf(app.describe());
		expect(JSON.stringify(chunks)).not.toMatch(/hiv|diabetes|a_pos|o_neg/);
		expect(textOf(chunks, "property:Diagnosis")).toContain("sensitive: true");
		expect(textOf(chunks, "blueprint:Medical")).toContain(
			"field blood: Blood, sensitive",
		);
	});

	test("hides them in a description of blueprints in blueprints too (#396)", () => {
		const code = { kind: "property", ref: "Code", optional: false };
		const chunks = chunksOf({
			properties: {
				Code: { schema: { type: "string", enum: ["S3CR3T"] } },
			},
			blueprints: {
				Outer: {
					fields: { inner: { kind: "blueprint", ref: "Inner" } },
				},
				// refers back to Outer: the walk ends all the same
				Inner: {
					fields: { code, outer: { kind: "blueprint", ref: "Outer" } },
				},
			},
			entities: {
				Vault: {
					fields: { key: { kind: "blueprint", ref: "Outer" } },
					options: { sensitive: ["key"] },
				},
			},
		});
		expect(JSON.stringify(chunks)).not.toContain("S3CR3T");
	});
});

describe("a property that extends a sensitive one", () => {
	test("is sensitive, at any depth of the chain (#396)", () => {
		const chunks = chunksOf({
			properties: {
				Base: { sensitive: true, schema: { type: "string" } },
				Middle: { lineage: { base: { ref: "Base" } } },
				Derived: {
					schema: { type: "string", minLength: 12 },
					lineage: { base: { ref: "Middle" } },
				},
				Loop: { lineage: { base: { ref: "Loop" } } },
			},
			useCases: {
				Enter: {
					input: { pwd: { kind: "property", ref: "Derived" } },
				},
			},
		});
		expect(textOf(chunks, "property:Derived")).toBe(
			"name: Derived\ntype: string\nsensitive: true",
		);
		expect(textOf(chunks, "useCase:Enter")).toContain(
			"field input.pwd: Derived, sensitive",
		);
	});
});

describe("the steps of a use case", () => {
	const stepsOf = (steps: unknown[]) =>
		textOf(
			chunksOf({ useCases: { Go: { implementation: { steps } } } }),
			"useCase:Go",
		);

	test("include a `try`, the steps in it and in its handlers (#396)", () => {
		const text = stepsOf([
			{
				try: [{ call: "A" }, { create: "R" }],
				catch: [{ on: ["NotFound"], as: "e", steps: [{ delete: "R" }] }],
			},
			{ return: null },
		]);
		expect(text.split("\n").filter((line) => line.startsWith("step"))).toEqual([
			"step 1: try catching NotFound",
			"step 1.1.1: call A",
			"step 1.1.2: create R",
			"step 1.2.1: delete R",
			"step 2: return",
		]);
	});

	test("have a line for every kind of step the schema has (#396)", async () => {
		const schema = await Bun.file(
			new URL("../../codegen/afora.schema.json", import.meta.url),
		).json();
		const kinds: string[] = schema.$defs.Step.anyOf.map(
			(form: { required: string[] }) => form.required[0],
		);
		expect(kinds.length).toBeGreaterThan(20);
		for (const kind of new Set(kinds)) {
			expect(stepsOf([{ [kind]: "x" }])).toMatch(
				new RegExp(`\nstep 1: ${kind}\\b`),
			);
		}
	});
});

describe("the bytes of a chunk", () => {
	const description: ProjectDescription = {
		entities: {
			A: {
				fields: {},
				events: { onUpdate: [{ name: "B" }], onCreate: [{ name: "C" }] },
			},
		},
		useCases: {
			Go: {
				access: { context: { b: 1, a: 2 } },
				limits: [{ max: 1, per: "ip", window: { minutes: 1, hours: 1 } }],
				generic: { name: "create", options: { b: 1, a: 2 } },
				errors: [{ ref: "B" }, { ref: "A" }],
				implementation: {
					steps: [{ patch: "R", set: { b: 1, a: 2 } }],
				},
			},
		},
		outputs: {
			Api: {
				commands: ["B", "A"],
				pipe: [{ kind: "sink", name: "h", options: { b: 1, a: 2 } }],
			},
		},
		services: { mail: { use: "smtp", options: { b: 1, a: 2 } } },
		schedules: { n: { job: "j", every: { minutes: 1, hours: 1 } } },
	};

	test("are the same whatever the order of the keys (#396)", () => {
		expect(chunksOf(reversed(description))).toEqual(chunksOf(description));
	});
});

describe("the ids", () => {
	const fields = (count: number) =>
		Object.fromEntries(
			Array.from({ length: count }, (_, at) => [
				`field${at}`,
				{ kind: "property", name: "string" },
			]),
		);

	test("cannot collide with those of the parts of a long chunk (#396)", () => {
		const chunks = chunksOf({
			useCases: {
				X: { input: fields(200) },
				"X#input": {},
				"X%23input": {},
			},
			commands: { C: { operations: { a: { ref: "X#input" } } } },
		});
		const ids = chunks.map((chunk) => chunk.id);
		expect(new Set(ids).size).toBe(ids.length);
		const command = chunks.find((chunk) => chunk.id === "command:C");
		expect(command?.refs).toEqual(["useCase:X%23input"]);
	});

	test("cuts a section over 4,000 characters between lines, and keeps none empty (#396)", () => {
		const chunks = chunksOf({ blueprints: { Big: { fields: fields(400) } } });
		expect(chunks.map((chunk) => chunk.id)).toEqual([
			"blueprint:Big",
			"blueprint:Big#fields-2",
			"blueprint:Big#fields-3",
		]);
		for (const chunk of chunks) {
			expect(chunk.text.length).toBeLessThanOrEqual(4000);
			expect(chunk.text).toContain("field field");
		}
		const lines = chunks.flatMap((chunk) =>
			chunk.text.split("\n").filter((line) => line.startsWith("field ")),
		);
		expect(new Set(lines).size).toBe(400);
	});
});
