import { describe, expect, test } from "bun:test";
import { compileRoutes, type HttpRequest, jwtOf, sinkOf } from "../../adapters";
import { memoryQueue, messages } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { accessChangesOf } from "../use-case/access-change";
import { openapi } from "./openapi-sink";
import { operationToolsOf } from "./operation-tools";

// #668: what `access.secondFactor` asks is asked by every way to an operation.

const secret = { env: "AFORA_SECOND_FACTOR_ACCESS_SECRET" } as const;
process.env[secret.env] = "a-secret-of-at-least-thirty-two-characters";

const Nothing = blueprintOf(() => ({}));

class Key extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{
		name: "Key",
		versioned: true,
		change: ["name"],
		plugins: (ctx) => [ctx.apiKey],
	},
) {}

class Strong extends useCaseOf({
	name: "Strong",
	blueprint: Nothing,
	response: Nothing,
	route: { method: "post", path: "/strong" },
	access: { scopes: ["a"], secondFactor: true },
}) {
	override async execute() {
		return {};
	}
}
class Both extends useCaseOf({
	name: "Both",
	blueprint: Nothing,
	response: Nothing,
	route: { method: "post", path: "/both" },
	access: { verified: true, secondFactor: true },
}) {
	override async execute() {
		return {};
	}
}

const ana = { subject: "ana", scopes: ["a"] };
const factored = { ...ana, secondFactor: true };

type Served = Parameters<typeof compileRoutes>;
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});

function served() {
	const Keys = repositoryOf({
		entity: Key,
		actions: ["create", "findById", "update"],
	});
	const Things = commandOf({
		name: "Things",
		useCases: (ctx) => ({
			createKey: ctx.apiKeyCreate(Keys, {
				access: { scopes: ["keys"] },
				scopes: ["a"],
			}),
			strong: Strong,
			both: Both,
		}),
	});
	const auth = { jwt: { secret }, apiKey: { repository: "Keys" } };
	const App = applicationOf({
		name: "sinks",
		provider: inMemoryProvider(),
		entities: { Key },
		repositories: { Keys },
		commands: { Things },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Things],
				pipe: [capture({ auth })],
			}),
		},
	});
	const { operations, context } = App.outputs.Api.build();
	// `both` asks a verified email too, which these hooks do not say.
	const table = compileRoutes(
		operations.filter(({ id }) => id !== "Things.both"),
		{ auth },
		context,
		{ source: "test" },
	);
	const http = async (token: string) => {
		const route = table.routes.find((entry) => entry.path === "/strong");
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				({
					authorization: `Bearer ${token}`,
					"content-type": "application/json",
				})[name],
			text: () => "{}",
		};
		const result = await route?.handle(request);
		return {
			status: result?.status,
			title: JSON.parse(String(result?.body)).title,
		};
	};
	return { Things, operations, http };
}

describe("access.secondFactor", () => {
	test("every sink refuses a caller without a second factor (#668)", async () => {
		const { operations, http } = served();
		const made = (await operations
			.find(({ id }) => id === "Things.createKey")
			?.invoke(
				{ name: "ci", scopes: ["a"] },
				{ principal: { subject: "ana", scopes: ["keys", "a"] } },
			)) as { key: string };
		const jwt = jwtOf({ secret });
		const tools = operationToolsOf(operations);
		const invoke = operations.find(({ id }) => id === "Things.strong")?.invoke;

		const refused = { name: "SecondFactorRequired" };
		await expect(invoke?.({}, { principal: ana })).rejects.toMatchObject(
			refused,
		);
		await expect(invoke?.({}, { principal: factored })).resolves.toEqual({});

		expect(
			await tools.call("things_strong", {}, { principal: ana }),
		).toMatchObject({
			problem: { title: "SecondFactorRequired", status: 403 },
		});
		expect(
			await tools.call("things_strong", {}, { principal: factored }),
		).toEqual({ value: {} });

		const forbidden = { status: 403, title: "SecondFactorRequired" };
		expect(await http(await jwt.sign(ana))).toEqual(forbidden);
		// An API key holds the scope and never a second factor.
		expect(await http(made.key)).toEqual(forbidden);
		expect((await http(await jwt.sign(factored))).status).toBe(200);
	});

	test("the description of a tool and the document say it (#668)", () => {
		const { Things, operations } = served();
		const described = (name: string) =>
			operationToolsOf(operations).tools.find((tool) => tool.name === name)
				?.description;
		expect(described("things_strong")).toContain(
			"Requires an authenticated caller who signed in with a second factor and has the scopes: a.",
		);
		expect(described("things_both")).toContain(
			"Requires an authenticated caller with a verified email who signed in with a second factor.",
		);
		const document = outputOf({
			name: "Docs",
			commands: [Things],
			pipe: [openapi({ info: { title: "x", version: "1" } } as never)],
		}).build() as unknown as {
			paths: Record<
				string,
				{ post: { responses: Record<string, { description: string }> } }
			>;
		};
		const forbidden = (path: string) =>
			document.paths[path]?.post.responses["403"]?.description;
		expect(forbidden("/strong")).toContain("SecondFactorRequired");
		expect(forbidden("/both")).toContain("SecondFactorRequired");
		expect(forbidden("/both")).toContain("EmailNotVerified");
	});

	test("messages refuse it at declaration (#668)", () => {
		const declare = (principal: object) => () => {
			class Receive extends useCaseOf({
				name: "Receive",
				blueprint: Nothing,
				response: Nothing,
				access: { secondFactor: true },
			}) {
				override async execute() {
					return {};
				}
			}
			const Orders = commandOf({
				name: "Orders",
				useCases: { receive: Receive },
			});
			const Deliveries = deliveriesOf();
			applicationOf({
				name: "queued",
				provider: inMemoryProvider(),
				entities: { Delivery },
				repositories: { Deliveries },
				commands: { Orders },
				queues: { orders: { backend: memoryQueue() } },
				delivery: { repository: Deliveries },
				outputs: {
					Incoming: outputOf({
						name: "Incoming",
						commands: [Orders],
						pipe: [
							messages({
								queue: "orders",
								operation: "Orders.receive",
								principal: principal as never,
							}),
						],
					}),
				},
			});
		};
		expect(declare({ subject: "erp" })).toThrow(
			"a message is nobody who typed a code",
		);
		expect(declare({ subject: "erp", secondFactor: true })).toThrow(
			"Expected messages.principal",
		);
	});

	test("losing secondFactor is a weaker access (#668)", () => {
		const scopes = ["a"];
		const strong = { scopes, secondFactor: true };
		expect(accessChangesOf(strong, { scopes })).toEqual([
			{ effect: "weaker", detail: "lost the second factor requirement true" },
		]);
		expect(accessChangesOf({ scopes }, strong)).toEqual([
			{
				effect: "stronger",
				detail: "gained the second factor requirement true",
			},
		]);
	});
});
