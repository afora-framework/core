import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import {
	InvalidModelDeclaration,
	type ModelBudget,
	type ModelCallerLimits,
	ModelLimitReached,
	ModelRefused,
	type ModelTool,
	ModelTransportFailed,
	memoryModelBudget,
} from "@afora/ai";
import { type FakeReply, type FakeScript, fakeModel } from "@afora/ai/testing";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	Forbidden,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { compileRoutes } from "@afora/core/adapters";

const DAY = { days: 1 } as const;
const ask = {
	model: "fast",
	messages: [{ role: "user", content: "Go." }],
} as const;
const reply: FakeReply = { text: "ok" };
const always = () => reply;

const person = (subject: string, iss?: string) => ({
	subject,
	scopes: [],
	...(iss ? { claims: { iss } } : {}),
});

const calls = (max: number, per: unknown = "subject"): ModelCallerLimits => ({
	calls: { max, per: per as "subject", window: DAY },
});

/** A model of `subject`, sharing `budget` with the others of the test. */
function modelOfCaller(
	budget: ModelBudget,
	limits: ModelCallerLimits,
	subject: string | null = "ada",
	context: unknown = {},
	script: FakeScript<"fast" | "careful"> = always,
) {
	return fakeModel(script, {
		limits,
		budget,
		scope: {
			principal: subject === null ? null : person(subject),
			context,
		},
	});
}

const outcome = (work: Promise<unknown>) =>
	work.then(
		() => "ok",
		(error: Error) => error.name,
	);

/** A budget that keeps what it holds in `held`, by key. */
function spied(inner: ModelBudget = memoryModelBudget()) {
	const held = new Map<string, number>();
	const budget: ModelBudget = {
		async reserve(key, amount, windowMs, max) {
			await Bun.sleep(1);
			const given = await inner.reserve(key, amount, windowMs, max);
			if (given.ok) held.set(key, (held.get(key) ?? 0) + amount);
			return given;
		},
		async settle(key, resetsAt, delta) {
			held.set(key, (held.get(key) ?? 0) + delta);
			await inner.settle(key, resetsAt, delta);
		},
	};
	const total = () => [...held.values()].reduce((sum, one) => sum + one, 0);
	return { budget, held, total };
}

const tokens = (max: number): ModelCallerLimits => ({
	tokens: { max, per: "subject", window: DAY },
});

afterEach(() => {
	setSystemTime();
});

describe("limits per caller", () => {
	test("the key is of who the scope says, and no argument of a call changes it (#370)", async () => {
		const budget = memoryModelBudget();
		const model = modelOfCaller(budget, calls(1));
		await model.generate(ask);
		const other = { ...ask, principal: person("bob"), context: { team: "b" } };
		expect(await outcome(model.generate(other as never))).toBe(
			"ModelLimitReached",
		);
	});

	test("without a principal a call per subject is refused, not shared (#370)", async () => {
		const budget = memoryModelBudget();
		const nobody = modelOfCaller(budget, calls(5), null);
		await expect(nobody.generate(ask)).rejects.toBeInstanceOf(Forbidden);
		await expect(nobody.stream(ask).answer).rejects.toBeInstanceOf(Forbidden);
		expect(nobody.requests).toHaveLength(0);
		for (const context of [undefined, {}, { team: "" }, { team: {} }]) {
			const model = modelOfCaller(
				budget,
				calls(5, "context.team"),
				"ada",
				context,
			);
			await expect(model.generate(ask)).rejects.toBeInstanceOf(Forbidden);
			expect(model.requests).toHaveLength(0);
		}
	});

	test("one caller does not spend for another, nor in another tenant (#370)", async () => {
		const budget = memoryModelBudget();
		const per = ["subject", "context.team"];
		const of = (subject: string, team: string) =>
			outcome(
				modelOfCaller(budget, calls(1, per), subject, { team }).generate(ask),
			);
		expect(await of("ada", "blue")).toBe("ok");
		expect(await of("ada", "blue")).toBe("ModelLimitReached");
		expect(await of("bob", "blue")).toBe("ok");
		expect(await of("ada", "red")).toBe("ok");
		// The parts of a key cannot be moved from one value to the next.
		expect(await of("a:b", "c")).toBe("ok");
		expect(await of("a", "b:c")).toBe("ok");
		expect(await of('a","b', "c")).toBe("ok");
		expect(await of("a", 'b","c')).toBe("ok");
		const issuer = (iss: string) =>
			outcome(
				fakeModel(always, {
					budget,
					limits: calls(1),
					scope: { principal: person("eve", iss), context: {} },
				}).generate(ask),
			);
		expect([await issuer("a"), await issuer("b"), await issuer("a")]).toEqual([
			"ok",
			"ok",
			"ModelLimitReached",
		]);
	});

	test("a key holds no value of the caller (#370)", async () => {
		const { budget, held } = spied();
		await modelOfCaller(budget, calls(1), "marked-subject").generate(ask);
		expect([...held.keys()].join()).not.toContain("marked-subject");
	});

	test.each([
		["one instance of the default", () => undefined],
		["a budget shared by two models", () => spied().budget],
	])(
		"50 calls at once against 10 reach the backend 10 times: %s (#370)",
		async (_, make) => {
			const budget = make();
			const models = [0, 1].map(() =>
				fakeModel(always, {
					limits: calls(10),
					...(budget ? { budget } : {}),
					scope: { principal: person("crowd"), context: {} },
				}),
			);
			const results = await Promise.all(
				Array.from({ length: 50 }, (_, at) =>
					outcome((models[at % 2] as (typeof models)[number]).generate(ask)),
				),
			);
			expect(results.filter((one) => one === "ok")).toHaveLength(10);
			expect(
				models.reduce((sum, model) => sum + model.requests.length, 0),
			).toBe(10);
		},
	);

	test("every request counts, retries and turns included (#370)", async () => {
		const lookup: ModelTool = {
			name: "lookup",
			description: "Looks up.",
			inputSchema: { type: "object" },
			run: async () => ({ content: "" }),
		};
		const asks: FakeReply = {
			toolCalls: [{ id: "c", name: "lookup", input: {} }],
		};
		const output = blueprintOf((ctx) => ({ city: ctx.string }));
		for (const [script, options] of [
			[[asks, asks, asks], { tools: [lookup] }],
			[[{ output: {} }, { output: {} }, { output: {} }], { output }],
		] as const) {
			const model = modelOfCaller(
				memoryModelBudget(),
				calls(2),
				"ada",
				{},
				script as readonly FakeReply[],
			);
			const call = model.generate({
				...ask,
				...options,
				limits: { retries: 5 },
			});
			await expect(call).rejects.toBeInstanceOf(ModelLimitReached);
			expect(model.requests).toHaveLength(2);
		}
	});

	test("tokens are reserved before a request and settled after it (#370)", async () => {
		const { budget, total } = spied();
		let during = 0;
		const model = modelOfCaller(budget, tokens(10_000), "ada", {}, () => {
			during = total();
			return { text: "ok", usage: { inputTokens: 40, outputTokens: 2 } };
		});
		await model.generate({ ...ask, limits: { maxTokens: 500 } });
		expect(during).toBeGreaterThan(500);
		expect(during).toBeLessThan(600);
		expect(total()).toBe(42);
	});

	test("an answer that fails gives back what it did not spend (#370)", async () => {
		const usage = { inputTokens: 7, outputTokens: 1 };
		const { budget, total } = spied();
		const refused = modelOfCaller(budget, tokens(10_000), "ada", {}, [
			{ refusal: true, usage },
		]);
		await expect(refused.generate(ask)).rejects.toBeInstanceOf(ModelRefused);
		expect(total()).toBe(8);
	});

	test("what may have been spent stays reserved until the window ends (#370)", async () => {
		const { budget, total } = spied();
		const down = modelOfCaller(budget, tokens(2000), "ada", {}, [
			{ error: new Error("down") },
		]);
		await expect(down.generate(ask)).rejects.toBeInstanceOf(
			ModelTransportFailed,
		);
		const reserved = total();
		expect(reserved).toBeGreaterThan(1024);
		const next = () => modelOfCaller(budget, tokens(2000)).generate(ask);
		await expect(next()).rejects.toBeInstanceOf(ModelLimitReached);
		setSystemTime(Date.now() + 86_400_000);
		await next();
		// A call aborted before its request reserves nothing.
		const before = total();
		const aborted = modelOfCaller(budget, tokens(20_000)).generate({
			...ask,
			signal: AbortSignal.abort(),
		});
		expect(await outcome(aborted)).toBe("ModelAborted");
		expect(total()).toBe(before);
	});

	test("an abort while the budget answers gives the reserve back (#370)", async () => {
		const inner = spied();
		const controller = new AbortController();
		const budget: ModelBudget = {
			...inner.budget,
			async reserve(...args) {
				const given = await inner.budget.reserve(...args);
				controller.abort();
				return given;
			},
		};
		const model = modelOfCaller(budget, tokens(10_000));
		const call = model.generate({ ...ask, signal: controller.signal });
		expect(await outcome(call)).toBe("ModelAborted");
		expect(model.requests).toHaveLength(0);
		expect(inner.total()).toBe(0);
	});

	test("a call refused by one limit spends none of the other (#370)", async () => {
		const { budget, total } = spied();
		const model = modelOfCaller(budget, { ...calls(5), ...tokens(10) });
		await expect(model.generate(ask)).rejects.toBeInstanceOf(ModelLimitReached);
		expect(model.requests).toHaveLength(0);
		expect(total()).toBe(0);
	});

	test("says which limit and when to try again, and nothing else (#370)", async () => {
		setSystemTime(new Date("2027-01-01T00:00:00Z"));
		const model = modelOfCaller(memoryModelBudget(), calls(1), "who");
		await model.generate(ask);
		const error = (await model.generate(ask).catch((thrown) => thrown)) as {
			details: unknown;
		};
		expect(error.details).toEqual({
			limit: "calls",
			resetsAt: Date.now() + 86_400_000,
			retryAfter: 86_400,
		});
	});

	test("a budget that fails or answers nothing refuses the call (#370)", async () => {
		for (const reserve of [
			async () => {
				throw new Error("down");
			},
			async () => undefined as never,
		]) {
			const model = modelOfCaller(
				{ reserve, settle: async () => {} },
				calls(1),
			);
			expect(await outcome(model.generate(ask))).not.toBe("ok");
			expect(model.requests).toHaveLength(0);
		}
	});

	test.each([
		{ calls: { max: 0, per: "subject", window: DAY } },
		{ calls: { max: 1, per: "input.x", window: DAY } },
		{ calls: { max: 1, per: [], window: DAY } },
		{ calls: { max: 1, per: "subject", window: {} } },
		{ calls: { max: 1, per: "subject", window: { weeks: 1 } } },
		{ calls: { max: 1, per: "subject", window: { days: 400 } } },
		{ token: { max: 1, per: "subject", window: DAY } },
		{},
	])(
		"a limit that cannot hold is refused when declared: %p (#370)",
		(limits) => {
			expect(() =>
				fakeModel([], {
					limits: limits as never,
					scope: { principal: null, context: {} },
				}),
			).toThrow(InvalidModelDeclaration);
		},
	);

	test("limits without the scope of the caller are refused when declared (#370)", () => {
		expect(() => fakeModel([], { limits: calls(1) })).toThrow(
			InvalidModelDeclaration,
		);
	});

	test("past it is a 429 with Retry-After over HTTP (#370)", async () => {
		const Model = serviceOf<ReturnType<typeof fakeModel>>("model");
		class Ask extends useCaseOf({
			name: "Ask",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ text: ctx.string })),
			access: { scopes: [] },
			dependencies: { model: Model },
		}) {
			override async execute() {
				return { text: (await this.dependencies.model.generate(ask)).text };
			}
		}
		const Talk = commandOf({ name: "Talk", useCases: { ask: Ask } });
		const budget = memoryModelBudget();
		const app = applicationOf({
			name: "talk",
			commands: { Talk },
			outputs: { Api: outputOf({ name: "Api", commands: [Talk] }) },
			services: {
				model: (scope) =>
					fakeModel(always, { budget, limits: calls(1), scope }),
			},
		});
		const { routes } = compileRoutes(
			app.outputs.Api.operations,
			{},
			{ output: { name: "Api", statuses: {} } },
			{ source: "test", authenticator: () => person("http") },
		);
		const send = () =>
			routes[0]?.handle({
				header: (name: string) =>
					name === "content-type" ? "application/json" : undefined,
				param: () => undefined,
				query: () => ({}),
				text: async () => "{}",
			} as never);
		expect((await send())?.status).toBe(200);
		const refused = await send();
		expect(refused?.status).toBe(429);
		const body = JSON.parse(refused?.body as string);
		expect(body.retryAfter).toBeGreaterThan(86_000);
		expect(refused?.headers["retry-after"]).toBe(String(body.retryAfter));
	});
});
