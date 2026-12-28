import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { BooleanProperty } from "../../std/properties/primitives";
import { evaluateFlag } from "./evaluate";
import { InvalidFlagDeclaration } from "./exceptions";
import { flagOf } from "./flag";
import { ruleSetOf } from "./rules";

const Theme = blueprintOf((ctx) => ({ color: ctx.string, size: ctx.integer }));
const NewCheckout = flagOf({
	name: "newCheckout",
	field: BooleanProperty,
	default: false,
});
const theme = flagOf({
	name: "theme",
	blueprint: Theme,
	default: { color: "blue", size: 1 },
	visible: true,
});
const ana = {
	subject: "ana",
	scopes: ["beta"],
	tenants: { acme: ["owner"] },
	claims: { plan: "pro" },
};

describe("flagOf", () => {
	test("is hidden unless it says visible (#373)", () => {
		expect(NewCheckout.visible).toBe(false);
		expect(theme.visible).toBe(true);
		expect(theme.default).toEqual({ color: "blue", size: 1 });
		expect(Object.isFrozen(theme.default)).toBe(true);
	});

	test("refuses a default its field refuses, and a bad name (#373)", () => {
		expect(() =>
			flagOf({
				name: "x",
				field: BooleanProperty,
				default: "yes" as never,
			}),
		).toThrow(InvalidFlagDeclaration);
		expect(() =>
			flagOf({ name: "a b", field: BooleanProperty, default: false }),
		).toThrow(InvalidFlagDeclaration);
		expect(() => flagOf({ name: "x", default: false } as never)).toThrow(
			InvalidFlagDeclaration,
		);
	});
});

describe("ruleSetOf", () => {
	test("checks every value by the blueprint, with issues by path (#373)", () => {
		const { issues } = ruleSetOf(theme).safeParse({
			rules: [
				{ value: { color: "red", size: 2 } },
				{ value: { color: "red", size: "big" } },
				{ when: { subjects: [1], country: ["br"] }, value: theme.default },
				{ value: theme.default, percnt: 3 },
			],
			other: true,
		});
		expect(issues?.map(({ path }) => path.join("."))).toEqual([
			"other",
			"rules.1.value.size",
			"rules.2.when.country",
			"rules.2.when.subjects.0",
			"rules.3.percnt",
		]);
	});

	test("gives the rules it accepts (#373)", () => {
		const rules = [{ when: { tenants: ["acme"] }, value: true }];
		expect(ruleSetOf(NewCheckout).safeParse({ rules })).toEqual({
			value: { rules },
		});
		expect(ruleSetOf(NewCheckout).safeParse(rules).issues).toHaveLength(1);
	});
});

describe("evaluation", () => {
	const value = (when: object, caller: object) =>
		evaluateFlag(NewCheckout, { rules: [{ when, value: true }] }, caller).value;

	test("matches subjects, scopes, tenants and claims (#373)", () => {
		expect(value({ subjects: ["ana"] }, { principal: ana })).toBe(true);
		expect(value({ subjects: ["bo"] }, { principal: ana })).toBe(false);
		expect(value({ scopes: ["beta"] }, { principal: ana })).toBe(true);
		expect(value({ scopes: ["owner"] }, { principal: ana })).toBe(false);
		expect(
			value({ scopes: ["owner"] }, { principal: ana, tenant: "acme" }),
		).toBe(true);
		expect(value({ tenants: ["7"] }, { tenant: 7 })).toBe(true);
		expect(value({ tenants: ["acme"] }, {})).toBe(false);
		expect(value({ claims: { plan: "pro" } }, { principal: ana })).toBe(true);
		expect(
			value({ claims: { plan: ["free", "team"] } }, { principal: ana }),
		).toBe(false);
		expect(value({ claims: { plan: "pro" } }, {})).toBe(false);
		// Every condition given must hold.
		expect(
			value({ subjects: ["ana"], tenants: ["x"] }, { principal: ana }),
		).toBe(false);
	});

	test("takes the first rule that matches, else the default (#373)", () => {
		const rules = [
			{ when: { subjects: ["ana"] }, value: { color: "red", size: 2 } },
			{ value: { color: "green", size: 3 } },
		];
		expect(evaluateFlag(theme, { rules }, { principal: ana }).value).toEqual({
			color: "red",
			size: 2,
		});
		expect(evaluateFlag(theme, { rules }, {}).value).toEqual({
			color: "green",
			size: 3,
		});
		expect(evaluateFlag(theme, undefined, {})).toEqual({
			value: theme.default,
		});
	});

	test("a rule set that no longer fits gives the default (#373)", () => {
		expect(
			evaluateFlag(theme, { rules: [{ value: { color: "red" } }] }, {}),
		).toEqual({ value: theme.default, stale: true });
	});
});

test("the value of a flag is typed by its field (#373)", () => {
	const flag: boolean = NewCheckout.default;
	const color: string = theme.default.color;
	expect(() =>
		// @ts-expect-error: not a boolean
		flagOf({ name: "x", field: BooleanProperty, default: 1 }),
	).toThrow(InvalidFlagDeclaration);
	// @ts-expect-error: the value is a boolean, not a text
	const wrong: string = NewCheckout.default;
	expect([flag, color, wrong]).toEqual([false, "blue", false as never]);
});

describe("percent", () => {
	const subjects = Array.from({ length: 2000 }, (_, index) => `user-${index}`);
	const on = (percent: number, salt?: string) =>
		new Set(
			subjects.filter(
				(subject) =>
					evaluateFlag(
						NewCheckout,
						{
							...(salt === undefined ? {} : { salt }),
							rules: [{ percent, value: true }],
						},
						{ principal: { subject, scopes: [] } },
					).value === true,
			),
		);

	test("takes a stable share, which a higher percent keeps (#373)", () => {
		const [ten, half] = [on(10), on(50)];
		expect(ten.size).toBeGreaterThan(150);
		expect(ten.size).toBeLessThan(250);
		expect([...ten].every((subject) => half.has(subject))).toBe(true);
		expect(on(50)).toEqual(half);
		expect(on(50, "again")).not.toEqual(half);
		expect(on(0).size).toBe(0);
		expect(on(100).size).toBe(subjects.length);
	});

	test("never matches a call with no subject (#373)", () => {
		expect(
			evaluateFlag(NewCheckout, { rules: [{ percent: 100, value: true }] }, {})
				.value,
		).toBe(false);
	});

	test("takes two decimals at most, and a text as salt (#373)", () => {
		const { issues } = ruleSetOf(NewCheckout).safeParse({
			salt: 1,
			rules: [
				{ percent: 0.01, value: true },
				{ percent: 0.001, value: true },
				{ percent: 101, value: true },
				{ percent: "5", value: true },
			],
		});
		expect(issues?.map(({ path }) => path.join("."))).toEqual([
			"salt",
			"rules.1.percent",
			"rules.2.percent",
			"rules.3.percent",
		]);
	});
});
