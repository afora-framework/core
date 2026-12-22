import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { websocket } from "../src/index";

test("a message past the attempts of login gets the 429 problem, with when to try again (#272)", async () => {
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
	const endpoint = outputOf({
		name: "Live",
		commands: [Auth],
		pipe: [websocket()],
	}).build();
	const message = {
		id: 1,
		op: "Auth.login",
		input: { email: "ana@example.com", password: "Wrong@1234" },
	};
	expect(await endpoint.handle(message)).toMatchObject({
		problem: { status: 401 },
	});
	expect(await endpoint.handle(message)).toMatchObject({
		problem: {
			title: "UseCaseLimitReached",
			status: 429,
			code: "too_many_attempts",
			retryAfter: 60,
		},
	});
});
