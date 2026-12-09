import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { Exception } from "../exception/exception";
import { statusOf } from "../output/status";
import { recordOf } from "../record/record";
import * as exceptions from "./exceptions";
import { listOf } from "./list";
import { optionalOf } from "./optional";
import { variantOf } from "./variant";

/** `InvalidBlueprintValue`, read so that the file runs before the class exists. */
const InvalidBlueprintValue = (
	exceptions as unknown as Record<string, new (...args: never[]) => Exception>
).InvalidBlueprintValue as new (
	...args: never[]
) => Exception;

type Parsing = { parse(value: unknown): unknown };

/** What `parse` throws for `value`, or `undefined` when it returns. */
function thrownBy(parsable: unknown, value: unknown): unknown {
	try {
		(parsable as Parsing).parse(value);
	} catch (error) {
		return error;
	}
	return undefined;
}

const Address = blueprintOf((ctx) => ({
	street: ctx.string,
	number: ctx.integer,
}));
const address = { street: "Main St", number: 10 };
const Click = blueprintOf((ctx) => ({ x: ctx.integer }));
const Signup = blueprintOf((ctx) => ({ email: ctx.email }));
const Event = variantOf("type", { click: Click, signup: Signup });
const Addresses = listOf(Address);

describe("parse on blueprints, lists and variants (#188)", () => {
	test("the exception exists, in the Blueprint layer (#188)", () => {
		expect(typeof InvalidBlueprintValue).toBe("function");
	});

	test("a blueprint returns the value on success, as safeParse gives it (#188)", () => {
		expect((Address as unknown as Parsing).parse(address)).toEqual(address);
		expect((Address as unknown as Parsing).parse(address)).toEqual(
			(Address.safeParse(address) as { value: unknown }).value,
		);
	});

	test("a list and a variant return the value on success (#188)", () => {
		expect((Addresses as unknown as Parsing).parse([address])).toEqual([
			address,
		]);
		expect((Addresses as unknown as Parsing).parse([])).toEqual([]);
		expect(
			(Event as unknown as Parsing).parse({ type: "click", x: 1 }),
		).toEqual({ type: "click", x: 1 });
	});

	test("a blueprint throws InvalidBlueprintValue with the issues of safeParse (#188)", () => {
		const error = thrownBy(Address, { street: 1, number: "a" }) as Exception & {
			details: { issues: { path: readonly unknown[]; code: string }[] };
		};
		expect(error).toBeInstanceOf(InvalidBlueprintValue);
		expect(error).toBeInstanceOf(Exception);
		expect(error.name).toBe("InvalidBlueprintValue");
		expect(error.layer).toBe("blueprint" as never);
		const expected = Address.safeParse({ street: 1, number: "a" }).issues ?? [];
		expect(error.details.issues.map(({ path }) => path)).toEqual(
			expected.map(({ path }) => path),
		);
		expect(error.details.issues.map(({ code }) => code)).toEqual(
			expected.map(({ code }) => code),
		);
	});

	test("the issues are in details, not enumerable, and the message comes from the first (#188)", () => {
		const error = thrownBy(Address, { street: 1, number: 1 }) as Exception & {
			details: { issues: unknown[] };
		};
		expect(error.details.issues).toBeArray();
		expect(error.details.issues.length).toBeGreaterThan(0);
		expect(Object.keys(error.details)).not.toContain("issues");
		expect(error.message).toContain("must be string");
	});

	test("a list throws with paths starting at the index (#188)", () => {
		const error = thrownBy(Addresses, [address, { street: 1, number: 2 }]) as {
			details: { issues: { path: unknown[] }[] };
		};
		expect(error).toBeInstanceOf(InvalidBlueprintValue);
		expect(error.details.issues[0]?.path).toEqual([1, "street"]);
		expect(thrownBy(Addresses, "nope")).toBeInstanceOf(InvalidBlueprintValue);
	});

	test("a variant throws on a wrong tag and on an invalid member (#188)", () => {
		expect(thrownBy(Event, { type: "other" })).toBeInstanceOf(
			InvalidBlueprintValue,
		);
		const error = thrownBy(Event, { type: "click", x: "a" }) as {
			details: { issues: { path: unknown[] }[] };
		};
		expect(error).toBeInstanceOf(InvalidBlueprintValue);
		expect(error.details.issues[0]?.path).toEqual(["x"]);
	});

	test("the optional forms parse undefined and throw like the rest (#188)", () => {
		for (const optional of [
			optionalOf(Address),
			optionalOf(Addresses),
			optionalOf(Event),
		]) {
			expect((optional as unknown as Parsing).parse(undefined)).toBeUndefined();
		}
		expect((optionalOf(Address) as unknown as Parsing).parse(address)).toEqual(
			address,
		);
		expect(thrownBy(optionalOf(Address), { street: 1 })).toBeInstanceOf(
			InvalidBlueprintValue,
		);
		expect(thrownBy(optionalOf(Addresses), [{}])).toBeInstanceOf(
			InvalidBlueprintValue,
		);
		expect(thrownBy(optionalOf(Event), { type: "x" })).toBeInstanceOf(
			InvalidBlueprintValue,
		);
	});

	test("statusOf answers 400 for it (#188)", () => {
		const error = thrownBy(Address, {}) as Exception;
		expect(error).toBeInstanceOf(InvalidBlueprintValue);
		expect(statusOf(error)).toBe(400);
	});

	test("parse is not an own enumerable key of a list, so a spread copy gets its own (#188)", () => {
		expect(Object.keys(Addresses)).not.toContain("parse");
		expect(typeof (Addresses as unknown as Parsing).parse).toBe("function");
	});

	test("records are unchanged: no parse, the constructor still throws its own exception (#188)", () => {
		class Place extends recordOf(Address) {}
		expect((Place as unknown as Partial<Parsing>).parse).toBeUndefined();
		try {
			new Place({ street: 1 } as never);
			throw new Error("did not throw");
		} catch (error) {
			expect((error as Error).name).not.toBe("InvalidBlueprintValue");
			expect(error).toBeInstanceOf(Exception);
		}
	});
});
