import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { type McpTools, mcpTools } from "../src/index";

test("a tool call past the attempts of login gets the 429 problem, with when to try again (#272)", async () => {
	class User extends entityOf(
		blueprintOf(() => ({})),
		{ name: "User", plugins: (ctx) => [ctx.authenticatable] },
	) {}
	const Users = repositoryOf({
		entity: User,
		actions: ["findByEmail"],
		provider: inMemoryProvider(),
	});
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			login: ctx.login(Users, {
				attempts: { max: 1, window: { minutes: 1 }, by: "email" },
			}),
		}),
	});
	const tools = outputOf({
		name: "Tools",
		commands: [Auth],
		pipe: [mcpTools({ name: "auth", version: "1.0.0" })],
	}).build() as McpTools;
	const call = async () => {
		const result = await tools.call("auth_login", {
			email: "ana@example.com",
			password: "Wrong@1234",
		});
		return {
			isError: result.isError,
			problem: JSON.parse(result.content[0]?.text ?? "null"),
		};
	};
	expect(await call()).toMatchObject({ problem: { status: 401 } });
	expect(await call()).toMatchObject({
		isError: true,
		problem: {
			title: "UseCaseLimitReached",
			status: 429,
			code: "too_many_attempts",
			retryAfter: 60,
		},
	});
});

test("a tool call past the limits of a use case gets the 429 problem (#276)", async () => {
	let ran = 0;
	class Buy extends useCaseOf({
		name: "Buy",
		blueprint: blueprintOf((ctx) => ({ eventId: ctx.text })),
		response: blueprintOf((ctx) => ({ sold: ctx.integer })),
		access: { public: true },
		limits: [{ max: 1, per: "input.eventId", window: { minutes: 1 } }],
	}) {
		override async execute() {
			ran += 1;
			return { sold: ran };
		}
	}
	const Shop = commandOf({ name: "Shop", useCases: { buy: Buy } });
	const tools = outputOf({
		name: "Tools",
		commands: [Shop],
		pipe: [mcpTools({ name: "shop", version: "1.0.0" })],
	}).build() as McpTools;
	const buy = async (eventId: string) => {
		const result = await tools.call("shop_buy", { eventId });
		return {
			isError: result.isError === true,
			answer: JSON.parse(result.content[0]?.text ?? "null"),
		};
	};
	expect(await buy("e1")).toEqual({ isError: false, answer: { sold: 1 } });
	expect(await buy("e1")).toMatchObject({
		isError: true,
		answer: {
			title: "UseCaseLimitReached",
			status: 429,
			code: "limit_reached",
			retryAfter: 60,
		},
	});
	// Another event is another count, and the refused call never ran.
	expect(await buy("e2")).toEqual({ isError: false, answer: { sold: 2 } });
});
