import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	repositoryOf,
	useCaseOf,
} from "../../../index";
import { invalidStep, RUNNERS } from "./steps.fixtures";

class Key extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		status: ctx.enumOf(["queued", "running"]),
		lastUsedAt: ctx.optional.dateTime,
		revokedAt: ctx.optional.dateTime,
		owner: ctx.string,
	})),
	{
		name: "Key",
		change: ["name", "status", "lastUsedAt", "revokedAt"],
	},
) {}

const NotQueued = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "NotQueued",
	message: "Not queued.",
});
const NOW = "2026-12-22T10:00:00.000Z";
const make = () =>
	repositoryOf({ entity: Key, actions: ["create", "findById", "patch"] });
const Input = blueprintOf((ctx) => ({
	id: ctx.optional.string,
	at: ctx.optional.dateTime,
	status: ctx.optional.string,
}));
const Done = blueprintOf((ctx) => ({ done: ctx.boolean }));

describe.each(RUNNERS)("the step patch, on %s", (_, { stepsCase }) => {
	const caseOf = (
		keys: ReturnType<typeof make>,
		step: object,
		after: readonly object[] = [
			{
				cases: "$patched",
				present: [{ return: { done: true } }],
				absent: [{ return: { done: false } }],
			},
		],
	) =>
		stepsCase({
			blueprint: Input,
			dependencies: { keys },
			response: Done,
			errors: [NotQueued],
			steps: [
				{
					patch: "keys",
					id: "$input.id",
					set: { lastUsedAt: "$input.at" },
					as: "patched",
					...step,
				},
				...after,
			],
		} as never) as unknown as new (
			input: object,
		) => { execute(): Promise<unknown> };

	const seeded = async () => {
		const keys = make();
		const { id } = await keys.create({
			name: "one",
			status: "queued",
			owner: "ana",
		});
		return { keys, id };
	};

	test("stores the keys of set when where matches, and binds the entity or undefined (#608)", async () => {
		const { keys, id } = await seeded();
		const Take = caseOf(keys, {
			set: { status: "running", lastUsedAt: "$input.at" },
			where: { status: "queued", revokedAt: null },
		});
		const runs = await Promise.all(
			Array.from({ length: 5 }, () => new Take({ id, at: NOW }).execute()),
		);
		expect(runs.filter((run) => (run as { done: boolean }).done)).toHaveLength(
			1,
		);
		const key = await keys.findById(id);
		expect([key?.status, key?.lastUsedAt]).toEqual(["running", NOW]);
		const Ensured = caseOf(keys, { where: { status: "queued" } }, [
			{ ensure: "exists", value: "$patched", error: NotQueued },
			{ return: { done: true } },
		]);
		await expect(new Ensured({ id, at: NOW }).execute()).rejects.toThrow(
			NotQueued,
		);
	});

	test("$now and a computed value are values of set and where (#608)", async () => {
		const { keys, id } = await seeded();
		const before = new Date().toISOString();
		const Use = caseOf(keys, {
			set: {
				lastUsedAt: "$now",
				name: { expr: { concat: ["k-", "$input.id"] } },
			},
			where: { status: { expr: { coalesce: ["$input.status", "queued"] } } },
		});
		expect(await new Use({ id }).execute()).toMatchObject({ done: true });
		const key = await keys.findById(id);
		expect(key?.name).toBe(`k-${id}`);
		expect((key?.lastUsedAt as string) >= before).toBe(true);
	});

	test("a value left out keeps its key, and null clears it (#608)", async () => {
		const { keys, id } = await seeded();
		const Use = caseOf(keys, {
			set: { name: "two", lastUsedAt: "$input.at" },
		});
		await new Use({ id, at: NOW }).execute();
		await new Use({ id }).execute();
		expect((await keys.findById(id))?.lastUsedAt).toBe(NOW);
		await new (caseOf(keys, { set: { lastUsedAt: null } }))({ id }).execute();
		expect((await keys.findById(id))?.lastUsedAt).toBeUndefined();
	});

	test("a reference of where, or the id, that gives nothing matches no entity (#608)", async () => {
		const { keys, id } = await seeded();
		for (const where of [
			{ revokedAt: "$input.at" },
			{ status: "$input.status" },
			{ status: { in: "$input.status" } },
			{ status: { in: ["$input.status"] } },
		]) {
			const Take = caseOf(keys, { set: { name: "taken" }, where });
			expect(await new Take({ id }).execute()).toEqual({ done: false });
		}
		const Use = caseOf(keys, { set: { name: "taken" } });
		expect(await new Use({}).execute()).toEqual({ done: false });
		expect((await keys.findById(id))?.name).toBe("one");
	});

	test("what is wrong in one is refused at declaration, where it is (#608)", () => {
		const wrong = (step: object, keys: unknown = make()) => {
			const { code, pointer } = invalidStep(() =>
				caseOf(keys as ReturnType<typeof make>, step),
			) as { code: string; pointer?: string };
			return pointer === undefined ? code : `${code} ${pointer}`;
		};
		expect(wrong({ set: { owner: "bia" } })).toBe(
			"invalid_change_key /set/owner",
		);
		expect(wrong({ set: { nope: 1 } })).toBe("invalid_change_key /set/nope");
		expect(wrong({ set: { name: null } })).toBe("invalid_step /set/name");
		expect(wrong({ set: {} })).toBe("invalid_step /set");
		expect(wrong({ set: "$input" })).toBe("invalid_step /set");
		expect(wrong({ where: "$input" })).toBe("invalid_step /where");
		expect(wrong({ where: { nope: 1 } })).toBe("unknown_key /where/nope");
		expect(wrong({ where: { status: "$input.nope" } })).toBe("unknown_key");
		expect(wrong({ value: 1 })).toBe("invalid_step");
		expect(
			wrong({}, repositoryOf({ entity: Key, actions: ["findById"] })),
		).toBe("unknown_action");
	});
});

test("describe gives the step as declared (#608)", () => {
	const keys = make();
	const step = {
		patch: "keys",
		id: "$input.id",
		set: { lastUsedAt: "$input.at" },
		where: { status: "queued", revokedAt: null },
		as: "patched",
	} as const;
	const Use = useCaseOf({
		name: "Use",
		blueprint: Input,
		response: Done,
		dependencies: { keys },
		steps: [step, { return: { done: true } }],
	});
	const app = applicationOf({
		name: "keys",
		entities: { Key },
		repositories: { Keys: keys },
		commands: { Keys: commandOf({ name: "Keys", useCases: { use: Use } }) },
	} as never);
	expect(JSON.stringify(app.describe())).toContain(JSON.stringify(step));
});

test("strictSteps checks the id, set and where of a patch, and types what it binds (#608)", () => {
	const keys = make();
	class Use extends useCaseOf({
		name: "Use",
		blueprint: blueprintOf((ctx) => ({ id: ctx.string, n: ctx.integer })),
		response: blueprintOf(() => ({ key: Key })),
		dependencies: { keys },
		errors: [NotQueued],
		strictSteps: true,
		steps: [
			{
				patch: "keys",
				id: "$input.id",
				set: { status: "running", lastUsedAt: null },
				where: { status: { in: ["queued"] }, revokedAt: null },
				as: "patched",
			},
			{ ensure: "exists", value: "$patched", error: NotQueued },
			{ return: { key: "$patched" } },
		],
	}) {}
	expectTypeOf<Use>().not.toBeNever();
	const refused = () => {
		useCaseOf({
			name: "Use",
			blueprint: blueprintOf((ctx) => ({ id: ctx.string, n: ctx.integer })),
			response: Done,
			dependencies: { keys },
			strictSteps: true,
			steps: [
				{
					patch: "keys",
					id: "$input.id",
					// @ts-expect-error a number is no status
					set: { status: "$input.n" },
				},
				{ return: { done: true } },
			],
		});
	};
	expect(refused).not.toThrow();
});
