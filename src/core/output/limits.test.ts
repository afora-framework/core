import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { compileRoutes, type HttpRequest, jwtOf } from "../../adapters";
import {
	type LimitCounter,
	memoryCounter,
	type UseCaseLimit,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	contractOf,
	entityOf,
	enumOf,
	implementationOf,
	inMemoryProvider,
	jsonOf,
	listOf,
	openapi,
	optionalOf,
	outputOf,
	recordOf,
	repositoryOf,
	UseCaseLimitReached,
	useCaseOf,
} from "../../index";
import { manualClock } from "../../testing/index";

// #276: a use case says how many times it may be called, beside `access`.

const known = { scopes: [] } as const;
const DAY = { days: 1 } as const;

function build(
	limits: readonly UseCaseLimit[] | undefined,
	given: {
		readonly access?: object;
		readonly counter?: LimitCounter;
		readonly name?: string;
	} = { access: known },
) {
	const clock = manualClock("2027-01-01T09:00:00Z");
	const ran: unknown[] = [];
	class Buy extends useCaseOf({
		name: "Buy",
		blueprint: blueprintOf((ctx) => ({
			eventId: ctx.text,
			email: ctx.email,
			note: optionalOf(ctx.string),
			secret: ctx.optional.password,
			tags: listOf(ctx.string),
		})),
		context: blueprintOf((ctx) => ({
			address: ctx.string,
			agent: optionalOf(ctx.string),
		})),
		response: blueprintOf((ctx) => ({ sold: ctx.integer })),
		...(given.access === undefined ? {} : { access: given.access }),
		...(limits === undefined ? {} : { limits }),
	}) {
		override async execute() {
			if (this.input.note === "crash") throw new Error("crash");
			ran.push(this.input.eventId);
			return { sold: ran.length };
		}
	}
	const Shop = commandOf({ name: "Shop", useCases: { buy: Buy } });
	const App = applicationOf({
		name: given.name ?? "shop",
		useCases: { Buy },
		commands: { Shop },
		outputs: { Api: outputOf({ name: "Api", commands: [Shop] }) },
		runtime: {
			clock,
			...(given.counter === undefined ? {} : { counter: given.counter }),
		},
	});
	const [operation] = App.outputs.Api.operations;
	const buy = (
		by: {
			readonly subject?: string;
			readonly claims?: Record<string, unknown>;
			readonly input?: object;
			readonly address?: string;
		} = {},
	): Promise<string> =>
		(operation as NonNullable<typeof operation>)
			.invoke(
				{ eventId: "e1", email: "ana@example.com", tags: [], ...by.input },
				{
					principal: {
						subject: by.subject ?? "ana",
						scopes: [],
						...(by.claims ? { claims: by.claims } : {}),
					},
					context: { address: by.address ?? "10.0.0.1" },
				} as never,
			)
			.then(
				() => "sold",
				(error: Error) => error.name,
			);
	return { App, Buy, Shop, operation, buy, ran, clock };
}

const REACHED = "UseCaseLimitReached";

describe("limits of a use case (#276)", () => {
	test("counts per caller, and refuses before the use case runs, until the window ends (#276)", async () => {
		const { buy, ran, clock } = build([
			{ max: 2, per: "subject", window: DAY },
		]);
		expect([await buy(), await buy(), await buy()]).toEqual([
			"sold",
			"sold",
			REACHED,
		]);
		expect(ran).toHaveLength(2);
		expect(await buy({ subject: "bob" })).toBe("sold");
		clock.advance({ days: 1 });
		expect(await buy()).toBe("sold");
	});

	test("two issuers that name two people the same are two callers (#276)", async () => {
		const { buy } = build([{ max: 1, per: "subject", window: DAY }]);
		expect([
			await buy({ claims: { iss: "a" } }),
			await buy({ claims: { iss: "b" } }),
			await buy({ claims: { iss: "a" } }),
		]).toEqual(["sold", "sold", REACHED]);
	});

	test("SEC-78: applications of different names that share a counter count apart", async () => {
		const counter = memoryCounter();
		const limits = [{ max: 1, per: "subject", window: DAY }] as const;
		const shop = build(limits, { access: known, counter });
		const instance = build(limits, { access: known, counter });
		const admin = build(limits, { access: known, counter, name: "admin" });
		expect([
			await shop.buy(),
			await admin.buy(),
			await admin.buy(),
			await instance.buy(),
		]).toEqual(["sold", "sold", REACHED, REACHED]);
	});

	test("SEC-79: jwtOf gives no iss, so issuers count apart once the authenticator puts it in the claims", async () => {
		const callerOf = async (issuer: string) => {
			const jwt = jwtOf({ secret: issuer.repeat(40), issuer });
			return jwt.verify(await jwt.sign({ subject: "1" }));
		};
		const [a, b] = [await callerOf("a"), await callerOf("b")];
		expect(a.claims?.iss).toBeUndefined();
		const alone = build([{ max: 1, per: "subject", window: DAY }]);
		expect([await alone.buy(a), await alone.buy(b)]).toEqual(["sold", REACHED]);
		const told = build([{ max: 1, per: "subject", window: DAY }]);
		const from = (principal: typeof a, iss: string) =>
			told.buy({ ...principal, claims: { ...principal.claims, iss } });
		expect([
			await from(a, "a"),
			await from(b, "b"),
			await from(a, "a"),
		]).toEqual(["sold", "sold", REACHED]);
	});

	test("counts per a claim, a context key and an input key (#276)", async () => {
		const claim = build([{ max: 1, per: "claims.org", window: DAY }]);
		expect([
			await claim.buy({ claims: { org: "x" } }),
			await claim.buy({ claims: { org: "x" }, subject: "bob" }),
			await claim.buy({ claims: { org: "y" } }),
		]).toEqual(["sold", REACHED, "sold"]);
		const context = build([{ max: 1, per: "context.address", window: DAY }]);
		expect([
			await context.buy(),
			await context.buy({ subject: "bob" }),
			await context.buy({ address: "10.0.0.2" }),
		]).toEqual(["sold", REACHED, "sold"]);
		const input = build([{ max: 1, per: "input.eventId", window: DAY }]);
		expect([
			await input.buy(),
			await input.buy({ subject: "bob" }),
			await input.buy({ input: { eventId: "e2" } }),
		]).toEqual(["sold", REACHED, "sold"]);
	});

	test("a list is one count for the values together (#276)", async () => {
		const { buy } = build([
			{ max: 1, per: ["subject", "input.eventId"], window: DAY },
		]);
		expect([
			await buy(),
			await buy({ input: { eventId: "e2" } }),
			await buy({ subject: "bob" }),
			await buy(),
		]).toEqual(["sold", "sold", "sold", REACHED]);
	});

	test("two limits of one key and two windows count apart (#276)", async () => {
		const { buy, clock } = build([
			{ max: 1, per: "subject", window: { minutes: 1 } },
			{ max: 2, per: "subject", window: DAY },
		]);
		const seen = [await buy(), await buy()];
		clock.advance({ minutes: 1 });
		seen.push(await buy());
		clock.advance({ minutes: 1 });
		seen.push(await buy());
		expect(seen).toEqual(["sold", REACHED, "sold", REACHED]);
	});

	test("an input value is counted as the use case acts on it (#276)", async () => {
		const { buy } = build([{ max: 1, per: "input.email", window: DAY }]);
		expect([
			await buy(),
			await buy({ input: { email: " ANA@example.com " } }),
		]).toEqual(["sold", REACHED]);
	});

	test("calls at once cannot pass max (#276)", async () => {
		const { buy } = build([{ max: 3, per: "subject", window: DAY }]);
		const answers = await Promise.all(Array.from({ length: 12 }, () => buy()));
		expect(answers.filter((answer) => answer === "sold")).toHaveLength(3);
	});

	test("a call that fails counts, and one its access refuses does not (#276)", async () => {
		const { buy, operation } = build([
			{ max: 1, per: "context.address", window: DAY },
		]);
		const anonymous = await operation
			?.invoke(
				{ eventId: "e1", email: "ana@example.com", tags: [] },
				{ context: { address: "10.0.0.1" } },
			)
			.catch((error: Error) => error.name);
		expect(anonymous).toBe("Unauthenticated");
		expect(await buy({ input: { note: "crash" } })).toBe("UnexpectedError");
		expect(await buy()).toBe(REACHED);
	});

	test("a key with no value never shares a count: a claim that is missing is a 403 (#276)", async () => {
		const { buy, ran } = build([{ max: 1, per: "claims.org", window: DAY }]);
		for (const claims of [undefined, { org: "" }, { org: " " }, { org: {} }]) {
			expect(await buy(claims ? { claims } : {})).toBe("Forbidden");
		}
		expect(ran).toHaveLength(0);
		const blank = build([{ max: 1, per: "context.address", window: DAY }]);
		expect(await blank.buy({ address: "" })).toBe("Forbidden");
	});

	test("a value its field refuses is the 400 of the use case, and counts nothing (#276)", async () => {
		const added: string[] = [];
		const memory = memoryCounter();
		const { buy } = build(
			[
				{ max: 5, per: "subject", window: DAY },
				{ max: 5, per: "input.email", window: DAY },
			],
			{
				access: known,
				counter: {
					...memory,
					add: (key, window) => {
						added.push(key);
						return memory.add(key, window);
					},
				},
			},
		);
		expect(await buy({ input: { email: "nope" } })).toBe("InvalidUseCaseInput");
		expect(added).toEqual([]);
		await buy();
		expect(added).toHaveLength(2);
		// What is counted is told by its digest only.
		expect(added[0]).toMatch(/^limits:shop:Shop\.buy:subject:[0-9a-f]{64}$/);
		expect(added[1]).toMatch(
			/^limits:shop:Shop\.buy:input\.email:[0-9a-f]{64}$/,
		);
	});

	test("a counter that fails refuses the call (#276)", async () => {
		const down = () => {
			throw new TypeError("down");
		};
		const { buy, ran } = build([{ max: 5, per: "subject", window: DAY }], {
			access: known,
			counter: { add: down, undo: down, reset: down },
		});
		expect(await buy()).toBe("TypeError");
		expect(ran).toHaveLength(0);
	});

	test("a counter that fails is logged, and the caller is not told why (#276)", async () => {
		const down = () => {
			throw new Error("connect ECONNREFUSED redis:6379");
		};
		const logs: unknown[] = [];
		const { Buy } = build([{ max: 5, per: "context.address", window: DAY }], {
			access: { public: true },
		});
		const Shop = commandOf({ name: "Shop", useCases: { buy: Buy } });
		const App = applicationOf({
			name: "shop",
			useCases: { Buy },
			commands: { Shop },
			outputs: { Api: outputOf({ name: "Api", commands: [Shop] }) },
			runtime: { counter: { add: down, undo: down, reset: down } },
			log: {
				providers: [{ write: (entry: unknown) => void logs.push(entry) }],
			},
		});
		await expect(
			App.outputs.Api.operations[0]?.invoke(
				{ eventId: "e1", email: "ana@example.com", tags: [] },
				{ context: { address: "a" } } as never,
			),
		).rejects.toThrow();
		expect(logs).toEqual([
			expect.objectContaining({ level: "error", event: "limit-not-counted" }),
		]);
		expect(JSON.stringify(logs)).toContain("ECONNREFUSED");
	});

	test("a call one limit refuses spends none of the others (#276)", async () => {
		const day = { max: 3, per: "subject", window: DAY } as const;
		const minute = { max: 1, per: "subject", window: { minutes: 1 } } as const;
		const { buy, clock } = build([day, minute]);
		expect([await buy(), await buy(), await buy(), await buy()]).toEqual([
			"sold",
			REACHED,
			REACHED,
			REACHED,
		]);
		clock.advance({ minutes: 2 });
		expect(await buy()).toBe("sold");
		clock.advance({ minutes: 2 });
		expect(await buy()).toBe("sold");
		clock.advance({ minutes: 2 });
		expect(await buy()).toBe(REACHED);
	});

	test("a count that cannot be taken back does not change the answer (#276)", async () => {
		const { buy } = build(
			[
				{ max: 3, per: "subject", window: DAY },
				{ max: 1, per: "subject", window: { minutes: 1 } },
			],
			{
				access: known,
				counter: {
					...memoryCounter(),
					undo: () => {
						throw new Error("down");
					},
				},
			},
		);
		expect([await buy(), await buy()]).toEqual(["sold", REACHED]);
	});

	test("an input that is a record is counted as any other (#276)", async () => {
		class Order extends recordOf(
			blueprintOf((ctx) => ({
				eventId: ctx.text,
				email: ctx.email,
				tags: listOf(ctx.string),
			})),
		) {}
		const { buy, operation } = build([
			{ max: 1, per: "input.eventId", window: DAY },
		]);
		const input = new Order({
			eventId: "e1",
			email: "ana@example.com",
			tags: [],
		});
		const order = () =>
			(operation as NonNullable<typeof operation>).invoke(input, {
				principal: { subject: "ana", scopes: [] },
				context: { address: "a" },
			} as never);
		await order();
		await expect(order()).rejects.toBeInstanceOf(UseCaseLimitReached);
		expect(await buy()).toBe(REACHED);
	});

	test("a class may have a static limits of its own (#276)", async () => {
		const blueprint = blueprintOf((ctx) => ({ eventId: ctx.text }));
		const response = blueprintOf((ctx) => ({ ok: ctx.boolean }));
		class Plain extends useCaseOf({ name: "Plain", blueprint, response }) {
			static readonly limits = { rows: 100 };
			override async execute() {
				return { ok: Plain.limits.rows === 100 };
			}
		}
		class Limited extends useCaseOf({
			name: "Limited",
			blueprint,
			response,
			limits: [{ max: 1, per: "input.eventId", window: DAY }],
		}) {
			static readonly limits = 7;
			override async execute() {
				return { ok: Limited.limits === 7 };
			}
		}
		const Shop = commandOf({
			name: "Shop",
			useCases: { plain: Plain, limited: Limited },
		});
		const { operations } = outputOf({ name: "Api", commands: [Shop] });
		const of = (name: string) =>
			operations.find((operation) => operation.name === name) as NonNullable<
				(typeof operations)[number]
			>;
		expect(of("plain").limits).toBeUndefined();
		expect(of("limited").limits).toHaveLength(1);
		const call = (name: string) => of(name).invoke({ eventId: "e1" } as never);
		await call("plain");
		await call("plain");
		await call("limited");
		await expect(call("limited")).rejects.toBeInstanceOf(UseCaseLimitReached);
	});

	test("a call in process is trusted, as it is for access (#276)", async () => {
		const { App } = build([{ max: 1, per: "subject", window: DAY }]);
		const call = () =>
			App.commands.Shop.run(
				"buy",
				{ eventId: "e1", email: "ana@example.com", tags: [] },
				{ context: { address: "a" } },
			);
		await call();
		expect(await call()).toEqual({ sold: 2 });
	});

	test("over HTTP it is a 429 problem with Retry-After, and in the document (#276)", async () => {
		const { App } = build(
			[{ max: 1, per: "context.address", window: { minutes: 1 } }],
			{ access: { public: true } },
		);
		const Api = App.outputs.Api;
		const [route] = compileRoutes(
			Api.operations,
			{ context: { headers: { address: "x-address" } } },
			{ output: { name: "Api", statuses: {} } },
			{ source: "test" },
		).routes;
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				({ "content-type": "application/json", "x-address": "a" })[name],
			text: () =>
				JSON.stringify({ eventId: "e1", email: "ana@example.com", tags: [] }),
		};
		expect((await route?.handle(request))?.status).toBe(200);
		const blocked = await route?.handle(request);
		expect(blocked?.status).toBe(429);
		expect(blocked?.headers).toMatchObject({ "retry-after": "60" });
		expect(JSON.parse(blocked?.body ?? "null")).toMatchObject({
			title: REACHED,
			code: "limit_reached",
			retryAfter: 60,
		});
		const document = JSON.stringify(
			Api.pipe(openapi({ info: { title: "x", version: "1" } })),
		);
		expect(document).toContain("Declared: UseCaseLimitReached.");
		expect(document).toContain('"Retry-After"');
	});

	test("the document lists the 403 of a blank value, for a public operation too (#276)", () => {
		const statuses = (per: UseCaseLimit["per"], access: object) => {
			const { App } = build([{ max: 1, per, window: DAY }], { access });
			const document = App.outputs.Api.pipe(
				openapi({ info: { title: "x", version: "1" } }),
			);
			const [path] = Object.values(document.paths) as {
				post: { responses: object };
			}[];
			return Object.keys(path?.post.responses ?? {});
		};
		const open = { public: true };
		for (const [per, access, listed] of [
			["input.eventId", open, true],
			["context.address", open, true],
			["context.address", known, true],
			[["subject", "input.email"], known, true],
			["claims.org", known, true],
			["subject", known, false],
		] as const) {
			expect([per, statuses(per, access).includes("403")]).toEqual([
				per,
				listed,
			]);
		}
	});

	test("the operation and describe say it, the errors of the use case stay as declared (#276)", () => {
		const limits = [{ max: 1, per: "subject", window: DAY }] as const;
		const { App, Buy, operation } = build(limits);
		expect(operation?.limits).toEqual(limits);
		expect(operation?.errors).toEqual([UseCaseLimitReached]);
		expect(Buy.errors).toEqual([]);
		expect(App.describe().useCases.Buy?.limits).toEqual(limits);
		expect(build(undefined).operation).not.toHaveProperty("limits");
	});

	test("a standard use case and the implementation of a contract take it (#276)", async () => {
		class Post extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text })),
			{ name: "Post" },
		) {}
		const Posts = repositoryOf({
			entity: Post,
			actions: ["create"],
			provider: inMemoryProvider(),
		});
		const Ping = contractOf({
			name: "Ping",
			blueprint: blueprintOf((ctx) => ({ host: ctx.text })),
			response: blueprintOf(() => ({})),
		});
		class DoPing extends implementationOf(Ping, {
			limits: [{ max: 1, per: "input.host", window: DAY }],
		}) {
			override async execute() {
				return {};
			}
		}
		const Blog = commandOf({
			name: "Blog",
			useCases: (ctx) => ({
				add: ctx.create(Posts, {
					limits: [{ max: 1, per: "input.title", window: DAY }],
				}),
				ping: DoPing,
			}),
		});
		const { operations } = outputOf({ name: "Api", commands: [Blog] });
		for (const [at, input] of [{ title: "a" }, { host: "a" }].entries()) {
			const call = () =>
				operations[at]?.invoke(input).then(
					() => "done",
					(error: Error) => error.name,
				);
			expect([await call(), await call()]).toEqual(["done", REACHED]);
		}
	});
});

describe("the declaration of limits (#276)", () => {
	const one = { max: 1, per: "subject", window: DAY } as const;

	test.each([
		["no list", {}, "a list of { max, per, window }"],
		["an empty list", [], "a list of { max, per, window }"],
		["another key", [{ ...one, by: "subject" }], "each of limits"],
		["a max of 0", [{ ...one, max: 0 }], "the max of limits"],
		["a window in text", [{ ...one, window: "1d" }], "the window of limits"],
		["an unknown per", [{ ...one, per: "address" }], "the per of limits"],
		["an empty per", [{ ...one, per: [] }], "the per of limits"],
		["an input key there is not", [{ ...one, per: "input.x" }], "scalar key"],
		[
			"an input key that is no scalar",
			[{ ...one, per: "input.tags" }],
			"scalar",
		],
		[
			"an input key that may be absent",
			[{ ...one, per: "input.note" }],
			"may be absent",
		],
		["the same twice", [one, { ...one, max: 2 }], "count the same"],
	])("refuses %s (#276)", (_name, limits, reason) => {
		expect(() => build(limits as never)).toThrow(reason as string);
	});

	test("refuses a sensitive key (#276)", () => {
		expect(() =>
			useCaseOf({
				name: "X",
				blueprint: blueprintOf((ctx) => ({ code: ctx.password })),
				response: blueprintOf(() => ({})),
				limits: [{ ...one, per: "input.code" }],
			}),
		).toThrow("sensitive");
	});

	test("refuses a key that takes any JSON (#276)", () => {
		const declare = (key: "any" | "shape" | "level" | "amount") => () =>
			useCaseOf({
				name: "X",
				blueprint: blueprintOf((ctx) => ({
					any: ctx.json,
					shape: jsonOf({
						schema: Type.Union([Type.String(), Type.Object({})]),
					}),
					level: enumOf(["low", "high"]),
					amount: ctx.number,
				})),
				response: blueprintOf(() => ({})),
				limits: [{ ...one, per: `input.${key}` }],
			});
		expect(declare("any")).toThrow("scalar key");
		expect(declare("shape")).toThrow("scalar key");
		expect(declare("level")).not.toThrow();
		expect(declare("amount")).not.toThrow();
	});

	test("counts per every scalar property of Std (#276)", () => {
		for (const key of [
			"id",
			"slug",
			"email",
			"phone",
			"url",
			"ip",
			"string",
			"text",
			"number",
			"integer",
			"boolean",
			"date",
			"dateTime",
		] as const) {
			expect(() =>
				useCaseOf({
					name: "X",
					blueprint: blueprintOf((ctx) => ({ key: ctx[key] })),
					response: blueprintOf(() => ({})),
					limits: [{ ...one, per: "input.key" }],
				}),
			).not.toThrow();
		}
	});

	test("refuses to count per the caller of an operation that asks for none (#276)", () => {
		expect(() => build([one], { access: { public: true } })).toThrow(
			"access.public",
		);
		expect(() => build([one], {})).toThrow("needs an access");
	});

	test("refuses a context key that is not there, or may be absent (#276)", () => {
		expect(() => build([{ ...one, per: "context.x" }])).toThrow("scalar key");
		expect(() => build([{ ...one, per: "context.agent" }])).toThrow(
			"may be absent",
		);
	});
});
