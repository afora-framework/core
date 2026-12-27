import { describe, expect, test } from "bun:test";
import { Type } from "typebox";
import { PropertyInput } from "../../core/property/input";
import {
	applicationOf,
	blueprintOf,
	clearableOf,
	type EventDefinition,
	entityOf,
	enumOf,
	eventOf,
	InvalidRecordDeclaration,
	inMemoryProvider,
	listOf,
	propertyOf,
	recordOf,
	repositoryOf,
	StdUseCases,
	StringProperty,
	toOpenAPI,
} from "../../index";

const seen: unknown[] = [];

class Profile extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		bio: ctx.optional.string,
		level: ctx.optional.integer,
		mood: ctx.optionalOf(enumOf(["calm", "busy"])),
		tags: ctx.list.optional.string,
		address: ctx.optionalOf(blueprintOf((inner) => ({ city: inner.string }))),
	})),
	{
		change: ["name", "bio", "level", "mood", "tags", "address"],
		onUpdate: () => ProfileUpdated,
	},
) {
	protected override onSet() {
		return {
			bio: (value: unknown, previous: unknown) => {
				seen.push([value, previous]);
			},
		};
	}
}
const ProfileUpdated: EventDefinition = eventOf(
	"profile.updated",
	Profile,
	async () => {},
);

function parts() {
	const Profiles = repositoryOf({
		entity: Profile,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});
	class UpdateProfile extends StdUseCases.context.update(Profiles) {}
	return { Profiles, UpdateProfile };
}

const full = {
	name: "Ana",
	bio: "Hello",
	level: 3,
	mood: "calm" as const,
	tags: ["a"],
	address: { city: "Recife" },
};

describe("the standard update clears an optional key given null", () => {
	test("null clears, absent keeps, a value sets, and the key is stored as absent (#418)", async () => {
		const { Profiles, UpdateProfile } = parts();
		const { id } = await Profiles.create(full);
		const kept = await new UpdateProfile({ id, name: "Bia" }).execute();
		expect(kept.item.bio).toBe("Hello");
		await new UpdateProfile({ id, bio: null, level: null }).execute();
		const stored = await Profiles.findById(id);
		expect(stored?.bio).toBeUndefined();
		expect(Object.hasOwn(stored?.toJSON() ?? {}, "bio")).toBe(false);
		expect(stored?.level).toBeUndefined();
		expect(stored?.tags).toEqual(["a"]);
		await new UpdateProfile({ id, bio: "Again" }).execute();
		expect((await Profiles.findById(id))?.bio).toBe("Again");
	});

	test("an enum, a list and an object are cleared too (#418)", async () => {
		const { Profiles, UpdateProfile } = parts();
		const { id } = await Profiles.create(full);
		const { item: profile } = await new UpdateProfile({
			id,
			mood: null,
			tags: null,
			address: null,
		}).execute();
		expect(profile.mood).toBeUndefined();
		expect(profile.tags).toBeUndefined();
		expect(profile.address).toBeUndefined();
	});

	test("null for a required key is an invalid input, with the issue at that key (#418)", async () => {
		const { Profiles, UpdateProfile } = parts();
		const { id } = await Profiles.create(full);
		const { issues } = UpdateProfile.blueprint.safeParse({ id, name: null });
		expect(issues).toMatchObject([{ path: ["name"] }]);
	});

	test("the event and the hook of the key see the change (#418)", async () => {
		const { Profiles, UpdateProfile } = parts();
		const { id } = await Profiles.create(full);
		seen.length = 0;
		const command = new UpdateProfile({ id, bio: null });
		await command.execute();
		expect(seen).toEqual([[undefined, "Hello"]]);
		expect(command.pullEvents().map(({ name }) => name)).toEqual([
			"profile.updated",
		]);
	});

	test("a key that is converted is cleared without converting null (#418)", async () => {
		const converted: unknown[] = [];
		class Shout extends propertyOf({
			name: "shout",
			schema: Type.String(),
			default: "A",
		}) {
			static readonly [PropertyInput] = {
				accepts: StringProperty,
				convert: (value: string) => {
					converted.push(value);
					return value.toUpperCase();
				},
			};
		}
		class Motto extends entityOf(
			blueprintOf((ctx) => ({ text: ctx.optionalOf(Shout) })),
			{ change: ["text"] },
		) {}
		const Mottos = repositoryOf({
			entity: Motto,
			provider: inMemoryProvider(),
			actions: ["create", "findById", "update"],
		});
		class UpdateMotto extends StdUseCases.context.update(Mottos) {}
		const { id } = await Mottos.create({ text: "A" });
		const set = await new UpdateMotto({ id, text: "b" }).execute();
		expect(set.item.text).toBe("B");
		const cleared = await new UpdateMotto({ id, text: null }).execute();
		expect(cleared.item.text).toBeUndefined();
		expect(converted).toEqual(["b"]);
	});

	test("the OpenAPI document takes null in the input of update only (#418)", () => {
		const { UpdateProfile } = parts();
		const input = toOpenAPI(UpdateProfile.blueprint) as unknown as {
			properties: Record<string, Record<string, unknown>>;
			required: string[];
		};
		expect(input.required).toEqual(["id"]);
		expect(input.properties.name?.type).toBe("string");
		expect(input.properties.bio?.type).toEqual(["string", "null"]);
		expect(input.properties.level?.type).toEqual(["integer", "null"]);
		expect(input.properties.tags?.anyOf).toMatchObject([
			{ type: "array" },
			{ type: "null" },
		]);
		expect(input.properties.address?.anyOf).toMatchObject([
			{ type: "object" },
			{ type: "null" },
		]);
		const entity = JSON.stringify(toOpenAPI(Profile));
		expect(entity).not.toContain('"null"');
	});

	test("describe says which keys can be cleared (#418)", () => {
		const { Profiles, UpdateProfile } = parts();
		const described = applicationOf({
			name: "profiles",
			entities: { Profile },
			repositories: { Profiles },
			useCases: { UpdateProfile },
		} as never).describe();
		const fields = described.useCases.UpdateProfile?.input as Record<
			string,
			{ clearable?: true }
		>;
		expect(fields.bio?.clearable).toBe(true);
		expect(fields.name?.clearable).toBeUndefined();
	});
});

describe("clearableOf", () => {
	const Input = blueprintOf((ctx) => ({
		note: clearableOf(ctx.string),
		tags: clearableOf(listOf(ctx.string)),
	}));

	test("is optional, takes null and gives it as null, at any count of values (#418)", () => {
		for (let index = 0; index < 20; index++) {
			expect(Input.safeParse({ note: null, tags: null })).toEqual({
				value: { note: null, tags: null },
			});
			expect(Input.safeParse({})).toEqual({ value: {} });
			expect(Input.safeParse({ note: "a" })).toEqual({ value: { note: "a" } });
			expect(Input.safeParse({ note: 1 }).issues).toMatchObject([
				{ path: ["note"] },
			]);
			expect(Input.safeParse({ tags: [null] }).issues).toMatchObject([
				{ path: ["tags", 0] },
			]);
		}
	});

	test("gives the same field for the same field, and itself for a clearable one (#418)", () => {
		const field = Input.properties.note;
		expect(clearableOf(field) as unknown).toBe(field);
		expect(field["~standard"].validate(null)).toEqual({ value: null });
	});

	test("a record and an entity refuse it: null stays refused there (#418)", () => {
		expect(() => recordOf(Input)).toThrow(InvalidRecordDeclaration);
		expect(() => entityOf(Input)).toThrow(InvalidRecordDeclaration);
	});

	test("a record refuses it inside a blueprint it holds, and an item of a list is not a key (#418)", () => {
		expect(() => recordOf(blueprintOf(() => ({ inner: Input })))).toThrow(
			InvalidRecordDeclaration,
		);
		const list = listOf(clearableOf(StringProperty));
		expect(list.safeParse(["a", null]).issues).toMatchObject([{ path: [1] }]);
	});

	test("types the key as the value, null or absent (#418)", () => {
		const value: { note?: string | null; tags?: string[] | null } = (
			Input.safeParse({}) as { value: never }
		).value;
		expect(value).toEqual({});
	});
});
