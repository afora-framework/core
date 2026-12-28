/** `tenant: true` of a subscription of a formula: the context of its run. */
import { describe, expect, test } from "bun:test";
import { Delivery, deliveriesOf, formulaOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	eventOf,
	inMemoryProvider,
	repositoryOf,
	resourceOf,
	useCaseOf,
	useCasePluginOf,
} from "../../index";

const seen: unknown[] = [];

const note = useCasePluginOf("note", {
	requires: { actions: ["findById"] },
	compile: (target) => ({
		name: "Note",
		blueprint: blueprintOf(() => ({ id: target.field("id").field })),
		response: blueprintOf((ctx) => ({ shop: ctx.text })),
		dependencies: { repository: target.repository },
		steps: [
			{
				run: "see",
				fn: (shop: string) => {
					seen.push(shop);
					return shop;
				},
				args: ["$context.shopId"],
				as: "shop",
			},
			{ return: { shop: "$shop" } },
		],
	}),
});

const noted = formulaOf("noted", {
	events: (entity) => ({ onCreate: eventOf("noted", entity) }),
	useCases: { note: { plugin: note, access: { public: true } } },
	subscriptions: {
		onNoted: {
			on: "noted",
			run: "note",
			input: { id: "$event.id" },
			tenant: true,
		},
	},
});

function appOf(entity: ReturnType<typeof entityOf>, scoped: boolean) {
	const Notes = repositoryOf({
		entity,
		actions: ["create", "findById"],
		...(scoped ? { scope: { key: "shop", context: "shopId" } } : {}),
	} as never) as never;
	const Deliveries = deliveriesOf();
	return applicationOf({
		name: "notes",
		commands: {
			Notes: commandOf({
				name: "Notes",
				transaction: true,
				// an entity and a repository of any shape: the types are not what is tested
				useCases: ((ctx: never) => ({
					...resourceOf(Notes, { path: "/notes", actions: ["create"] })(ctx),
				})) as never,
			}),
		},
		repositories: { Notes, Deliveries },
		entities: { Note: entity, Delivery },
		provider: inMemoryProvider(),
		delivery: { repository: Deliveries },
		// biome-ignore lint/suspicious/noExplicitAny: the application of any entity
	}) as any;
}

describe("a subscription of a formula with tenant", () => {
	test("runs in the tenant of the row (#403)", async () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ shop: ctx.text })),
			{ name: "Note", formulas: [noted] },
		) {}
		const App = appOf(Note as never, true);
		expect(App.describe().subscriptions?.noteOnNoted?.context).toEqual({
			shopId: "$event.shop",
		});
		await App.commands.Notes.run(
			"create" as never,
			{} as never,
			{ context: { shopId: "s1" } } as never,
		);
		await App.deliveries.drain();
		expect(seen).toEqual(["s1"]);
	});

	test("refuses a tenant key the event cannot give (#403)", () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ shop: ctx.password })),
			{ name: "Note", formulas: [noted] },
		) {}
		expect(() => appOf(Note as never, true)).toThrow("sensitive");
	});
});
