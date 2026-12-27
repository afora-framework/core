import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { catalog, type Spec, validateSpec } from "@afora/codegen";
import { type Adapted, adaptCard } from "../src/adapt";
import { CATALOG, pagesWithCards, ROOT } from "./cards-support";

const plugins = catalog().recordPlugins;
const cards = pagesWithCards().map(({ card }) => card);
const validate = (spec: unknown) => validateSpec(spec, {}, CATALOG);
const cardOf = (id: string) => {
	const card = cards.find((one) => one.id === id);
	if (!card) throw new Error(`No card "${id}".`);
	return card;
};
const adapt = (id: string, spec: unknown): Adapted =>
	adaptCard(cardOf(id), { spec: spec as Spec, plugins, validate });

const shop = {
	version: 1,
	provider: "inMemory",
	entities: {
		Customer: { fields: { name: "text" }, plugins: ["authenticatable"] },
		Order: { fields: { title: "text", customerId: "id" }, change: ["title"] },
		Parcel: { fields: { title: "text", customerId: "id" } },
	},
	repositories: {
		Customers: { entity: "Customer", actions: ["findById", "create"] },
		Orders: { entity: "Order", actions: ["findById", "create"] },
		Parcels: { entity: "Parcel", actions: ["findById", "create"] },
	},
};

describe("a card with the names of a spec (#465)", () => {
	test("the names, what is made from them and the owner key are those of the spec (#465)", () => {
		const { fragment, chosen, others } = adapt("route-path-status", shop);
		expect(chosen).toEqual(["Orders"]);
		expect(others).toEqual(["Customers", "Parcels"]);
		expect(fragment.useCases).toMatchObject({
			CreateOrder: {
				repository: "Orders",
				options: { owner: { key: "customerId", context: "userId" } },
				route: { path: "/orders" },
			},
			GetOrder: { route: { path: "/orders/{id}" } },
		});
		// The actions the use cases need and the repository has not got.
		expect(fragment.repositories).toEqual({
			Orders: { entity: "Order", actions: ["findById", "create", "delete"] },
		});
	});

	test("a repository of the same name is the one, and no other is tried (#465)", () => {
		const spec = {
			...shop,
			entities: { ...shop.entities, Post: { fields: { body: "text" } } },
			repositories: {
				...shop.repositories,
				Posts: { entity: "Post", actions: ["findById"] },
			},
		};
		expect(adapt("cursor-pagination", spec).others).toEqual([]);
		expect(adapt("cursor-pagination", spec).chosen).toEqual([]);
		const listed = adapt("list-by-key", spec);
		expect(listed.fragment).toEqual(cardOf("list-by-key").fragment);
		expect(listed.asWritten).toContain('"authorId"');
	});

	test("with no declaration of the kind, the fragment is as written and says why (#465)", () => {
		const { fragment, asWritten } = adapt("soft-delete", { version: 1 });
		expect(asWritten).toBe('this spec has no repository for "Posts"');
		expect(fragment).toEqual(cardOf("soft-delete").fragment);
	});

	test("a name is never swapped for one that is taken (#465)", () => {
		const taken = {
			...shop,
			exceptions: {
				DeleteOrder: { layer: "use-case" },
				DeletePost: { layer: "use-case" },
			},
		};
		const { fragment } = adapt("route-path-status", taken);
		expect(Object.keys(fragment.useCases as object)).not.toContain(
			"DeleteOrder",
		);
		expect(Object.keys(fragment.useCases as object)).toContain("DeleteParcel");
	});

	test("what the spec already says is kept: a use case, its path, a status (#465)", () => {
		const spec = {
			...shop,
			exceptions: {
				EventNotFound: { layer: "use-case" },
				EventSoldOut: { layer: "use-case" },
			},
			useCases: {
				SignUp: {
					generic: "register",
					repository: "Customers",
					options: { as: "customer" },
					route: { method: "post", path: "/join", status: 201 },
					access: { public: true },
				},
			},
			commands: { Accounts: { useCases: { join: "SignUp" } } },
			outputs: {
				Http: { commands: ["Accounts"], statuses: { EventSoldOut: 410 } },
			},
		};
		const entry = adapt("register-login-token", spec);
		expect(entry.kept).toEqual(["SignUp"]);
		expect(entry.fragment.useCases).not.toHaveProperty("SignUp");
		expect(entry.fragment.useCases).toHaveProperty("Login");
		// One gains a status; the output already gives the other its own.
		const statuses = adapt("statuses-default", spec);
		expect(statuses.fragment).toEqual({
			exceptions: { EventNotFound: { layer: "use-case", status: 404 } },
		});
		expect(statuses.kept).toEqual(["EventSoldOut"]);
	});

	test("who may call a use case is never decided for the spec (#465)", () => {
		const useCases = {
			ListOrders: { generic: "list", repository: "Orders", access: {} },
			GetOrder: {
				generic: "get",
				repository: "Orders",
				options: { owner: { key: "customerId", context: "callerId" } },
				access: { context: { callerId: "subject" } },
			},
		};
		const actions = ["findById", "findPage", "create", "update"];
		const spec = {
			...shop,
			repositories: {
				...shop.repositories,
				Orders: { entity: "Order", actions },
			},
			useCases,
		};
		// No other repository is tried, and least of all the one that signs in.
		const opening = adapt("access-levels", spec);
		expect(opening.asWritten).toBe(
			'who may call "ListOrders" is for the spec to say',
		);
		expect(opening.fragment).toEqual(cardOf("access-levels").fragment);
		// Beside an owned use case, with the key of the context of the spec.
		const { fragment } = adapt("update-change-keys", {
			...spec,
			useCases: { GetOrder: useCases.GetOrder },
		});
		expect(fragment.useCases).toMatchObject({
			UpdateOrder: {
				options: { owner: { key: "customerId", context: "callerId" } },
				access: { context: { callerId: "subject" } },
			},
		});
	});

	test("steps that would name a field the entity has not got are refused (#465)", () => {
		const withTickets = (fields: object) => ({
			...shop,
			entities: {
				...shop.entities,
				Event: { fields: { title: "text", capacity: "integer" } },
				Ticket: { fields },
			},
			repositories: {
				...shop.repositories,
				Events: { entity: "Event", actions: ["findById"] },
				Tickets: { entity: "Ticket", actions: ["create"] },
			},
		});
		const reasonFor = (fields: object) =>
			adapt("count-guard", withTickets(fields)).asWritten;
		expect(reasonFor({ eventId: "id", holder: "text" })).toBeUndefined();
		expect(reasonFor({ eventId: "id", buyerEmail: "email" })).toBe(
			'"Ticket" has no "holder"',
		);
		expect(reasonFor({ event: "id", holder: "text" })).toContain('"eventId"');
		expect(reasonFor({ eventId: "id", holder: "text", seat: "text" })).toBe(
			'"Ticket" also needs "seat"',
		);
	});

	test("a declaration too long to give whole is in add, with only what to add (#465)", () => {
		const many = Array.from({ length: 80 }, (_, at) => `key${at}`);
		const spec = {
			...shop,
			entities: {
				...shop.entities,
				Post: {
					fields: Object.fromEntries(
						["title", ...many].map((key) => [key, "text?"]),
					),
				},
			},
			repositories: {
				...shop.repositories,
				Posts: { entity: "Post", actions: ["findById", "create"] },
			},
		};
		const { add, fragment } = adapt("enum-field", spec);
		expect(add).toEqual({
			entities: {
				Post: {
					fields: {
						status: { enum: ["draft", "published"] },
						visibility: { enum: ["public", "private"], optional: true },
					},
				},
			},
		});
		expect(fragment).not.toHaveProperty("entities");
	});

	test("a repository that lists its actions gains those the steps of a card call (#466)", () => {
		const { fragment } = adapt("cursor-pagination", shop);
		expect(fragment.repositories).toEqual({
			Orders: {
				entity: "Order",
				actions: ["findById", "create", "findCursor"],
			},
		});
		const { Orders, ...rest } = shop.repositories;
		const open = { Orders: { entity: "Order" }, ...rest };
		const derived = adapt("cursor-pagination", {
			...shop,
			repositories: open,
			useCases: { AddOrder: { generic: "create", repository: "Orders" } },
		});
		expect(derived.fragment).not.toHaveProperty("repositories");
	});

	test("a new output serves a command the spec declares, where none is derived (#466)", () => {
		const spec = {
			...shop,
			useCases: { AddOrder: { generic: "create", repository: "Orders" } },
		};
		const commands = { Shop: { useCases: { add: "AddOrder" } } };
		expect(
			adapt("jwt-auth-on-sink", { ...spec, commands }).fragment.outputs,
		).toMatchObject({ Api: { commands: ["Shop"] } });
		expect(adapt("jwt-auth-on-sink", spec).fragment).toEqual(
			cardOf("jwt-auth-on-sink").fragment,
		);
	});

	test("a declaration of an extended spec is in scope (#465)", () => {
		const { entities, repositories, ...rest } = shop;
		const extended = {
			"./base/afora.json": {
				spec: { version: 1, name: "base", entities, repositories } as Spec,
			},
		};
		const { fragment, asWritten } = adaptCard(cardOf("relations"), {
			spec: { ...rest, extends: ["./base/afora.json"] } as Spec,
			extended,
			plugins,
			validate: (spec) => validateSpec(spec, extended, CATALOG),
		});
		expect(asWritten).toBeUndefined();
		expect(fragment.entities).toMatchObject({
			Comment: { fields: { post: "Order" } },
		});
	});

	test("only a plain text takes the enum or the property of a card (#465)", () => {
		const withField = (entity: string, field: string, type: unknown) => ({
			version: 1,
			provider: "inMemory",
			entities: { [entity]: { fields: { [field]: type } } },
		});
		for (const type of ["integer", "boolean", "password", "text?", "email"]) {
			const post = withField("Post", "status", type);
			expect(adapt("enum-field", post).asWritten).toBe(
				'"Post" already has a "status"',
			);
		}
		for (const type of ["password", "text", "integer"]) {
			const event = withField("Event", "capacity", type);
			expect(adapt("bounded-property", event).asWritten).toBe(
				'"Event" already has a "capacity"',
			);
		}
		const hidden = {
			version: 1,
			provider: "inMemory",
			entities: {
				Post: { fields: { status: "text" }, sensitive: ["status"] },
			},
		};
		expect(adapt("enum-field", hidden).asWritten).toBeDefined();
		const { fragment } = adapt(
			"enum-field",
			withField("Post", "status", "text"),
		);
		expect(fragment.entities).toMatchObject({
			Post: { fields: { status: { enum: ["draft", "published"] } } },
		});
	});

	test("the key of an owner is not a key a list takes (#465)", () => {
		const owned = {
			...shop,
			repositories: {
				Orders: { entity: "Order", actions: ["findPage"] },
			},
			useCases: {
				ListOrders: {
					generic: "list",
					repository: "Orders",
					options: { owner: { key: "customerId", context: "userId" } },
					access: { context: { userId: "subject" } },
				},
			},
		};
		expect(adapt("list-by-key", owned).asWritten).toContain(
			'"customerId" is the owner',
		);
	});

	test("the combinations written are capped, however many repositories there are (#465)", () => {
		const names = Array.from({ length: 80 }, (_, at) => `Thing${at}`);
		const spec = {
			version: 1,
			provider: "inMemory",
			entities: Object.fromEntries(
				names.map((name) => [name, { fields: { title: "text" } }]),
			),
			// Each attempt asks for the entity of the repositories it takes.
			repositories: Object.fromEntries(
				names.map((name) => [
					`${name}s`,
					{ entity: name, actions: ["findById"] },
				]),
			),
		};
		let asked = 0;
		for (const repository of Object.values(spec.repositories)) {
			const { entity } = repository;
			Object.defineProperty(repository, "entity", {
				enumerable: true,
				get: () => {
					asked++;
					return entity;
				},
			});
		}
		expect(adapt("count-guard", spec).asWritten).toBeDefined();
		// 80 repositories are 6,320 pairs.
		expect(asked).toBeLessThan(3_000);
	});

	test("neither the card nor the spec is changed (#465)", () => {
		const before = JSON.stringify([cards, shop]);
		for (const card of cards)
			adaptCard(card, { spec: shop as unknown as Spec, plugins, validate });
		expect(JSON.stringify([cards, shop])).toBe(before);
	});

	test("ranking, sections and adapting load no Node API (#465)", async () => {
		const built = await Bun.build({
			entrypoints: ["rank", "sections", "adapt", "cards"].map((name) =>
				join(ROOT, `packages/mcp/src/${name}.ts`),
			),
			target: "browser",
			packages: "external",
		});
		expect(built.success).toBe(true);
		for (const output of built.outputs) {
			expect(await output.text()).not.toMatch(/^\s*(?:import|export)\b.*from/m);
		}
	});
});
