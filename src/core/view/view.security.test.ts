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
});
