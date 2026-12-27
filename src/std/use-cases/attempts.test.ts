import { afterEach, describe, expect, expectTypeOf, test } from "bun:test";
import { compileRoutes, type HttpRequest } from "../../adapters";
import { clientOf } from "../../client";
import {
	Delivery,
	deliveriesOf,
	type LimitCounter,
	memoryCounter,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	configure,
	contractOf,
	entityOf,
	inMemoryProvider,
	openapi,
	outputOf,
	type PasswordHasher,
	repositoryOf,
	resetRuntime,
	StdUseCases,
	UseCaseLimitReached,
	useCaseOf,
	withRuntime,
} from "../../index";
import { manualClock, testApplicationOf } from "../../testing/index";

// #272: a password cannot be guessed at the speed the server answers.

const ctx = StdUseCases.context;
const RIGHT = "Right@1234";
const WRONG = "Wrong@1234";

class User extends entityOf(
	blueprintOf(() => ({})),
	{ name: "User", plugins: (ctx) => [ctx.authenticatable] },
) {}

/** A hasher that is quick, and counts how many passwords were checked. */
function countingHasher() {
	const calls = { verified: 0 };
	const salt = "c29tZXNhbHRzb21lc2FsdA";
	const hashOf = (plain: string) =>
		`$argon2id$v=19$m=65536,t=2,p=1$${salt}$${btoa(plain.padEnd(32, "x")).replace(/=+$/, "")}`;
	const hasher: PasswordHasher = {
		hash: async (plain) => hashOf(plain),
		verify: async (plain, hash) => {
			calls.verified++;
			return hashOf(plain) === hash;
		},
	};
	return { hasher, calls };
}

type By = "email" | "context.address" | ["email", "context.address"];

function build(
	given: {
		readonly by?: By;
		readonly counter?: LimitCounter;
		readonly transaction?: boolean;
	} = {},
) {
	const clock = manualClock("2027-01-01T09:00:00Z");
	const { hasher, calls } = countingHasher();
	const logs: unknown[][] = [];
	const provider = inMemoryProvider();
	const reads = { count: 0 };
	const Users = repositoryOf({
		entity: User,
		actions: ["findByEmail", "create"],
		provider: {
			...provider,
			findOne: (...args: Parameters<typeof provider.findOne>) => {
				reads.count++;
				return provider.findOne(...args);
			},
		},
	});
	const by: By = given.by ?? "email";
	const Auth = commandOf({
		name: "Auth",
		transaction: given.transaction ?? false,
		useCases: (ctx) => ({
			register: ctx.register(Users),
			login: ctx.login(Users, {
				attempts: { max: 3, window: { minutes: 15 }, by },
				route: { method: "post", path: "/login" },
			}),
		}),
	});
	const App = applicationOf({
		name: "attempts",
		entities: { User },
		repositories: { Users },
		commands: { Auth },
		outputs: { Api: outputOf({ name: "Api", commands: [Auth] }) },
		runtime: {
			clock,
			hasher,
			...(given.counter === undefined ? {} : { counter: given.counter }),
		},
		log: {
			level: "debug",
			providers: [{ write: (...entry: unknown[]) => void logs.push(entry) }],
		},
	});
	const Api = App.outputs.Api;
	const [route] = compileRoutes(
		Api.operations.filter(({ name }) => name === "login"),
		{ context: { headers: { address: "x-address" } } },
		{ output: { name: "Api", statuses: {} } },
		{ source: "test" },
	).routes;
	const login = async (
		email: string,
		password: string = WRONG,
		address: string | undefined = "10.0.0.1",
	) => {
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				name === "content-type"
					? "application/json"
					: name === "x-address"
						? address
						: undefined,
			text: () => JSON.stringify({ email, password }),
		};
		const result = await (route as NonNullable<typeof route>).handle(request);
		return { ...result, json: JSON.parse(result.body ?? "null") };
	};
	const register = (email: string) =>
		(App.commands.Auth.run as (...args: unknown[]) => Promise<unknown>)(
			"register",
			{ email, password: RIGHT },
			{ context: { address: "setup" } },
		);
	return { App, Auth, login, register, clock, calls, reads, logs };
}

const statuses = async (
	times: number,
	call: () => Promise<{ readonly status: number }>,
) => {
	const seen: number[] = [];
	for (let time = 0; time < times; time++) seen.push((await call()).status);
	return seen;
};

afterEach(() => resetRuntime());

describe("attempts of login (#272)", () => {
	test("blocks after max, with a 429 problem and Retry-After (#272)", async () => {
		const { login, register, clock } = build();
		await register("ana@example.com");
		expect(await statuses(3, () => login("ana@example.com"))).toEqual([
			401, 401, 401,
		]);
		clock.advance({ minutes: 5 });
		const blocked = await login("ana@example.com", RIGHT);
		expect(blocked.status).toBe(429);
		expect(blocked.headers).toMatchObject({
			"content-type": "application/problem+json",
			"retry-after": "600",
		});
		expect(blocked.json).toEqual({
			type: "urn:afora:exception:UseCaseLimitReached",
			title: "UseCaseLimitReached",
			status: 429,
			detail: "Too many calls: try again later.",
			layer: "use-case",
			code: "too_many_attempts",
			retryAfter: 600,
		});
	});

	test("lets in again after the window, which a blocked attempt does not extend (#272)", async () => {
		const { login, register, clock } = build();
		await register("ana@example.com");
		await statuses(3, () => login("ana@example.com"));
		clock.advance({ minutes: 14 });
		expect((await login("ana@example.com", RIGHT)).status).toBe(429);
		clock.advance({ minutes: 1 });
		expect((await login("ana@example.com", RIGHT)).status).toBe(200);
	});

	test("answers a blocked email alike whether it has an account, without reading it nor checking the password (#272)", async () => {
		const { login, register, calls, reads } = build();
		await register("ana@example.com");
		await statuses(3, () => login("ana@example.com"));
		await statuses(3, () => login("nobody@example.com"));
		calls.verified = 0;
		reads.count = 0;
		const known = await login("ana@example.com", RIGHT);
		const unknown = await login("nobody@example.com", RIGHT);
		expect(known.status).toBe(429);
		expect(unknown).toEqual(known);
		expect(calls.verified).toBe(0);
		expect(reads.count).toBe(0);
	});

	test("counts one email however it is written (#272)", async () => {
		const { login } = build();
		await login("ana@example.com");
		await login(" ANA@example.com");
		await login("Ana@Example.com ");
		expect((await login("ana@example.com")).status).toBe(429);
	});

	test("starts the email again after a success (#272)", async () => {
		const { login, register } = build();
		await register("ana@example.com");
		await statuses(2, () => login("ana@example.com"));
		expect((await login("ana@example.com", RIGHT)).status).toBe(200);
		expect(await statuses(4, () => login("ana@example.com"))).toEqual([
			401, 401, 401, 429,
		]);
	});

	test("does not let more than max pass at once (#272)", async () => {
		const { login, register, calls } = build();
		await register("ana@example.com");
		calls.verified = 0;
		const answers = await Promise.all(
			Array.from({ length: 20 }, () => login("ana@example.com")),
		);
		expect(answers.filter(({ status }) => status === 401)).toHaveLength(3);
		expect(answers.filter(({ status }) => status === 429)).toHaveLength(17);
		expect(calls.verified).toBe(3);
	});

	test("keeps the count of an attempt whose transaction is rolled back (#272)", async () => {
		const { login } = build({ transaction: true });
		expect(await statuses(4, () => login("ana@example.com"))).toEqual([
			401, 401, 401, 429,
		]);
	});

	test("counts by a context key, over any email (#272)", async () => {
		const { login } = build({ by: "context.address" });
		let number = 0;
		const next = () => login(`user${number++}@example.com`);
		expect(await statuses(4, next)).toEqual([401, 401, 401, 429]);
		expect((await login("other@example.com", WRONG, "10.0.0.2")).status).toBe(
			401,
		);
	});

	test("does not start the address again when someone signs in to an account of theirs (#272)", async () => {
		const { login, register } = build({ by: "context.address" });
		await register("mine@example.com");
		const seen: number[] = [];
		for (let round = 0; round < 4; round++) {
			seen.push((await login("ana@example.com")).status);
			seen.push((await login("mine@example.com", RIGHT)).status);
		}
		// After three failures, the right password is refused too.
		expect(seen).toEqual([401, 200, 401, 200, 401, 429, 429, 429]);
	});

	test("counts no success by address: a shared one is not blocked by people who sign in (#272)", async () => {
		const { login, register } = build({ by: "context.address" });
		await register("ana@example.com");
		expect(await statuses(6, () => login("ana@example.com", RIGHT))).toEqual([
			200, 200, 200, 200, 200, 200,
		]);
	});

	test("a blocked address spends no attempt of an email (#272)", async () => {
		const { login, register } = build({ by: ["email", "context.address"] });
		await register("ana@example.com");
		await statuses(3, () => login("bob@example.com"));
		expect(await statuses(5, () => login("ana@example.com"))).toEqual([
			429, 429, 429, 429, 429,
		]);
		expect((await login("ana@example.com", RIGHT, "10.0.0.2")).status).toBe(
			200,
		);
	});

	test("refuses a call that gives no address, instead of counting it with others (#272)", async () => {
		const { login } = build({ by: ["email", "context.address"] });
		for (const address of ["", "  "]) {
			const answer = await login("ana@example.com", WRONG, address);
			expect([answer.status, answer.json.title]).toEqual([
				400,
				"InvalidUseCaseContext",
			]);
		}
	});

	test("counts an email of each tenant on its own (#272)", async () => {
		class Member extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string })),
			{ name: "Member", plugins: (ctx) => [ctx.authenticatable] },
		) {}
		const Members = repositoryOf({
			entity: Member,
			actions: ["findByEmail"],
			provider: inMemoryProvider(),
			scope: { key: "projectId", context: "projectId" },
		});
		const Login = ctx.login(Members, {
			attempts: { max: 1, window: { minutes: 1 }, by: "email" },
		});
		const { hasher } = countingHasher();
		configure({ hasher });
		const failed = (projectId: string) =>
			new Login(
				{ email: "ana@example.com", password: WRONG },
				{ context: { projectId } },
			)
				.execute()
				.catch((error: Error) => error.name);
		expect(await failed("a")).toBe("UseCaseInvalidCredentials");
		expect(await failed("b")).toBe("UseCaseInvalidCredentials");
		expect(await failed("a")).toBe("UseCaseLimitReached");
	});
});

describe("the counter (#272)", () => {
	test("the one of the application is used, with no email in its keys (#272)", async () => {
		const keys: string[] = [];
		const memory = memoryCounter();
		const { login } = build({
			by: ["email", "context.address"],
			counter: {
				add: (key, window) => {
					keys.push(key);
					return memory.add(key, window);
				},
				undo: memory.undo,
				reset: memory.reset,
			},
		});
		await login("ana@example.com");
		expect(keys).toHaveLength(2);
		for (const key of keys) {
			expect(key).toMatch(
				/^attempts:attempts:User\.LoginUser:(email|context\.address):[0-9a-f]{64}$/,
			);
		}
	});

	test("a counter that fails refuses the attempt, without checking the password nor telling why (#272)", async () => {
		const down = async () => {
			throw new Error("connect ECONNREFUSED redis:6379");
		};
		const { login, register, calls } = build({
			counter: { add: down, undo: down, reset: down },
		});
		await register("ana@example.com");
		calls.verified = 0;
		const answer = await login("ana@example.com", RIGHT);
		expect(answer.status).toBe(500);
		expect(answer.body).not.toContain("redis");
		expect(calls.verified).toBe(0);
	});

	test.each([[undefined], [null], [""], ["1"], [false], [[]], [Number.NaN]])(
		"a count that is %p, not a number, refuses the attempt (#272)",
		async (count) => {
			const { login } = build({
				counter: {
					add: () => ({ count }) as never,
					undo: () => undefined,
					reset: () => undefined,
				},
			});
			const answer = await login("ana@example.com");
			expect([answer.status, answer.json.retryAfter]).toEqual([429, 900]);
		},
	);

	test("a sign-in that ends in the next window takes nothing back from it (#272)", async () => {
		const memory = memoryCounter();
		let late = false;
		const built = build({
			by: "context.address",
			counter: {
				...memory,
				undo: (key, resetsAt) => {
					if (late) {
						// The window ended while the password was checked, and someone
						// else opened the next one.
						built.clock.advance({ minutes: 16 });
						memory.add(key, 15 * 60_000);
					}
					return memory.undo(key, resetsAt);
				},
			},
		});
		await built.register("ana@example.com");
		late = true;
		expect((await built.login("ana@example.com", RIGHT)).status).toBe(200);
		expect(await statuses(3, () => built.login("ana@example.com"))).toEqual([
			401, 401, 429,
		]);
	});

	test("a counter that fails after the right password does not refuse it, and is logged (#272)", async () => {
		const memory = memoryCounter();
		const { login, register, logs } = build({
			counter: {
				...memory,
				reset: () => {
					throw new Error("down");
				},
			},
		});
		await register("ana@example.com");
		expect((await login("ana@example.com", RIGHT)).status).toBe(200);
		expect(JSON.stringify(logs)).toContain("attempts-not-settled");
	});

	test("two applications of a process, and a test application, count apart (#272)", async () => {
		const one = build();
		await statuses(3, () => one.login("ana@example.com"));
		expect((await one.login("ana@example.com")).status).toBe(429);
		expect((await build().login("ana@example.com")).status).toBe(401);
		const copy = await testApplicationOf(one.App);
		const failed = await (
			copy.commands.Auth.run as (...args: unknown[]) => Promise<unknown>
		)("login", { email: "ana@example.com", password: WRONG }).catch(
			(error: Error) => error.name,
		);
		expect(failed).toBe("UseCaseInvalidCredentials");
	});

	test("the one of configure comes before the memory of an application, and withRuntime before all (#272)", async () => {
		const used: string[] = [];
		const named = (name: string): LimitCounter => {
			const memory = memoryCounter();
			return {
				...memory,
				add: (key, window) => {
					used.push(name);
					return memory.add(key, window);
				},
			};
		};
		const { login } = build();
		configure({ counter: named("configured") });
		await login("ana@example.com");
		await withRuntime({ counter: named("scoped") }, () =>
			login("ana@example.com"),
		);
		expect(used).toEqual(["configured", "scoped"]);
		expect(() => configure({ counter: named("x") })).not.toThrow();
		expect(() =>
			withRuntime({ counter: { add: () => 1 } as never }, () => 1),
		).toThrow("Expected counter to be an object with add, undo and reset.");
	});
});

describe("a counter that applications share", () => {
	const shared = () => {
		const counter = memoryCounter();
		const appOf = (
			[entityName, name]: readonly [string, string],
			use: "login" | "emailLinkStart",
		) => {
			class Person extends entityOf(
				blueprintOf(() => ({})),
				{ name: entityName, plugins: (ctx) => [ctx.authenticatable] },
			) {}
			class Send extends useCaseOf({
				name: "Send",
				blueprint: blueprintOf((ctx) => ({
					email: ctx.email,
					browser: ctx.string,
					requestedAt: ctx.dateTime,
					expiresAt: ctx.dateTime,
				})),
				response: blueprintOf(() => ({})),
			}) {
				override async execute() {
					return {};
				}
			}
			const People = repositoryOf({
				entity: Person,
				actions: ["findByEmail", "create"],
			});
			const Deliveries = deliveriesOf();
			const attempts = {
				max: 2,
				window: { minutes: 15 },
				by: "email",
			} as const;
			const App = applicationOf({
				name,
				provider: inMemoryProvider(),
				entities: { [entityName]: Person, Delivery },
				repositories: { People, Deliveries },
				useCases: { Send },
				commands: {
					Auth: commandOf({
						name: "Auth",
						useCases: (ctx) => ({
							register: ctx.register(People),
							login: ctx.login(People, { name: "SignIn", attempts }),
							start: ctx.emailLinkStart(People, {
								name: "Start",
								job: "send",
								attempts,
							}),
						}),
					}),
				},
				delivery: { repository: Deliveries },
				jobs: { send: { run: Send } },
				runtime: { counter, hasher: countingHasher().hasher },
			});
			const email = "ana@example.com";
			const ended = (call: Promise<unknown>) =>
				call.then(
					() => "ok",
					(error: Error) => error.name,
				);
			return {
				register: () =>
					ended(App.commands.Auth.run("register", { email, password: RIGHT })),
				attempt: (password: string = WRONG) =>
					ended(
						use === "login"
							? App.commands.Auth.run("login", { email, password })
							: App.commands.Auth.run("start", { email }),
					),
			};
		};
		return appOf;
	};
	const REFUSED = "UseCaseLimitReached";

	for (const [what, one, other] of [
		["name", ["User", "admin"], ["User", "shop"]],
		["entity", ["User", "shop"], ["Customer", "shop"]],
	] as const) {
		test(`SEC-78: logins of another ${what} count apart, and a success in one forgives nothing in the other`, async () => {
			const appOf = shared();
			const first = appOf(one, "login");
			const second = appOf(other, "login");
			expect([await first.register(), await second.register()]).toEqual([
				"ok",
				"ok",
			]);
			await first.attempt();
			await first.attempt();
			expect(await second.attempt(RIGHT)).toBe("ok");
			expect(await first.attempt(RIGHT)).toBe(REFUSED);
		});

		test(`SEC-78: requests for a link of another ${what} count apart`, async () => {
			const appOf = shared();
			const first = appOf(one, "emailLinkStart");
			const second = appOf(other, "emailLinkStart");
			expect([
				await first.attempt(),
				await first.attempt(),
				await first.attempt(),
				await second.attempt(),
			]).toEqual(["ok", "ok", REFUSED, "ok"]);
		});
	}

	test("SEC-78: instances of one application share the count", async () => {
		const appOf = shared();
		const first = appOf(["User", "shop"], "login");
		const second = appOf(["User", "shop"], "login");
		await first.attempt();
		await second.attempt();
		expect(await first.attempt()).toBe(REFUSED);
	});
});

describe("attempts of emailLinkStart (#272, #560)", () => {
	class Reader extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.email })),
		{ name: "Reader", unique: ["email"] },
	) {}
	class Send extends useCaseOf({
		name: "Send",
		blueprint: blueprintOf((ctx) => ({
			email: ctx.email,
			browser: ctx.string,
			requestedAt: ctx.dateTime,
			expiresAt: ctx.dateTime,
		})),
		response: blueprintOf(() => ({})),
	}) {
		override async execute() {
			return {};
		}
	}

	test("limits the requests for a link, by email and by address, and stores no job past it (#272, #560)", async () => {
		const Readers = repositoryOf({ entity: Reader, actions: ["findByEmail"] });
		const Deliveries = deliveriesOf();
		const Door = commandOf({
			name: "Door",
			useCases: (ctx) => ({
				start: ctx.emailLinkStart(Readers, {
					job: "send",
					attempts: {
						max: 2,
						window: { hours: 1 },
						by: ["email", "context.address"],
					},
				}),
			}),
		});
		const App = applicationOf({
			name: "door",
			provider: inMemoryProvider(),
			entities: { Reader, Delivery },
			repositories: { Readers, Deliveries },
			useCases: { Send },
			commands: { Door },
			delivery: { repository: Deliveries },
			jobs: { send: { run: Send } },
		});
		const ask = (email: string, address: string) =>
			App.commands.Door.run("start", { email }, { context: { address } }).then(
				() => "asked",
				(error: Error) => error.name,
			);
		expect([
			await ask("ana@example.com", "a"),
			await ask("ANA@example.com", "b"),
			// By email, from a third address.
			await ask("ana@example.com", "c"),
			await ask("bob@example.com", "c"),
			// By address, for an email not asked for yet.
			await ask("eva@example.com", "c"),
		]).toEqual([
			"asked",
			"asked",
			"UseCaseLimitReached",
			"asked",
			"UseCaseLimitReached",
		]);
		expect(
			await App.repositories.Deliveries.count({
				where: { queue: "default", status: "pending" },
			}),
		).toBe(3);
	});
});

describe("the declaration of attempts (#272)", () => {
	const Users = repositoryOf({ entity: User, actions: ["findByEmail"] });
	const good = { max: 5, window: { minutes: 15 }, by: "email" } as const;

	test.each([
		["not an object", 5, "attempts must be { max, window, by }"],
		["another key", { ...good, per: "email" }, "attempts must be"],
		["no max", { ...good, max: undefined }, "attempts.max"],
		["a max of 0", { ...good, max: 0 }, "attempts.max"],
		["a max that is not whole", { ...good, max: 1.5 }, "attempts.max"],
		["no window", { ...good, window: undefined }, "attempts.window"],
		["an empty window", { ...good, window: {} }, "attempts.window"],
		["a window in text", { ...good, window: "15m" }, "attempts.window"],
		[
			"a window too long",
			{ ...good, window: { days: 367 } },
			"attempts.window",
		],
		["no by", { ...good, by: undefined }, "attempts.by"],
		["an empty by", { ...good, by: [] }, "attempts.by"],
		["a by that is not known", { ...good, by: "address" }, "attempts.by"],
		["a by given twice", { ...good, by: ["email", "email"] }, "attempts.by"],
	])("refuses %s (#272)", (_name, attempts, reason) => {
		expect(() => ctx.login(Users, { attempts } as never)).toThrow(
			reason as string,
		);
	});

	test("types the context key it counts by (#272)", () => {
		const Login = ctx.login(Users, {
			attempts: { ...good, by: ["email", "context.address"] },
		});
		expectTypeOf<
			InstanceType<typeof Login>["context"]["address"]
		>().toEqualTypeOf<string>();
		expect(Object.keys(Login.context?.properties ?? {})).toEqual(["address"]);
		const Plain = ctx.login(Users, { attempts: good });
		expect(Plain.context).toBeUndefined();
	});

	test("changes nothing of a login without it (#272)", () => {
		const Plain = ctx.login(Users, { name: "Plain" });
		expect(Plain.errors.map(({ name }) => name)).toEqual([
			"UseCaseInvalidCredentials",
		]);
		expect(Object.keys(Plain.dependencies)).toEqual(["repository"]);
	});

	test("the document has the 429, its header and its fields (#272)", () => {
		const Door = commandOf({
			name: "Door",
			useCases: { login: ctx.login(Users, { attempts: good }) },
		});
		const document = outputOf({
			name: "Docs",
			commands: [Door],
			pipe: [openapi({ info: { title: "x", version: "1" } })],
		}).build() as never as {
			paths: Record<
				string,
				{ post: { responses: Record<string, Record<string, unknown>> } }
			>;
			components: { schemas: { Problem: { properties: object } } };
		};
		const [path] = Object.values(document.paths);
		expect(path?.post.responses["429"]).toMatchObject({
			description: "Too many calls. Declared: UseCaseLimitReached.",
			headers: { "Retry-After": { schema: { type: "integer" } } },
		});
		expect(document.components.schemas.Problem.properties).toMatchObject({
			code: { type: "string" },
			retryAfter: { type: "integer" },
		});
	});

	test("a client gets the exception, with when to try again (#272)", async () => {
		const Enter = contractOf({
			name: "Enter",
			blueprint: blueprintOf((ctx) => ({ email: ctx.string })),
			response: blueprintOf(() => ({})),
			errors: [UseCaseLimitReached],
			route: { method: "post", path: "/login" },
		});
		const client = clientOf(
			{ Enter },
			{
				transport: {
					send: async () =>
						Response.json(
							{
								type: "urn:afora:exception:UseCaseLimitReached",
								title: "UseCaseLimitReached",
								status: 429,
								code: "too_many_attempts",
								retryAfter: 30,
							},
							{
								status: 429,
								headers: { "content-type": "application/problem+json" },
							},
						),
				},
			},
		);
		const error = await client
			.Enter({ email: "ana@example.com" })
			.catch((error) => error);
		expect(error).toBeInstanceOf(UseCaseLimitReached);
		expect(error.details).toEqual({
			code: "too_many_attempts",
			retryAfter: 30,
		});
	});
});
