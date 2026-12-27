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

test("a message past the limits of a use case gets the 429 problem (#276)", async () => {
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
	const endpoint = outputOf({
		name: "Live",
		commands: [Shop],
		pipe: [websocket()],
	}).build();
	const buy = (eventId: string) =>
		endpoint.handle({ id: 1, op: "Shop.buy", input: { eventId } });
	expect(await buy("e1")).toMatchObject({ value: { sold: 1 } });
	expect(await buy("e1")).toMatchObject({
		problem: {
			title: "UseCaseLimitReached",
			status: 429,
			code: "limit_reached",
			retryAfter: 60,
		},
	});
	// Another event is another count, and the refused call never ran.
	expect(await buy("e2")).toMatchObject({ value: { sold: 2 } });
});
