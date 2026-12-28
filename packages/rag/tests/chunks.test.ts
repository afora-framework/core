import { describe, expect, test } from "bun:test";
import {
	type Chunk,
	chunksOf,
	type ProjectDescription,
} from "@afora/rag/experimental";
import { App } from "./chunks-app";

const description: ProjectDescription = App.describe();
const chunks = chunksOf(description);
const textOf = (list: readonly Chunk[], id: string) =>
	list.find((chunk) => chunk.id === id)?.text;

const long: ProjectDescription = {
	useCases: {
		Big: {
			description: "Takes a lot.",
			input: Object.fromEntries(
				Array.from({ length: 200 }, (_, at) => [
					`field${at}`,
					{ kind: "property", name: "string", optional: false },
				]),
			),
			response: {
				ok: { kind: "property", name: "boolean", optional: false },
			},
		},
	},
};

describe("chunksOf", () => {
	test("gives one chunk per declaration, by kind and then by name (#396)", () => {
		const ids = chunks.map((chunk) => chunk.id);
		for (const id of [
			"blueprint:NewUser",
			"entity:User",
			"repository:Users",
			"useCase:CreateUser",
			"command:Accounts",
			"output:Api",
			"exception:EmailTaken",
			"service:mail",
		]) {
			expect(ids).toContain(id);
		}
		const kinds = [...new Set(chunks.map((chunk) => chunk.kind))];
		expect(kinds).toEqual(
			[
				"property",
				"blueprint",
				"entity",
				"repository",
				"useCase",
				"command",
				"output",
				"exception",
				"service",
			].filter((kind) => kinds.includes(kind)),
		);
		for (const kind of kinds) {
			const names = chunks
				.filter((chunk) => chunk.kind === kind)
				.map((chunk) => chunk.name);
			expect(names).toEqual([...names].sort());
		}
		expect(ids).toHaveLength(new Set(ids).size);
	});

	test("says what a reader needs, in lines of `key: value` (#396)", () => {
		const text = textOf(chunks, "useCase:CreateUser") as string;
		expect(text.split("\n")).toEqual(
			expect.arrayContaining([
				"name: CreateUser",
				"description: Registers a user.",
				"route: POST /users",
				"error: EmailTaken",
				"dependency users: repository Users",
			]),
		);
		for (const chunk of chunks) {
			expect(chunk.text).not.toContain("\r");
			for (const line of chunk.text.split("\n")) {
				expect(line).toMatch(/^[^:]+: .+/);
			}
		}
	});

	test("gives the same bytes and the same order, whatever the order of the input (#396)", () => {
		expect(chunksOf(App.describe())).toEqual(chunks);
		const reversed = Object.fromEntries(
			Object.entries(description).map(([section, entries]) => [
				section,
				typeof entries === "object"
					? Object.fromEntries(Object.entries(entries as object).reverse())
					: entries,
			]),
		) as ProjectDescription;
		expect(chunksOf(reversed).map((chunk) => chunk.id)).toEqual(
			chunks.map((chunk) => chunk.id),
		);
	});

	test("splits a chunk over 4,000 characters by section, the first keeping the id (#396)", () => {
		const parts = chunksOf(long);
		expect(parts.map((chunk) => chunk.id)).toEqual([
			"useCase:Big",
			"useCase:Big#input",
			"useCase:Big#response",
		]);
		expect(textOf(parts, "useCase:Big")).toBe(
			"name: Big\ndescription: Takes a lot.",
		);
		const input = textOf(parts, "useCase:Big#input") as string;
		expect(input.startsWith("name: Big\nsection: input\n")).toBe(true);
		// a section is never cut by length
		expect(input).toContain("field input.field199: string");
		expect(parts.every((chunk) => chunk.name === "Big")).toBe(true);
	});

	test("gives [] for an empty description (#396)", () => {
		expect(chunksOf({})).toEqual([]);
	});
});
