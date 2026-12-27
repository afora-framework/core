import { describe, expect, test } from "bun:test";
import { IdempotencyKey, idempotencyKeysOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	recordOf,
	useCaseOf,
} from "../../index";

// biome-ignore lint/suspicious/noExplicitAny: settings that differ by case
type Any = any;

describe("SEC-97: what a use case stores is checked again when it is served", () => {
	const useCase = (more: object) => {
		const Card = blueprintOf((ctx) => ({ pin: ctx.string }));
		const Pay = useCaseOf({
			name: "Pay",
			blueprint: Card,
			response: blueprintOf(() => ({})),
			route: { method: "post", path: "/pay" },
			access: { public: true },
			steps: [{ return: {} }],
			...more,
		} as Any) as Any;
		return {
			Card,
			Shop: commandOf({ name: "Shop", useCases: { pay: Pay } }),
			Pay,
		};
	};

	test("SEC-97: limits by a key that became sensitive are refused by an output", () => {
		const { Card, Shop } = useCase({
			limits: [{ per: "input.pin", max: 3, window: { hours: 1 } }],
		});
		outputOf({ name: "Before", commands: [Shop] });
		recordOf(Card, { sensitive: ["pin"] });
		expect(() => outputOf({ name: "After", commands: [Shop] })).toThrow(
			"which is sensitive",
		);
	});

	test("SEC-97: idempotent over a key that became sensitive is refused by applicationOf", () => {
		const { Card, Shop, Pay } = useCase({ idempotent: true });
		recordOf(Card, { sensitive: ["pin"] });
		const Keys = idempotencyKeysOf();
		expect(() =>
			applicationOf({
				name: "shop",
				entities: { IdempotencyKey },
				repositories: { Keys },
				useCases: { Pay },
				commands: { Shop },
				idempotency: { repository: Keys },
			} as Any),
		).toThrow('"pin" of the input is sensitive');
	});
});
