import { describe, expect, test } from "bun:test";
import { compileRoutes, contractsDocumentOf, statusOf } from "../../adapters";
import { clientOf } from "../../client";
import {
	IdempotencyKey,
	IdempotencyKeyInUse,
	IdempotencyKeyReused,
	InvalidIdempotencyKey,
	idempotencyKeysOf,
} from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	contractOf,
	entityOf,
	InvalidApplicationDeclaration,
	InvalidClientDeclaration,
	InvalidCommandDeclaration,
	InvalidOutputStage,
	InvalidUseCaseDeclaration,
	implementationOf,
	inMemoryProvider,
	listOf,
	openapi,
	outputOf,
	recordOf,
	repositoryOf,
	StdUseCases,
	transformOf,
	useCaseOf,
	withStatus,
} from "../../index";
import { testApplicationOf } from "../../testing";
import type { OperationDescriptor } from "./types/output.interface";

const KEY = "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f";

class Order extends entityOf(
	blueprintOf((ctx) => ({
		item: ctx.string,
		pin: ctx.string,
		shop: ctx.string,
	})),
	{ name: "Order", sensitive: ["pin"], change: ["item"] },
) {}
const Text = blueprintOf((ctx) => ({ item: ctx.string }));

type Settings = Partial<Parameters<typeof applicationOf>[0]>;

/** An application with an `idempotent` operation, and how often it ran. */
function shopOf(
	settings: {
		readonly idempotency?: object | false;
		readonly transaction?: boolean;
		readonly scoped?: boolean;
		readonly context?: boolean;
		readonly status?: number;
		readonly pipe?: readonly unknown[];
		readonly application?: Settings;
	} = {},
) {
	const Orders = repositoryOf({
		entity: Order,
		actions: ["create", "findMany", "count"],
		...(settings.scoped ? { scope: { key: "shop", context: "shop" } } : {}),
	} as never) as never as ReturnType<typeof ordersOf>;
	const IdempotencyKeys = idempotencyKeysOf();
	let runs = 0;
	class Place extends useCaseOf({
		name: "Place",
		blueprint: Text,
		response: blueprintOf((ctx) => ({ order: Order, run: ctx.integer })),
		...(settings.context || settings.scoped
			? { context: blueprintOf((ctx) => ({ shop: ctx.string })) }
			: {}),
		...(settings.status === undefined
			? {}
			: {
					route: {
						method: "post",
						path: "/orders",
						statuses: [settings.status],
					},
				}),
		dependencies: { Orders },
		idempotent: true,
	}) {
		override async execute() {
			runs++;
			const order = new Order({
				item: this.input.item,
				pin: "1234",
				shop: (this.context as { shop?: string } | undefined)?.shop ?? "none",
			});
			await this.dependencies.Orders.create(order);
			const answer = { order, run: runs };
			return settings.status === undefined
				? answer
				: withStatus(settings.status, answer);
		}
	}
	const Shop = commandOf({
		name: "Shop",
		useCases: { place: Place },
		...(settings.transaction ? { transaction: true } : {}),
	});
	const Api = outputOf({
		name: "Api",
		commands: [Shop],
		pipe: settings.pipe as never,
	});
	const idempotency =
		settings.idempotency === false
			? {}
			: {
					idempotency: {
						repository: IdempotencyKeys,
						...settings.idempotency,
					},
				};
	const declare = () =>
		applicationOf({
			name: "shop",
			entities: { Order, IdempotencyKey },
			repositories: { Orders, IdempotencyKeys },
			useCases: { Place },
			commands: { Shop },
			outputs: { Api },
			...idempotency,
			...settings.application,
		} as never) as unknown as Application;
	return {
		declare,
		Shop,
		Api,
		Place,
		Orders,
		IdempotencyKeys,
		runs: () => runs,
	};
}
const ordersOf = () =>
	repositoryOf({ entity: Order, actions: ["create", "findMany", "count"] });

interface Application {
	readonly outputs: {
		readonly Api: { readonly operations: readonly OperationDescriptor[] };
	};
	readonly repositories: {
		readonly Orders: { count(): Promise<number> };
		readonly IdempotencyKeys: {
			findById(id: string): Promise<unknown>;
			count(): Promise<number>;
		};
	};
	describe(): {
		readonly idempotency?: object;
		readonly useCases: Readonly<Record<string, { idempotent?: true }>>;
	};
	with(settings: object): unknown;
}
const placeOf = (app: Application) =>
	app.outputs.Api.operations[0] as OperationDescriptor;

async function caught(run: () => unknown): Promise<unknown> {
	try {
		await run();
	} catch (error) {
		return error;
	}
	throw new Error("Expected it to fail.");
}
const reasonOf = async (run: () => unknown) =>
	JSON.stringify(
		((await caught(run)) as { readonly details?: unknown }).details,
	);

describe("the key of a call", () => {
	test("has a bounded length and shape, and a longer one when nobody is authenticated (#371)", async () => {
		const shop = shopOf();
		const place = placeOf(shop.declare());
		const ana = { subject: "ana", scopes: [] };
		for (const key of ["", "a".repeat(256), "with space", "é", "a\nb"]) {
			expect(
				await caught(() =>
					place.invoke(
						{ item: "tea" },
						{ idempotencyKey: key, principal: ana },
					),
				),
			).toBeInstanceOf(InvalidIdempotencyKey);
		}
		expect(
			await caught(() =>
				place.invoke({ item: "tea" }, { idempotencyKey: "short" }),
			),
		).toBeInstanceOf(InvalidIdempotencyKey);
		expect(shop.runs()).toBe(0);
		await place.invoke(
			{ item: "tea" },
			{ idempotencyKey: "short", principal: ana },
		);
		await place.invoke(
			{ item: "tea" },
			{ idempotencyKey: "a".repeat(255), principal: ana },
		);
		expect(shop.runs()).toBe(2);
		expect([
			statusOf(
				new InvalidIdempotencyKey({ source: "a", details: { reason: "r" } }),
			),
			statusOf(new IdempotencyKeyReused({ source: "a" })),
			statusOf(new IdempotencyKeyInUse({ source: "a" })),
		]).toEqual([400, 422, 409]);
	});

	test("belongs to the tenant: another one has its own answer (#371)", async () => {
		const shop = shopOf({ scoped: true });
		const place = placeOf(shop.declare());
		const call = (name: string, item = "tea") =>
			place.invoke(
				{ item },
				{ idempotencyKey: KEY, context: { shop: name } },
			) as Promise<{ readonly run: number }>;
		expect((await call("a")).run).toBe(1);
		expect((await call("b")).run).toBe(2);
		expect((await call("a")).run).toBe(1);
		expect(await caught(() => call("b", "coffee"))).toBeInstanceOf(
			IdempotencyKeyReused,
		);
	});

	test("with another context that is no tenant is refused, never answered (#371)", async () => {
		const shop = shopOf({ context: true });
		const place = placeOf(shop.declare());
		const call = (name: string) =>
			place.invoke(
				{ item: "tea" },
				{ idempotencyKey: KEY, context: { shop: name } },
			);
		await call("a");
		expect(await caught(() => call("b"))).toBeInstanceOf(IdempotencyKeyReused);
		expect(shop.runs()).toBe(1);
	});

	test("is stored as a digest, with the answer masked (#371)", async () => {
		const provider = inMemoryProvider();
		const shop = shopOf({ application: { provider } });
		const app = shop.declare();
		await placeOf(app).invoke({ item: "green tea" }, { idempotencyKey: KEY });
		const rows = await repositoryOf({
			entity: IdempotencyKey,
			actions: ["findMany"],
			provider,
		}).findMany();
		const stored = JSON.stringify(rows);
		expect(rows).toHaveLength(1);
		expect(stored).not.toContain(KEY);
		expect(stored).not.toContain("1234");
		expect(stored).toContain("********");
	});

	test("an invalid input keeps its 400 and takes no key (#371)", async () => {
		const shop = shopOf();
		const app = shop.declare();
		const place = placeOf(app);
		const error = await caught(() =>
			place.invoke({ item: 1 }, { idempotencyKey: KEY }),
		);
		expect(statusOf(error)).toBe(400);
		await place.invoke({ item: "tea" }, { idempotencyKey: KEY });
		expect(shop.runs()).toBe(1);
	});

	test("the order of the keys of the input does not matter, a key left out does (#371)", async () => {
		let runs = 0;
		const Line = recordOf(
			blueprintOf((ctx) => ({ name: ctx.string, amount: ctx.integer })),
		);
		class Lines extends useCaseOf({
			name: "Lines",
			blueprint: blueprintOf((ctx) => ({
				note: ctx.optional.string,
				lines: listOf(Line),
			})),
			response: blueprintOf((ctx) => ({ run: ctx.integer })),
			idempotent: true,
		}) {
			override async execute() {
				return { run: ++runs };
			}
		}
		const Shop = commandOf({ name: "Shop", useCases: { place: Lines } });
		const IdempotencyKeys = idempotencyKeysOf();
		const app = applicationOf({
			name: "lines",
			records: { Line },
			entities: { IdempotencyKey },
			repositories: { IdempotencyKeys },
			useCases: { Lines },
			commands: { Shop },
			outputs: { Api: outputOf({ name: "Api", commands: [Shop] }) },
			idempotency: { repository: IdempotencyKeys },
		});
		const [place] = app.outputs.Api.operations;
		const call = (input: unknown) =>
			(place as OperationDescriptor).invoke(input, { idempotencyKey: KEY });
		await call({ note: "a", lines: [{ name: "tea", amount: 1 }] });
		await call({ lines: [{ amount: 1, name: "tea" }], note: "a" });
		expect(runs).toBe(1);
		expect(
			await caught(() => call({ lines: [{ amount: 1, name: "tea" }] })),
		).toBeInstanceOf(IdempotencyKeyReused);
		expect(
			await caught(() =>
				call({ note: "a", lines: [{ amount: 2, name: "tea" }] }),
			),
		).toBeInstanceOf(IdempotencyKeyReused);
	});
});

describe("the stored answer", () => {
	const routesOf = (app: Application, name = "Api") =>
		compileRoutes(
			app.outputs.Api.operations,
			{},
			{ output: { name, statuses: {} } },
			{ source: "test" },
		).routes;
	const request = (body: unknown, headers: Record<string, string>) =>
		({
			header: (name: string) =>
				({ "content-type": "application/json", ...headers })[name],
			param: () => undefined,
			query: () => ({}),
			text: async () => JSON.stringify(body),
		}) as never;

	test("keeps the status the use case chose, over HTTP (#371)", async () => {
		const shop = shopOf({ status: 202 });
		const [route] = routesOf(shop.declare());
		const call = (item: string, headers: Record<string, string>) =>
			route?.handle(request({ item }, headers));
		const first = await call("tea", { "idempotency-key": KEY });
		const second = await call("tea", { "idempotency-key": KEY });
		expect(first?.status).toBe(202);
		expect([second?.status, second?.body]).toEqual([
			first?.status,
			first?.body as string,
		]);
		expect((await call("coffee", { "idempotency-key": KEY }))?.status).toBe(
			422,
		);
		expect((await call("tea", { "idempotency-key": "short" }))?.status).toBe(
			400,
		);
		await call("tea", {});
		expect(shop.runs()).toBe(2);
	});

	test("goes through the transforms of the output, like the first (#371)", async () => {
		const copy = transformOf({
			name: "copy",
			apply: (operation) => ({
				...operation,
				invoke: async (input, options) => ({
					...((await operation.invoke(input, options)) as object),
				}),
			}),
		});
		const shop = shopOf({ pipe: [copy()] });
		const [route] = routesOf(shop.declare());
		const call = () =>
			route?.handle(request({ item: "tea" }, { "idempotency-key": KEY }));
		const first = await call();
		const second = await call();
		expect(first?.status).toBe(200);
		expect(second?.body).toEqual(first?.body as string);
		expect(String(second?.body)).not.toContain("1234");
		expect(shop.runs()).toBe(1);
	});
});

describe("what an output says of an idempotent operation", () => {
	test("OpenAPI, the served contracts and describe (#371)", () => {
		const shop = shopOf({
			pipe: [openapi({ info: { title: "Shop", version: "1" } } as never)],
			idempotency: { retention: { hours: 2 } },
		});
		const app = shop.declare();
		const document = (
			app.outputs.Api as unknown as { build(): unknown }
		).build() as {
			readonly paths: Record<
				string,
				Record<string, { parameters: { name: string }[]; responses: object }>
			>;
		};
		const operation = Object.values(Object.values(document.paths)[0] ?? {})[0];
		expect(operation?.parameters).toContainEqual(
			expect.objectContaining({
				name: "Idempotency-Key",
				in: "header",
				required: false,
			}),
		);
		expect(Object.keys(operation?.responses ?? {})).toEqual(
			expect.arrayContaining(["409", "422"]),
		);
		expect(app.describe().idempotency).toEqual({
			from: "shop",
			repository: "IdempotencyKeys",
			retention: { hours: 2 },
		});
		expect(app.describe().useCases.Place?.idempotent).toBe(true);
		const contracts = contractsDocumentOf(app.outputs.Api.operations, {
			contracts: {},
		});
		expect(JSON.stringify(contracts)).toContain('"idempotent":true');
	});
});

describe("where the keys are kept", () => {
	const declared = async (settings: Parameters<typeof shopOf>[0]) =>
		(await caught(() => shopOf(settings).declare())) as Error & {
			readonly details: { readonly reason: string };
		};

	test("an idempotent operation without idempotency is refused (#371)", async () => {
		const error = await declared({ idempotency: false });
		expect(error).toBeInstanceOf(InvalidCommandDeclaration);
		expect(error.details.reason).toContain("Shop.place is idempotent");
		// An output no application bound has nowhere to keep them.
		const [place] = shopOf().Api.operations;
		expect(
			await caught(() =>
				(place as OperationDescriptor).invoke(
					{ item: "tea" },
					{ idempotencyKey: KEY },
				),
			),
		).toBeInstanceOf(InvalidOutputStage);
	});

	test("a repository of another shape, with a scope or not registered is refused (#371)", async () => {
		expect(await declared({ idempotency: { repository: {} } })).toBeInstanceOf(
			InvalidApplicationDeclaration,
		);
		expect(
			(await declared({ idempotency: { repository: idempotencyKeysOf() } }))
				.name,
		).toBe("UnregisteredApplicationReference");
		const { Orders } = shopOf();
		const scoped = repositoryOf({
			entity: IdempotencyKey,
			actions: ["findMany", "create", "update"],
			scope: { key: "operation", context: "shop" },
		});
		for (const [repository, reason] of [
			[Orders, "not versioned"],
			[scoped, "has a scope"],
			[
				repositoryOf({ entity: IdempotencyKey, actions: ["create"] }),
				"it has no findMany, update",
			],
		] as const) {
			const error = await caught(() =>
				applicationOf({
					name: "shop",
					entities: { Order, IdempotencyKey },
					repositories: { Keys: repository },
					idempotency: { repository },
				} as never),
			);
			expect(
				(error as typeof error & { details: { reason: string } }).details
					.reason,
			).toContain(reason);
		}
	});

	test("a retention is one minute to 100 years (#371)", async () => {
		for (const retention of [
			{ seconds: 59 },
			{ days: 36_501 },
			{ weeks: 1 },
			{},
			{ days: -1 },
			"1 day",
		]) {
			expect((await declared({ idempotency: { retention } })).message).toBe(
				(await declared({ idempotency: { retention: {} } })).message,
			);
		}
		expect(() =>
			shopOf({ idempotency: { retention: { minutes: 1 } } }).declare(),
		).not.toThrow();
	});

	test("a transaction needs the keys on its provider (#371)", async () => {
		const declare = (transaction: boolean) => () => {
			const { Orders, Shop } = shopOf({ transaction });
			const Keys = idempotencyKeysOf({ provider: inMemoryProvider() });
			return applicationOf({
				name: "shop",
				provider: inMemoryProvider(),
				entities: { Order, IdempotencyKey },
				repositories: { Orders, Keys },
				commands: { Shop },
				idempotency: { repository: Keys },
			});
		};
		expect(await caught(declare(true))).toBeInstanceOf(
			InvalidCommandDeclaration,
		);
		expect(declare(false)).not.toThrow();
	});

	test("an application that extends it inherits it, and app.with cannot replace it (#371)", async () => {
		const shop = shopOf();
		const base = shop.declare();
		let runs = 0;
		class Again extends useCaseOf({
			name: "Again",
			blueprint: Text,
			response: blueprintOf((ctx) => ({ run: ctx.integer })),
			idempotent: true,
		}) {
			override async execute() {
				return { run: ++runs };
			}
		}
		const More = commandOf({ name: "More", useCases: { again: Again } });
		const child = applicationOf({
			name: "child",
			extends: [base as never],
			useCases: { Again },
			commands: { More },
			outputs: { MoreApi: outputOf({ name: "MoreApi", commands: [More] }) },
		});
		const [again] = child.outputs.MoreApi.operations;
		await again?.invoke({ item: "a" }, { idempotencyKey: KEY });
		await again?.invoke({ item: "a" }, { idempotencyKey: KEY });
		expect(runs).toBe(1);
		expect(child.describe().idempotency).toMatchObject({ from: "shop" });
		expect(
			await reasonOf(() =>
				base.with({
					repositories: { IdempotencyKeys: idempotencyKeysOf() },
				}),
			),
		).toContain("app.with cannot replace");
	});

	test("a test application keeps its own keys (#371)", async () => {
		const shop = shopOf();
		const app = shop.declare();
		await placeOf(app).invoke({ item: "tea" }, { idempotencyKey: KEY });
		await using test = await testApplicationOf(app as never);
		await placeOf(test as never).invoke(
			{ item: "coffee" },
			{ idempotencyKey: KEY },
		);
		expect(shop.runs()).toBe(2);
	});
});

describe("what cannot be idempotent", () => {
	const Secret = recordOf(
		blueprintOf((ctx) => ({ name: ctx.string, pin: ctx.string })),
		{ sensitive: ["pin"] },
	);
	const response = blueprintOf((ctx) => ({ token: ctx.string }));
	const declare = (settings: object) => () =>
		useCaseOf({
			name: "Use",
			blueprint: Text,
			response,
			idempotent: true,
			...settings,
		} as never);

	test("a sensitive input at any depth, a get and a cookie (#371)", async () => {
		for (const settings of [
			{ blueprint: blueprintOf((ctx) => ({ password: ctx.password })) },
			{ blueprint: blueprintOf(() => ({ owner: Secret })) },
			{ blueprint: blueprintOf(() => ({ owners: listOf(Secret) })) },
			{
				blueprint: blueprintOf(() => ({
					deep: blueprintOf(() => ({ a: Secret })),
				})),
			},
			{ context: blueprintOf(() => ({ owner: Secret })) },
			{ route: { method: "get", path: "/use" } },
			{
				route: {
					method: "post",
					path: "/use",
					setCookie: { token: "session" },
				},
			},
			{
				route: {
					method: "post",
					path: "/use",
					headers: { item: "Idempotency-Key" },
				},
			},
			{ idempotent: "yes" },
		]) {
			expect(await caught(declare(settings))).toBeInstanceOf(
				InvalidUseCaseDeclaration,
			);
		}
		expect(declare({})).not.toThrow();
	});

	test("the standard use cases that take a password or give tokens (#371)", async () => {
		class User extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string, pin: ctx.string })),
			{
				change: ["name", "pin"],
				sensitive: ["pin"],
				plugins: (ctx) => [ctx.authenticatable],
			},
		) {}
		const Users = repositoryOf({
			entity: User,
			actions: ["create", "findById", "findByEmail", "update", "delete"],
		});
		const token = {
			secret: { env: "TOKEN_SECRET" },
			refresh: { expiresIn: 2_592_000 },
		};
		const loose = StdUseCases.context as unknown as Record<
			string,
			(repository: unknown, options?: object) => { idempotent?: boolean }
		>;
		const owner = { key: "id", context: "userId" };
		for (const [name, options] of [
			["register", { as: "user" }],
			["login", { as: "user", token }],
			["refresh", { token }],
			["changePassword", { as: "user", owner }],
		] as const) {
			const made = (extra: object) => () =>
				loose[name]?.(Users, { ...options, ...extra });
			expect(made({})).not.toThrow();
			expect([
				name,
				((await caught(made({ idempotent: true }))) as Error).name,
			]).toEqual([
				name,
				expect.stringMatching(/UseCaseUnavailable|InvalidUseCaseDeclaration/),
			]);
		}
		// A standard one that takes nothing sensitive can be.
		expect(
			loose.delete?.(Users, { as: "user", owner, idempotent: true }).idempotent,
		).toBe(true);
	});
});

describe("the contract and the client", () => {
	const Place = contractOf({
		name: "Place",
		route: { method: "post", path: "/orders" },
		blueprint: Text,
		response: blueprintOf((ctx) => ({ run: ctx.integer })),
		idempotent: true,
	});
	const Count = contractOf({
		name: "Count",
		route: { method: "post", path: "/count" },
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ run: ctx.integer })),
	});

	test("an implementation is idempotent as its contract says (#371)", () => {
		class Placed extends implementationOf(Place) {
			override async execute() {
				return { run: 1 };
			}
		}
		expect(Placed.idempotent).toBe(true);
		// The contract, which a client loads, leaves the check of the input to it.
		const Secret = contractOf({
			name: "Secret",
			route: { method: "post", path: "/secret" },
			blueprint: blueprintOf((ctx) => ({ password: ctx.password })),
			response: Text,
			idempotent: true,
		});
		expect(() => implementationOf(Secret)).toThrow(InvalidUseCaseDeclaration);
		expect(() =>
			contractOf({
				name: "Bad",
				route: { method: "get", path: "/bad" },
				blueprint: Text,
				response: Text,
				idempotent: true,
			}),
		).toThrow();
	});

	test("each call carries a key, the one given or a new one (#371)", async () => {
		const sent: (string | undefined)[] = [];
		const client = clientOf(
			{ Place, Count },
			{
				transport: {
					async send({ headers }) {
						sent.push(headers["idempotency-key"]);
						return Response.json({ run: 1 });
					},
				},
			},
		);
		await client.Place({ item: "tea" });
		await client.Place({ item: "tea" });
		await client.Place({ item: "tea" }, { idempotencyKey: KEY });
		await client.Count({});
		expect(sent[0]).toMatch(/^[0-9a-f]{32}$/);
		expect(sent[1]).not.toBe(sent[0]);
		expect(sent.slice(2)).toEqual([KEY, undefined]);
		expect(
			await caught(() => client.Count({}, { idempotencyKey: KEY })),
		).toBeInstanceOf(InvalidClientDeclaration);
	});
});
