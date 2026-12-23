import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	type BlueprintValue,
	blueprintOf,
	clearableOf,
	entityOf,
	InvalidRecordJson,
	listOf,
	MASK,
	optionalOf,
	type ParseResult,
	Password,
	recordJsonOf,
	recordOf,
	variantOf,
	viewOf,
} from "../../index";
import { parseResponse, responseJsonOf } from "../use-case/response";

/** The value of `result`, which must have no issues. */
function parsedValue<Value>(result: ParseResult<Value>): Value {
	if (result.issues) throw new Error(JSON.stringify(result.issues));
	return result.value;
}

const Address = recordOf(
	blueprintOf((ctx) => ({ street: ctx.string, code: ctx.string })),
	{ sensitive: ["code"] },
);
class Tag extends entityOf(blueprintOf((ctx) => ({ label: ctx.text }))) {}
class User extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		password: Password,
		secret: ctx.string,
		address: Address,
		previous: optionalOf(Address),
		tags: listOf(Tag),
		note: ctx.optional.text,
		profile: blueprintOf((c) => ({ bio: c.text, pin: Password })),
		contact: variantOf("kind", {
			mail: blueprintOf((c) => ({ to: c.string })),
			tag: Tag,
		}),
	})),
	{ sensitive: ["secret"] },
) {}

const user = new User({
	name: "Ana",
	password: Password.demo().value,
	secret: "s3",
	address: { street: "Main", code: "123" },
	tags: [{ label: "a" }],
	profile: { bio: "Hi", pin: Password.demo().value },
	contact: { kind: "mail", to: "x" },
});
const wire = JSON.parse(JSON.stringify(user.toJSON()));

describe("recordJsonOf", () => {
	test("parses what toJSON of the entity sends, identity included", () => {
		const UserJson = recordJsonOf(User);
		expect(Object.keys(UserJson.properties)).toEqual(
			expect.arrayContaining(["id", "createdAt", "updatedAt", "deletedAt"]),
		);
		expect(parsedValue(UserJson.safeParse(wire))).toEqual(wire);
		expect(wire.password).toBe(MASK);
		expect(wire.secret).toBe(MASK);
		expect(wire.address.code).toBe(MASK);
		expect(UserJson.safeParse({ ...wire, name: 1 }).issues?.[0]?.path).toEqual([
			"name",
		]);
	});

	test("one class gives one blueprint; a value of it is plain", () => {
		expect(recordJsonOf(User)).toBe(recordJsonOf(User));
		const value = parsedValue(
			recordJsonOf(Tag).safeParse(new Tag({ label: "b" }).toJSON()),
		);
		expect(value).not.toBeInstanceOf(Tag);
	});

	test("an instance given in place of the JSON is still sent masked", () => {
		const value = parsedValue(recordJsonOf(User).safeParse(user));
		// What an output sends of a response holding this blueprint.
		const Response = blueprintOf(() => ({ user: recordJsonOf(User) }));
		const response = parsedValue(parseResponse(Response, { user: value })) as {
			user: Record<string, unknown>;
		};
		const sent = (responseJsonOf(response) as typeof response).user;
		expect(sent.password).toBe(MASK);
		expect(sent.secret).toBe(MASK);
		expect((sent.address as { code: string }).code).toBe(MASK);
	});

	test("is typed as the toJSON of the record", () => {
		type Json = BlueprintValue<
			ReturnType<typeof recordJsonOf<typeof Tag>>["properties"]
		>;
		expectTypeOf<Json>().toEqualTypeOf<{
			id: string;
			createdAt: string;
			updatedAt?: string;
			deletedAt?: string;
			label: string;
		}>();
		type UserJson = BlueprintValue<
			ReturnType<typeof recordJsonOf<typeof User>>["properties"]
		>;
		expectTypeOf<UserJson["password"]>().toEqualTypeOf<string>();
		expectTypeOf<UserJson["secret"]>().toEqualTypeOf<string>();
		expectTypeOf<UserJson["address"]>().toEqualTypeOf<{
			street: string;
			code: string;
		}>();
		expectTypeOf<UserJson["tags"][number]["label"]>().toEqualTypeOf<string>();
	});

	test("a masked key that may hold an object is any value, of the shape of its mask (#354)", () => {
		class Client extends entityOf(
			blueprintOf((ctx) => ({
				meta: ctx.json,
				note: ctx.optional.json,
				pin: ctx.number,
				role: ctx.enumOf(["a", "b"]),
			})),
			{ sensitive: ["meta", "note", "pin", "role"] },
		) {}
		const ClientJson = recordJsonOf(Client);
		for (const meta of [{ a: { b: "s3cret" } }, ["s3cret"], "s3cret", 1]) {
			const sent = JSON.parse(
				JSON.stringify(new Client({ meta, pin: 1, role: "a" }).toJSON()),
			);
			expect(JSON.stringify(sent)).not.toContain("s3cret");
			expect(parsedValue(ClientJson.safeParse(sent))).toEqual(sent);
		}
		// One scalar is still text.
		const wrong = { ...new Client({ meta: 1, pin: 1, role: "a" }).toJSON() };
		expect(
			ClientJson.safeParse({ ...wrong, pin: 1, role: 2 }).issues?.map(
				({ path }) => path[0],
			),
		).toEqual(["pin", "role"]);
	});

	test("refuses what is not a record class", () => {
		expect(() => recordJsonOf({} as never)).toThrow(InvalidRecordJson);
	});
});

test("a view presents the null of a clearable field of any kind", () => {
	const Place = blueprintOf((ctx) => ({ city: ctx.text }));
	const Changes = blueprintOf((ctx) => ({
		name: clearableOf(ctx.text),
		secret: clearableOf(Password),
		place: clearableOf(Place),
		places: clearableOf(listOf(Place)),
		address: clearableOf(Address),
		by: clearableOf(variantOf("kind", { place: Place })),
	}));
	const Shown = viewOf(Changes, {
		name: "$.name",
		secret: "$.secret",
		place: "$.place",
		places: "$.places",
		address: "$.address",
		by: "$.by",
	});
	const nothing = {
		name: null,
		secret: null,
		place: null,
		places: null,
		address: null,
		by: null,
	};
	expect(Shown.present(nothing)).toEqual(nothing);
	expect(Shown.safeParse(Shown.present(nothing))).toEqual({ value: nothing });
	expect(Shown.safeParse({})).toEqual({ value: {} });
	const address = new Address({ street: "a", code: "b" });
	const presented = Shown.present({ place: { city: "Rio" }, address });
	expect(parsedValue(Shown.safeParse(presented))).toEqual({
		place: { city: "Rio" },
		address: { street: "a", code: MASK },
	} as never);
	expect(Shown.safeParse({ place: { city: 1 } } as never).issues).toHaveLength(
		1,
	);
});
