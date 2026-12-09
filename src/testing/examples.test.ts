import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import {
	Empty,
	User as StepsUser,
	UserResponse,
} from "../core/use-case/steps/steps.fixtures";
import {
	type AnyBlueprint,
	blueprintOf,
	entityOf,
	InvalidBlueprintValue,
	inMemoryProvider,
	listOf,
	propertyOf,
	recordOf,
	repositoryOf,
	Std,
	variantOf,
} from "../index";
import { exampleOf, factoryOf, sequence } from "./examples";
import { MissingSample } from "./exceptions";

const Address = blueprintOf((ctx) => ({
	street: ctx.string,
	zip: ctx.string,
	complement: ctx.optional.string,
}));
class Author extends recordOf(
	blueprintOf((ctx) => ({ name: ctx.text, email: ctx.email })),
) {}
const Shapes = blueprintOf((ctx) => ({
	id: ctx.id,
	slug: ctx.slug,
	price: ctx.money({ currency: "BRL" }),
	status: ctx.enumOf(["draft", "published"]),
	address: Address,
	billing: ctx.optionalOf(Address),
	tags: listOf(ctx.string, { minItems: 2 }),
	lines: listOf(blueprintOf((ctx) => ({ sku: ctx.string, qty: ctx.integer }))),
	author: Author,
	editor: ctx.optionalOf(Author),
	body: variantOf("kind", {
		text: blueprintOf((ctx) => ({ text: ctx.text })),
		link: blueprintOf((ctx) => ({ url: ctx.url })),
	}),
	settings: ctx.jsonOf({ schema: Type.Object({ theme: Type.String() }) }),
	note: ctx.optional.text,
}));

/** The blueprints of the fixtures of `src/` and of these tests. */
const FIXTURES: Record<string, AnyBlueprint> = {
	Empty,
	UserResponse,
	"User (entity)": StepsUser.blueprint,
	Address,
	Shapes,
	"Author (record)": Author.blueprint,
};

describe("exampleOf", () => {
	for (const [name, blueprint] of Object.entries(FIXTURES)) {
		test(`gives a valid input for ${name} (#310)`, () => {
			const example = exampleOf(blueprint);
			expect(blueprint.safeParse(example).issues).toBeUndefined();
		});
	}

	test("gives a valid input for every Std property (#310)", () => {
		const keys = Object.keys(Std.properties);
		expect(keys.length).toBeGreaterThan(15);
		for (const key of keys) {
			const blueprint = blueprintOf(
				(ctx) => ({ value: ctx[key as "string"] }) as never,
			) as AnyBlueprint;
			const example = exampleOf(blueprint);
			const parsed = blueprint.safeParse(example);
			expect({ key, issues: parsed.issues }).toEqual({
				key,
				issues: undefined,
			});
		}
		// The factories of the Std context, with their options.
		const made = blueprintOf((ctx) => ({
			status: ctx.enumOf(["a", "b"]),
			json: ctx.jsonOf({ schema: Type.Object({ n: Type.Number() }) }),
			file: ctx.fileOf({ types: ["image/png"] }),
			price: ctx.money({ currency: "USD" }),
		}));
		expect(made.safeParse(exampleOf(made)).issues).toBeUndefined();
	});

	test("leaves optional keys out, makes the fewest items of a list and the first variant (#310)", () => {
		const example = exampleOf(Shapes) as Record<string, unknown>;
		expect(Object.keys(example)).not.toContain("billing");
		expect(Object.keys(example)).not.toContain("editor");
		expect(Object.keys(example)).not.toContain("note");
		expect(example.address).toEqual({ street: "demo", zip: "demo" });
		expect(example.tags).toEqual(["demo", "demo"]);
		expect(example.lines).toEqual([]);
		expect(example.body).toEqual({ kind: "text", text: "Demo" });
	});

	test("replaces keys with overrides, an optional one included (#310)", () => {
		const example = exampleOf(Address, {
			zip: "01310-100",
			complement: "apt 4",
		});
		expect(example).toEqual({
			street: "demo",
			zip: "01310-100",
			complement: "apt 4",
		});
	});

	test("rejects an invalid override and an undeclared key with InvalidBlueprintValue (#310)", () => {
		const invalid = (() => {
			try {
				exampleOf(Address, { zip: 1 as never });
			} catch (error) {
				return error;
			}
		})();
		expect(invalid).toBeInstanceOf(InvalidBlueprintValue);
		expect(
			(
				invalid as InstanceType<typeof InvalidBlueprintValue>
			).details.issues.map((issue) => issue.path),
		).toEqual([["zip"]]);

		const undeclared = (() => {
			try {
				exampleOf(Address, { extra: true } as never);
			} catch (error) {
				return error;
			}
		})();
		expect(undeclared).toBeInstanceOf(InvalidBlueprintValue);
		expect(
			(
				undeclared as InstanceType<typeof InvalidBlueprintValue>
			).details.issues.map((issue) => issue.code),
		).toEqual(["undeclared_key"]);
	});

	test("keeps a __proto__ key of the overrides a key, which the blueprint rejects (#310)", () => {
		const overrides = JSON.parse('{"__proto__": {"polluted": true}}');
		let thrown: unknown;
		try {
			const value = exampleOf(Address, overrides) as Record<string, unknown>;
			expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
			expect(value.polluted).toBeUndefined();
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(InvalidBlueprintValue);
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
	});

	test("throws MissingSample naming the key of a required property without a default (#310)", () => {
		const Code = propertyOf({ name: "code", schema: Type.String() });
		const Order = blueprintOf(() => ({
			lines: listOf(
				blueprintOf(() => ({ code: Code })),
				{ minItems: 1 },
			),
		}));
		expect(() => exampleOf(Order)).toThrow(MissingSample);
		expect(() => exampleOf(Order)).toThrow('"lines.0.code"');
		// Given in the overrides, it needs no sample.
		expect(exampleOf(Order, { lines: [{ code: "A1" }] })).toEqual({
			lines: [{ code: "A1" }],
		});
	});

	test("types the overrides and the example by the blueprint (#310)", () => {
		const example: { street: string; zip: string; complement?: string } =
			exampleOf(Address);
		expect(example.street).toBe("demo");
		// @ts-expect-error: zip is a string
		expect(() => exampleOf(Address, { zip: 1 })).toThrow(InvalidBlueprintValue);
	});
});

describe("factoryOf", () => {
	class User extends entityOf(
		blueprintOf((ctx) => ({
			name: ctx.text,
			email: ctx.email,
			nickname: ctx.slug,
			bio: ctx.optional.text,
		})),
		{ unique: ["email", "nickname"] },
	) {}

	test("builds instances whose unique keys do not collide (#310)", async () => {
		const Users = repositoryOf({
			entity: User,
			actions: ["create", "count"],
			provider: inMemoryProvider(),
		});
		const users = factoryOf(User);
		const first = users.build();
		const second = users.build();

		expect(first).toBeInstanceOf(User);
		expect(first.email).not.toBe(second.email);
		expect(first.nickname).not.toBe(second.nickname);
		expect(first.id).not.toBe(second.id);
		await Users.create(first);
		await Users.create(second);
		expect(await Users.count()).toBe(2);
	});

	test("two factories of the same class do not repeat a unique key, while sequences stay per factory (#310)", async () => {
		const Users = repositoryOf({
			entity: User,
			actions: ["create", "count"],
			provider: inMemoryProvider(),
		});
		const admins = factoryOf(User, { name: sequence((n) => `Admin ${n}`) });
		const members = factoryOf(User, { name: sequence((n) => `Member ${n}`) });
		const a = admins.build();
		const b = members.build();

		expect(a.email).not.toBe(b.email);
		expect(a.nickname).not.toBe(b.nickname);
		expect(a.name).toBe("Admin 1");
		expect(b.name).toBe("Member 1");
		await Users.create(a);
		await Users.create(b);
		expect(await Users.count()).toBe(2);
	});

	test("input gives the plain input, without the identity keys of an entity (#310)", () => {
		const users = factoryOf(User, { name: "Ana" });
		const input = users.input({ bio: "Hi" });

		expect(Object.keys(input).sort()).toEqual([
			"bio",
			"email",
			"name",
			"nickname",
		]);
		expect(input.name).toBe("Ana");
		expect(input.bio).toBe("Hi");
		expect(User.safeParse(input).issues).toBeUndefined();
	});

	test("sequence gives a value per call, numbered from 1 (#310)", () => {
		const users = factoryOf(User, {
			email: sequence((n) => `user${n}@example.com`),
		});
		expect(users.input().email).toBe("user1@example.com");
		expect(users.build().email).toBe("user2@example.com");
		expect(users.build({ email: "ana@example.com" }).email).toBe(
			"ana@example.com",
		);
		expect(users.input().email).toBe("user4@example.com");
	});

	test("works with a record class, and checks the overrides (#310)", () => {
		const authors = factoryOf(Author);
		const author = authors.build({ name: "Ada" });
		expect(author).toBeInstanceOf(Author);
		expect(author.name).toBe("Ada");
		expect(() => authors.build({ email: "nope" })).toThrow(
			InvalidBlueprintValue,
		);
		// @ts-expect-error: name is text
		expect(() => authors.input({ name: 1 })).toThrow(InvalidBlueprintValue);
	});
});
