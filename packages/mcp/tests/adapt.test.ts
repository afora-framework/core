import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Spec, validateSpec } from "@afora/codegen";
import { type Adapted, adaptCard, mergeFragment } from "../src/adapt";
import { CATALOG, pagesWithCards, ROOT } from "./cards-support";

const cards = pagesWithCards().map(({ card }) => card);
const validate = (spec: unknown) => validateSpec(spec, {}, CATALOG);
const cardOf = (id: string) => {
	const card = cards.find((one) => one.id === id);
	if (!card) throw new Error(`No card "${id}".`);
	return card;
};
const adapt = (id: string, spec: unknown): Adapted =>
	adaptCard(cardOf(id), { spec: spec as Spec, validate });
const issueKeys = (spec: unknown) =>
	validate(spec).map(({ code, path }) => `${code}@${path.join("/")}`);

/** Recorded specs, one of each shape (the names of their declarations), a sample of them. */
function recordedSpecs(): { run: string; spec: Spec }[] {
	const runs = join(ROOT, "examples/agent-built/runs");
	const shapes = new Map<string, { run: string; spec: Spec }>();
	for (const path of [...new Bun.Glob("*/afora.json").scanSync(runs)].sort()) {
		const spec = JSON.parse(readFileSync(join(runs, path), "utf8"));
		const shape = JSON.stringify(
			["entities", "useCases", "exceptions", "commands"].map((key) =>
				Object.entries(spec[key] ?? {}).map(([name, value]) => [
					name,
					Object.keys(
						(value as { fields?: object; useCases?: object }).fields ??
							(value as { useCases?: object }).useCases ??
							{},
					),
				]),
			),
		);
		if (!shapes.has(shape)) shapes.set(shape, { run: path, spec });
	}
	const all = [...shapes.values()];
	const step = Math.max(1, Math.floor(all.length / 16));
	return all.filter((_, at) => at % step === 0);
}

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
	test("every card, adapted to recorded specs, merges into a valid spec (#465)", () => {
		const specs = recordedSpecs();
		expect(specs.length).toBeGreaterThanOrEqual(16);
		const broken: unknown[] = [];
		const adapted = new Set<string>();
		for (const { run, spec } of specs) {
			const before = new Set(issueKeys(spec));
			expect([...before]).toEqual([]);
			for (const card of cards) {
				const { asWritten, fragment } = adaptCard(card, { spec, validate });
				if (asWritten !== undefined) {
					// Not adapted: the fragment is untouched, and the reason is told.
					expect(asWritten).not.toBe("");
					expect(fragment).toEqual(card.fragment);
					continue;
				}
				adapted.add(card.id);
				const issues = issueKeys(mergeFragment(spec, fragment));
				if (issues.length > 0) broken.push({ run, card: card.id, issues });
			}
		}
		expect(broken).toEqual([]);
		// Each card takes the names of at least one of them.
		expect(cards.filter(({ id }) => !adapted.has(id))).toEqual([]);
	}, 120_000);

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
		expect(fragment.repositories).toEqual({ Orders: { actions: ["delete"] } });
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
		expect(adapt("register-login-token", spec).fragment.useCases).toMatchObject(
			{ SignUp: { route: { path: "/join" } } },
		);
		expect(adapt("statuses-default", spec).fragment.outputs).toMatchObject({
			Http: {
				commands: ["Accounts"],
				statuses: { EventNotFound: 404, EventSoldOut: 410 },
			},
		});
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
			validate: (spec) => validateSpec(spec, extended, CATALOG),
		});
		expect(asWritten).toBeUndefined();
		expect(fragment.entities).toMatchObject({
			Comment: { fields: { post: "Order" } },
		});
	});

	test("neither the card nor the spec is changed (#465)", () => {
		const before = JSON.stringify([cards, shop]);
		for (const card of cards)
			adaptCard(card, { spec: shop as unknown as Spec, validate });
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
