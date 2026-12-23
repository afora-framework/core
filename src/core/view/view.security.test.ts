import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	listOf,
	recordOf,
	StringProperty,
	useCaseOf,
	viewOf,
} from "../../index";

// biome-ignore lint/suspicious/noExplicitAny: views of blueprints made in either order
type Any = any;
const MASK = "********";
const card = { pin: "4321", limit: 900, brand: "visa" };

/** The same declarations, the view before or after the record that marks its source. */
function declared(order: "view first" | "record first") {
	const Card = blueprintOf((ctx) => ({
		pin: ctx.string,
		limit: ctx.integer,
		brand: ctx.string,
	}));
	const view = () =>
		viewOf(Card, {
			pin: "$.pin",
			limit: "$.limit",
			whole: "$",
			tail: {
				run: "tail",
				fn: (brand: string) => brand.slice(-2),
				args: ["$.brand"],
				returns: StringProperty,
			},
		});
	const account = () => {
		class Account extends entityOf(
			blueprintOf((ctx) => ({ card: Card, cards: ctx.listOf(Card) })),
			{ name: "Account" },
		) {}
		return Account;
	};
	const before = order === "view first" ? view() : undefined;
	const Account = account();
	const nested = (CardView: Any) =>
		viewOf(Account, {
			card: { view: CardView, of: "$.card" },
			cards: { view: CardView, of: "$.cards" },
		} as Any) as Any;
	const outer = before && nested(before);
	class Stored extends recordOf(Card, { sensitive: ["pin", "limit"] }) {}
	const CardView = before ?? view();
	return { CardView, Account, Stored, AccountView: outer ?? nested(CardView) };
}
const shown = {
	pin: MASK,
	limit: MASK,
	whole: { pin: MASK, limit: MASK, brand: "visa" },
	tail: "sa",
};

describe("SEC-97: a view masks whatever the order of the declarations", () => {
	test.each(["view first", "record first"] as const)(
		"SEC-97: alone, nested, in a list and in a response, %s",
		async (order) => {
			const { CardView, Account, Stored, AccountView } = declared(order);
			const account = new Account({ card, cards: [card] });
			expect(CardView.present(card)).toEqual(shown as Any);
			expect(AccountView.present(account)).toEqual({
				card: shown,
				cards: [shown],
			});
			for (const [response, value] of [
				[CardView, CardView.present(new Stored(card) as Any)],
				[listOf(CardView), [CardView.present(card)]],
				[AccountView, AccountView.present(account)],
			] as Any) {
				class Show extends (useCaseOf({
					name: "Show",
					blueprint: blueprintOf(() => ({})),
					response,
				}) as Any) {
					async execute() {
						return value;
					}
				}
				expect(await (Show as Any).run({})).toEqual(value);
			}
		},
	);

	test("SEC-97: a function never gets a value that became sensitive", () => {
		const Card = blueprintOf((ctx) => ({ pin: ctx.string }));
		const given: unknown[] = [];
		const CardView = viewOf(Card, {
			tail: {
				run: "tail",
				fn: (pin: string) => {
					given.push(pin);
					return pin;
				},
				args: ["$.pin"],
				returns: StringProperty,
			},
		});
		expect(CardView.present({ pin: "1" })).toEqual({ tail: "1" });
		class Stored extends recordOf(Card, { sensitive: ["pin"] }) {}
		for (let time = 0; time < 2; time++) {
			expect(() => CardView.present(new Stored({ pin: "2" }))).toThrow(
				"something sensitive",
			);
		}
		expect(() =>
			applicationOf({ name: "shop", blueprints: { Card, CardView } }),
		).toThrow("something sensitive");
		expect(given).toEqual(["1"]);
	});

	test("SEC-97: a view keeps its fields while its source stays the same", () => {
		const Card = blueprintOf((ctx) => ({ pin: ctx.string }));
		const CardView = viewOf(Card, { pin: "$.pin" });
		const { properties, schema } = CardView;
		const Other = blueprintOf((ctx) => ({ pin: ctx.string }));
		recordOf(Other, { sensitive: ["pin"] });
		expect(CardView.properties).toBe(properties);
		expect(CardView.schema).toBe(schema);
		recordOf(Card, { sensitive: ["pin"] });
		expect(CardView.properties).not.toBe(properties);
		expect(CardView.properties).toBe(CardView.properties);
	});

	test("SEC-97: a view over a view, or over a blueprint that holds one, follows it", () => {
		const Card = blueprintOf((ctx) => ({ limit: ctx.integer }));
		const CardView = viewOf(Card, { limit: "$.limit" });
		const given: unknown[] = [];
		const show = (of: string) => ({
			run: "show",
			fn: (value: unknown) => {
				given.push(value);
				return "shown";
			},
			args: [of],
			returns: StringProperty,
		});
		const Over = viewOf(CardView as Any, { limit: "$.limit" } as Any) as Any;
		const Holder = blueprintOf((ctx) => ({
			card: CardView,
			cards: ctx.listOf(CardView),
		}));
		const Held = viewOf(
			Holder as Any,
			{ limit: "$.card.limit", cards: "$.cards" } as Any,
		) as Any;
		const Told = viewOf(
			CardView as Any,
			{ told: show("$.limit") } as Any,
		) as Any;
		const ToldHeld = viewOf(
			Holder as Any,
			{ told: show("$.cards") } as Any,
		) as Any;
		class Stored extends recordOf(Card, { sensitive: ["limit"] }) {}
		const value = CardView.present(new Stored({ limit: 9 }) as Any) as Any;
		expect(value).toEqual({ limit: MASK });
		const held = { card: value, cards: [value] };
		expect(Over.present(value)).toEqual({ limit: MASK });
		expect(Held.present(held)).toEqual({ limit: MASK, cards: [value] });
		expect(() => Told.present(value)).toThrow("something sensitive");
		expect(() => ToldHeld.present(held)).toThrow("something sensitive");
		expect(given).toEqual([]);
	});

	test("SEC-97: describe names the same views after a record comes late", () => {
		const Card = blueprintOf((ctx) => ({ pin: ctx.string }));
		const CardView = viewOf(Card, { pin: "$.pin" });
		const Box = blueprintOf((ctx) => ({
			card: Card,
			spare: ctx.optionalOf(CardView),
		}));
		const BoxView = viewOf(Box, {
			card: { view: CardView, of: "$.card" },
		});
		const Show = useCaseOf({
			name: "Show",
			blueprint: Box,
			response: BoxView,
			steps: [{ return: { view: BoxView, of: "$input" } }],
		} as Any);
		const app = applicationOf({
			name: "shop",
			blueprints: { Card, CardView, Box, BoxView },
			useCases: { Show },
		} as Any);
		// What a field is changes with the record; what it is called does not.
		const names = () =>
			JSON.stringify(app.describe(), (key, value) =>
				["name", "sensitive", "schema"].includes(key) ? undefined : value,
			);
		const before = names();
		expect(before).toContain('"ref":"CardView"');
		recordOf(Card, { sensitive: ["pin"] });
		expect(CardView.present({ pin: "1" })).toEqual({ pin: MASK });
		expect(names()).toBe(before);
	});

	test("SEC-97: a function over blueprints nested twice a level is declared at once", () => {
		let Level: Any = blueprintOf((ctx) => ({ name: ctx.string }));
		for (let level = 0; level < 40; level++) {
			const Inner = Level;
			const Shape = blueprintOf(() => ({ left: Inner, right: Inner }));
			Level = class extends recordOf(Shape) {};
		}
		const started = performance.now();
		viewOf(Level, {
			told: {
				run: "tell",
				fn: () => "told",
				args: ["$"],
				returns: StringProperty,
			},
		} as Any);
		expect(performance.now() - started).toBeLessThan(2000);
	});
});
