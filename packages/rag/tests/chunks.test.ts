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
			"useCase:Big#input-2",
			"useCase:Big#response",
		]);
		expect(textOf(parts, "useCase:Big")).toBe(
			"name: Big\ndescription: Takes a lot.",
		);
		const input = textOf(parts, "useCase:Big#input-2") as string;
		expect(input.startsWith("name: Big\nsection: input\n")).toBe(true);
		// a section longer than a chunk goes on in the next
		const both = `${textOf(parts, "useCase:Big#input")}\n${input}`;
		expect(both).toContain("field input.field199: string");
		expect(parts.every((chunk) => chunk.name === "Big")).toBe(true);
	});

	test("gives [] for an empty description (#396)", () => {
		expect(chunksOf({})).toEqual([]);
	});

	test("leads from a use case to its blueprint, repository, entity, service and exception (#396)", () => {
		const refs = (id: string) => chunks.find((chunk) => chunk.id === id)?.refs;
		expect(refs("useCase:CreateUser")).toEqual([
			"blueprint:NewUser",
			"entity:User",
			"exception:EmailTaken",
			"repository:Users",
			"service:mail",
		]);
		expect(refs("entity:User")).toEqual(["property:Nickname"]);
		expect(refs("repository:Users")).toEqual(["entity:User"]);
		expect(refs("command:Accounts")).toEqual(["useCase:CreateUser"]);
		expect(refs("output:Api")).toEqual([
			"command:Accounts",
			"useCase:CreateUser",
		]);
	});

	test("has in refs only ids of the project, sorted, once each and never its own (#396)", () => {
		for (const list of [chunks, chunksOf(long)]) {
			const ids = new Set(list.map((chunk) => chunk.id));
			for (const chunk of list) {
				expect(chunk.refs.filter((ref) => !ids.has(ref))).toEqual([]);
				expect(chunk.refs).toEqual([...new Set(chunk.refs)].sort());
				expect(chunk.refs).not.toContain(chunk.id);
			}
		}
	});

	test("drops a dangling reference and invents nothing (#396)", () => {
		const [only, ...others] = chunksOf({
			useCases: {
				Lost: {
					errors: [{ kind: "exception", ref: "Nowhere" }],
					dependencies: { a: { kind: "repository", ref: "Gone" } },
				},
			},
		});
		expect(others).toEqual([]);
		expect(only?.refs).toEqual([]);
	});

	test("makes the parts of a long chunk refer to the first (#396)", () => {
		const parts = chunksOf({
			...long,
			exceptions: { No: { layer: "use-case" } },
			useCases: {
				Big: {
					...long.useCases?.Big,
					errors: [{ kind: "exception", ref: "No" }],
				},
			},
		}).filter((chunk) => chunk.kind === "useCase");
		expect(parts.map((chunk) => chunk.refs)).toEqual([
			["exception:No"],
			["exception:No", "useCase:Big"],
			["exception:No", "useCase:Big"],
			["exception:No", "useCase:Big"],
		]);
	});

	test("refers to what jobs, schedules and subscriptions run (#396)", () => {
		const list = chunksOf({
			useCases: { Send: {} },
			commands: { Mail: { operations: { send: { ref: "Send" } } } },
			entities: {
				User: { formulas: [{ name: "publishable", version: "1.0.0" }] },
			},
			jobs: { mail: { run: "Mail.send" } },
			schedules: { nightly: { job: "mail" } },
			subscriptions: { welcome: { on: "User.created", run: "Send" } },
		});
		expect(
			Object.fromEntries(list.map((chunk) => [chunk.id, chunk.refs])),
		).toMatchObject({
			"entity:User": ["formula:publishable"],
			"formula:publishable": ["entity:User"],
			"job:mail": ["command:Mail", "useCase:Send"],
			"schedule:nightly": ["job:mail"],
			"subscription:welcome": ["entity:User", "useCase:Send"],
		});
	});
});
