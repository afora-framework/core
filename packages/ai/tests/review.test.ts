import { describe, expect, test } from "bun:test";
import {
	type ModelBackend,
	type ModelCallerLimits,
	type ModelService,
	type ModelTools,
	ModelTransportFailed,
	memoryModelBudget,
	modelOf,
	modelTools,
	toolsOf,
} from "@afora/ai";
import { type FakeReply, fakeModel } from "@afora/ai/testing";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";

const ask = {
	model: "fast",
	messages: [{ role: "user", content: "hi" }],
} as const;
const scope = { principal: { subject: "u1", scopes: [] }, context: undefined };
const DAY = { days: 1 } as const;

let ran = 0;
const Empty = blueprintOf(() => ({}));
class ByTenant extends useCaseOf({
	name: "ByTenant",
	blueprint: Empty,
	response: blueprintOf((ctx) => ({ seen: ctx.string })),
	context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
	access: { public: true },
}) {
	override async execute() {
		ran++;
		return { seen: this.context.tenantId };
	}
}
class ByUser extends useCaseOf({
	name: "ByUser",
	blueprint: Empty,
	response: blueprintOf((ctx) => ({ seen: ctx.string })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	access: { public: true },
}) {
	override async execute() {
		return { seen: this.context.userId };
	}
}
const built: ModelTools = outputOf({
	name: "Assistant",
	commands: [
		commandOf({ name: "C", useCases: { tenant: ByTenant, user: ByUser } }),
	],
	pipe: [modelTools({ include: ["C.tenant", "C.user"] })],
}).build() as ModelTools;

const failureOf = (work: Promise<unknown>) =>
	work.then(
		() => undefined,
		(error: Error) => error,
	);

test("each operation gets only the keys of the context it declares (#370)", async () => {
	const tools = toolsOf(built, {
		principal: null,
		context: { tenantId: "t", userId: "u" },
	});
	const results = await Promise.all(tools.map((tool) => tool.run({}, {})));
	expect(results).toEqual([
		{ content: '{"seen":"t"}' },
		{ content: '{"seen":"u"}' },
	]);
});

const toolCalls = (count: number) =>
	Array.from({ length: count }, (_, i) => ({
		id: `c${i}`,
		name: "c_tenant",
		input: {},
	}));
const tools = () =>
	toolsOf(built, { principal: null, context: { tenantId: "t" } });

describe("the calls of tools of one reply (#370)", () => {
	test("32 run", async () => {
		ran = 0;
		const model = fakeModel([{ toolCalls: toolCalls(32) }, { text: "ok" }]);
		await model.generate({ ...ask, tools: tools() });
		expect(ran).toBe(32);
	});

	test.each(["generate", "stream"] as const)(
		"with 33, %s refuses the reply and none runs",
		async (how) => {
			ran = 0;
			const model = fakeModel([{ toolCalls: toolCalls(33) }, { text: "ok" }]);
			const options = { ...ask, tools: tools() };
			const error = await failureOf(
				how === "generate"
					? model.generate(options)
					: model.stream(options).answer,
			);
			expect(error).toBeInstanceOf(ModelTransportFailed);
			expect(
				(error as InstanceType<typeof ModelTransportFailed>).details,
			).toMatchObject({
				code: "too_many_tool_calls",
			});
			expect(ran).toBe(0);
		},
	);
});

describe("the tokens reserved (#370)", () => {
	const limits = (max: number): ModelCallerLimits => ({
		tokens: { max, per: "subject", window: DAY },
	});
	const amounts = async (content: string) => {
		const inner = memoryModelBudget();
		const taken: number[] = [];
		const model = fakeModel([{ text: "ok" }], {
			scope,
			limits: limits(1_000_000),
			budget: {
				reserve: (key, amount, windowMs, max) => {
					taken.push(amount);
					return inner.reserve(key, amount, windowMs, max);
				},
				settle: inner.settle,
			},
		});
		await model.generate({
			model: "fast",
			messages: [{ role: "user", content }],
		});
		return taken[0] as number;
	};

	test("count a character outside Latin-1 as one, the others as a third", async () => {
		const none = await amounts("");
		expect((await amounts("語".repeat(3000))) - none).toBe(3000);
		expect((await amounts("é".repeat(3000))) - none).toBe(1000);
		expect((await amounts("😀".repeat(300))) - none).toBe(300);
	});

	test.each([
		["text", { text: "x" }],
		["tool calls", { toolCalls: toolCalls(1) }],
	])(
		"stay reserved for a reply with %s and no output tokens",
		async (_, given) => {
			const usage = { inputTokens: 0, outputTokens: 0 };
			const model = fakeModel(() => ({ ...given, usage }) as FakeReply, {
				scope,
				limits: limits(1500),
				budget: memoryModelBudget(),
			});
			// The reserve is a little over 1,024: a second one does not fit.
			const call = () =>
				failureOf(
					model.generate({ ...ask, tools: tools(), limits: { turns: 1 } }),
				);
			await call();
			expect((await call())?.name).toBe("ModelLimitReached");
		},
	);
});

test.each([["THE-SECRET-ANSWER"], [7], [null]])(
	"a part of a stream that is %p is an invalid reply that says nothing of it (#370)",
	async (part) => {
		const backend: ModelBackend<number> = {
			request: async () => {
				throw new Error("not asked");
			},
			async *stream() {
				yield part as never;
			},
		};
		const model = modelOf({ name: "p", models: { fast: 1 }, backend });
		const error = await failureOf(model.stream(ask).answer);
		expect(error).toBeInstanceOf(ModelTransportFailed);
		expect(
			(error as InstanceType<typeof ModelTransportFailed>).details,
		).toMatchObject({
			code: "invalid_reply",
		});
		expect(`${error?.message} ${error?.stack} ${error?.cause}`).not.toContain(
			"SECRET",
		);
	},
);

test("a service typed with its aliases refuses a misspelled one, and is described (#370)", () => {
	const Typed = serviceOf<ModelService<"fast" | "careful">>("model");
	const use = (model: ModelService<"fast" | "careful">) => {
		// @ts-expect-error: "fsat" is not an alias
		void model.generate({ model: "fsat", messages: [] });
		// @ts-expect-error: nor here
		model.stream({ model: "fsat", messages: [] });
	};
	expect(use).toBeFunction();
	class Ask extends useCaseOf({
		name: "Ask",
		blueprint: Empty,
		response: Empty,
		dependencies: { model: Typed },
	}) {
		override async execute() {
			return {};
		}
	}
	const app = applicationOf({
		name: "talk",
		useCases: { Ask },
		services: {
			model: () => fakeModel<"fast" | "careful">([]),
		},
	});
	expect(app.describe().services?.model).toBeDefined();
});
