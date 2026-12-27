import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { contractsDocumentOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

// #272: the option `attempts` of login and emailLinkStart in afora.json.

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const attempts = {
	max: 2,
	window: { minutes: 15 },
	by: ["email", "context.address"],
};

const spec: Spec = {
	version: 1,
	name: "door",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		Member: { fields: { name: "text" }, plugins: ["authenticatable"] },
	},
	repositories: {
		Members: { entity: "Member", actions: ["findByEmail", "create"] },
	},
	useCases: {
		Login: {
			generic: "login",
			repository: "Members",
			options: { attempts },
			route: { method: "post", path: "/login" },
		},
	},
	commands: { Auth: { useCases: { login: "Login" } } },
	outputs: { Docs: { commands: ["Auth"], pipe: [] } },
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const issuesOf = (given: unknown) => {
	const copy: Draft = structuredClone(spec);
	copy.useCases.Login.options.attempts = given;
	return validateSpec(copy).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);
};

describe("attempts in afora.json (#272)", () => {
	test("is valid, by the validator and by the schema (#272)", () => {
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test.each([
		["a text", "5"],
		["another key", { ...attempts, per: "email" }],
		["no max", { ...attempts, max: undefined }],
		["a max of 0", { ...attempts, max: 0 }],
		["no window", { ...attempts, window: undefined }],
		["another unit", { ...attempts, window: { weeks: 1 } }],
		["a window too short", { ...attempts, window: { seconds: 0.5 } }],
		["a window too long", { ...attempts, window: { days: 367 } }],
		["no by", { ...attempts, by: undefined }],
		["an empty by", { ...attempts, by: [] }],
		["an unknown by", { ...attempts, by: "address" }],
		["a by twice", { ...attempts, by: ["email", "email"] }],
	])("refuses %s (#272)", (_name, given) => {
		expect(issuesOf(given)).toEqual([
			"invalid_generic_option@useCases.Login.options.attempts",
		]);
	});

	test("refuses the tenant of the repository as who calls (#272)", () => {
		const copy: Draft = structuredClone(spec);
		copy.entities.Member.fields.projectId = "text";
		copy.repositories.Members.scope = { key: "projectId", context: "address" };
		expect(
			validateSpec(copy).map(({ code, path }) => `${code}@${path.join(".")}`),
		).toContain("invalid_generic_option@useCases.Login.options.attempts");
	});

	test("generates, runs, extracts back unchanged, and gives a client that knows the refusal (#272)", async () => {
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const login = () =>
			App.commands.Auth.run(
				"login",
				{ email: "ana@example.com", password: "Wrong@1234" },
				{ context: { address: "10.0.0.1" } },
			).catch((error: Error) => error.name);
		expect([await login(), await login(), await login()]).toEqual([
			"UseCaseInvalidCredentials",
			"UseCaseInvalidCredentials",
			"UseCaseLimitReached",
		]);
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));

		const client = generateClient(
			contractsDocumentOf(App.outputs.Docs.operations, {
				contracts: { access: "all" },
			}) as Spec,
		);
		expect(client.files.map(({ contents }) => contents).join("\n")).toContain(
			"UseCaseLimitReached",
		);
		const remote = await makeProject(client.files);
		projects.push(remote);
		for (const at of [dir, remote]) {
			expect((await run(at, "bunx", "tsc", "--noEmit", "-p", at)).output).toBe(
				"",
			);
		}
	}, 120_000);
});
