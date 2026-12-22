import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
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
