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

// #276: the `limits` of a use case in afora.json, beside `access`.

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const limits = [
	{ max: 2, per: ["subject", "input.eventId"], window: { days: 1 } },
	{ max: 100, per: "context.address", window: { minutes: 1 } },
];

const HASH = `$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$${"A".repeat(43)}`;

const spec: Spec = {
	version: 1,
	name: "tickets",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: { Ticket: { fields: { eventId: "text" } } },
	repositories: { Tickets: { entity: "Ticket", actions: ["create"] } },
	useCases: {
		Buy: {
			input: {
				fields: {
					eventId: "text",
					note: "text?",
					code: "password",
					data: "json?",
				},
			},
			context: { fields: { address: "text" } },
			response: { fields: { eventId: "text" } },
			route: { method: "post", path: "/tickets" },
			access: {},
			limits,
			implementation: {
				steps: [{ return: { eventId: "$input.eventId" } }],
			},
		},
		Reserve: {
			generic: "create",
			repository: "Tickets",
			access: { public: true },
			limits: [{ max: 1, per: "input.eventId", window: { hours: 1 } }],
		},
	},
	commands: { Shop: { useCases: { buy: "Buy", reserve: "Reserve" } } },
	outputs: { Api: { commands: ["Shop"], pipe: [] } },
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const issuesOf = (change: (copy: Draft) => void) => {
	const copy: Draft = structuredClone(spec);
	change(copy);
	return validateSpec(copy).map(
		({ code, path }) => `${code}@${path.join(".")}`,
	);
};
const [first] = limits;

describe("limits in afora.json (#276)", () => {
	test("are valid, by the validator and by the schema (#276)", () => {
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
	});

	test.each([
		["no list", {}, ""],
		["an empty list", [], ""],
		["another key", [{ ...first, by: "subject" }], ".0"],
		["a max of 0", [{ ...first, max: 0 }], ".0.max"],
		["another unit", [{ ...first, window: { weeks: 1 } }], ".0.window"],
		["an unknown per", [{ ...first, per: "address" }], ".0.per"],
		["an input key there is not", [{ ...first, per: "input.x" }], ".0.per"],
		["an optional input key", [{ ...first, per: "input.note" }], ".0.per"],
		["an input key of any JSON", [{ ...first, per: "input.data" }], ".0.per"],
		["a sensitive input key", [{ ...first, per: "input.code" }], ".0.per"],
		["a context key there is not", [{ ...first, per: "context.x" }], ".0.per"],
		["the same twice", [first, { ...first, max: 9 }], ".1"],
	])("refuses %s (#276)", (_name, given, at) => {
		expect(
			issuesOf((copy) => {
				copy.useCases.Buy.limits = given;
			}),
		).toEqual([`invalid_limits@useCases.Buy.limits${at}`]);
	});

	test("checks a context key against the command that has the use case (#276)", () => {
		const moved = (fields: object | undefined) => (copy: Draft) => {
			delete copy.useCases.Buy.context;
			if (fields) copy.commands.Shop.context = { fields };
		};
		expect(issuesOf(moved({ address: "text" }))).toEqual([]);
		const at = "invalid_limits@useCases.Buy.limits.1.per";
		expect(issuesOf(moved({ address: "text?" }))).toEqual([at]);
		expect(issuesOf(moved({ other: "text" }))).toEqual([at]);
		expect(issuesOf(moved(undefined))).toEqual([at]);
		// Each command that has it, and a context by name.
		expect(
			issuesOf((copy) => {
				moved({ address: "text" })(copy);
				copy.commands.Kiosk = { useCases: { buy: "Buy" } };
			}),
		).toEqual([at]);
		expect(
			issuesOf((copy) => {
				moved(undefined)(copy);
				copy.blueprints = { Visit: { fields: { address: "text" } } };
				copy.commands.Shop.context = "Visit";
			}),
		).toEqual([]);
	});

	test("a use case that counts per the context of its command is generated and loads (#276)", async () => {
		const copy: Draft = structuredClone(spec);
		copy.commands.Shop.context = copy.useCases.Buy.context;
		delete copy.useCases.Buy.context;
		const dir = await makeProject(generate(copy));
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(copy));
	});

	test("refuses to count per a caller nobody asks for (#276)", () => {
		expect(
			issuesOf((copy) => {
				copy.useCases.Reserve.limits[0].per = "subject";
			}),
		).toEqual(["invalid_limits@useCases.Reserve.limits.0.per"]);
	});

	test("a contract has none (#276)", () => {
		expect(
			issuesOf((copy) => {
				const { input, response, route } = copy.useCases.Buy;
				copy.useCases.Remote = {
					input,
					response,
					route: { ...route, path: "/remote" },
					limits: [{ max: 1, per: "input.eventId", window: { days: 1 } }],
				};
			}),
		).toEqual(["contract_only@useCases.Remote.limits"]);
	});

	test("generate, run, are extracted back unchanged, and a client knows the refusal (#276)", async () => {
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const operationOf = (name: string) =>
			App.outputs.Api.operations.find(
				(operation: { name: string }) => operation.name === name,
			);
		const buy = (eventId: string) =>
			operationOf("buy")
				.invoke(
					{ eventId, code: HASH },
					{
						principal: { subject: "ana", scopes: [] },
						context: { address: "10.0.0.1" },
					},
				)
				.then(
					() => "bought",
					(error: Error) => error.name,
				);
		expect([
			await buy("a"),
			await buy("a"),
			await buy("a"),
			await buy("b"),
		]).toEqual(["bought", "bought", "UseCaseLimitReached", "bought"]);
		expect(operationOf("reserve").limits).toEqual(
			spec.useCases?.Reserve?.limits,
		);
		expect(normalizeSpec(extractSpec(App))).toEqual(normalizeSpec(spec));

		const fromContracts = generateClient(
			contractsDocumentOf(App.outputs.Api.operations, {
				contracts: { access: "all" },
			}) as Spec,
		);
		const alone = structuredClone(spec) as Draft;
		delete alone.useCases.Reserve;
		delete alone.commands.Shop.useCases.reserve;
		const fromSpec = generateClient(alone);
		for (const { files } of [fromContracts, fromSpec]) {
			expect(files.map(({ contents }) => contents).join("\n")).toContain(
				"errors: [UseCaseLimitReached]",
			);
		}
		const remote = await makeProject(fromSpec.files);
		projects.push(remote);
		for (const at of [dir, remote]) {
			expect((await run(at, "bunx", "tsc", "--noEmit", "-p", at)).output).toBe(
				"",
			);
		}
	}, 120_000);
});
