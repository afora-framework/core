import { describe, expect, test } from "bun:test";
import { type TNumber, type TSchema, Type } from "typebox";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	eventOf,
	Integer,
	InvalidRepositoryDeclaration,
	InvalidRepositoryIncrement,
	InvalidRepositoryPatch,
	InvalidRepositoryQuery,
	inMemoryProvider,
	moneyOf,
	propertyOf,
	RepositoryLimitExceeded,
	repositoryOf,
	useCaseOf,
} from "../../index";
import type { IRepositoryProvider } from "./types/repository.interface";

/* Writes over many rows: `patchMany`, `incrementMany` and `deleteMany` (#664). */

const ACTIONS = [
	"create",
	"findById",
	"findMany",
	"patchMany",
	"incrementMany",
	"deleteMany",
] as const;

class Task extends entityOf(
	blueprintOf((ctx) => ({
		list: ctx.string,
		slug: ctx.string,
		status: ctx.string,
		note: ctx.optional.string,
		tries: ctx.optional.integer,
		until: ctx.optional.dateTime,
	})),
	{
		change: ["status", "note", "tries", "slug"],
		unique: ["slug"],
		versioned: true,
		expires: { at: "until" },
	},
) {}

const tasksOf = (deletion: "hard" | "soft" = "soft") =>
	repositoryOf({ entity: Task, actions: ACTIONS, deletion });

let made = 0;
const task = (
	given: Partial<{
		list: string;
		status: string;
		note: string;
		tries: number;
		until: string;
	}> = {},
) => new Task({ list: "a", status: "open", slug: `s${++made}`, ...given });

test("patchMany stores the values in every row that matches, and no other (#664)", async () => {
	const Tasks = tasksOf();
	const rows = [
		task({ note: "x" }),
		task(),
		task({ status: "done" }),
		task({ list: "b" }),
	];
	for (const row of rows) await Tasks.create(row);
	expect(
		await Tasks.patchMany({
			where: { list: "a", status: { not: "done" } },
			set: { status: "late", note: null },
			limit: 2,
		}),
	).toEqual({ count: 2 });
	const [first, , done, other] = await Promise.all(
		rows.map(({ id }) => Tasks.findById(id)),
	);
	expect(first).toMatchObject({ status: "late", version: 2 });
	expect(first?.note).toBeUndefined();
	expect(first?.updatedAt).toBeString();
	expect(done).toMatchObject({ status: "done", version: 1 });
	expect(other).toMatchObject({ status: "open", version: 1 });
	expect(other?.updatedAt).toBeUndefined();
});

test("incrementMany adds to every row that matches (#664)", async () => {
	const Tasks = tasksOf();
	const rows = [task({ tries: 2 }), task(), task({ list: "b" })];
	for (const row of rows) await Tasks.create(row);
	expect(
		await Tasks.incrementMany({
			where: { list: "a" },
			by: { tries: 3 },
			limit: 9,
		}),
	).toEqual({ count: 2 });
	const found = await Promise.all(rows.map(({ id }) => Tasks.findById(id)));
	expect(found.map((row) => [row?.tries, row?.version])).toEqual([
		[5, 2],
		[3, 2],
		[undefined, 1],
	]);
});

test("deleteMany deletes softly or for good, as delete does (#664)", async () => {
	for (const deletion of ["hard", "soft"] as const) {
		const Tasks = tasksOf(deletion);
		const rows = [task(), task(), task({ list: "b" })];
		for (const row of rows) await Tasks.create(row);
		expect(await Tasks.deleteMany({ where: { list: "a" }, limit: 2 })).toEqual({
			count: 2,
		});
		expect((await Tasks.findMany()).map(({ list }) => list)).toEqual(["b"]);
		const kept = await Tasks.findMany({ withDeleted: true });
		expect(kept).toHaveLength(deletion === "soft" ? 3 : 1);
		if (deletion === "soft") {
			expect(
				kept.filter(({ isDeleted }) => isDeleted).map(({ version }) => version),
			).toEqual([2, 2]);
			// What is deleted already is not reached again.
			expect(
				await Tasks.deleteMany({ where: { list: "a" }, limit: 2 }),
			).toEqual({ count: 0 });
		}
	}
});

test("past the limit nothing changes (#664)", async () => {
	const Tasks = tasksOf();
	for (let index = 0; index < 3; index++) await Tasks.create(task());
	const before = (await Tasks.findMany()).map((row) => row.toJSON());
	const where = { list: "a" };
	for (const write of [
		() => Tasks.patchMany({ where, set: { status: "x" }, limit: 2 }),
		() => Tasks.incrementMany({ where, by: { tries: 1 }, limit: 2 }),
		() => Tasks.deleteMany({ where, limit: 2 }),
	]) {
		const error = await write().catch((thrown) => thrown);
		expect(error).toBeInstanceOf(RepositoryLimitExceeded);
		expect(error.message).toContain("more than 2 rows");
	}
	expect((await Tasks.findMany()).map((row) => row.toJSON())).toEqual(before);
});

test("a where that is missing or empty is refused, and so is no limit (#664)", async () => {
	const Tasks = tasksOf();
	const saved = task();
	await Tasks.create(saved);
	for (const options of [
		undefined,
		{},
		{ limit: 5 },
		{ where: undefined, limit: 5 },
		{ where: {}, limit: 5 },
		{ where: [], limit: 5 },
		{ where: "all", limit: 5 },
		{ where: { or: [{}] }, limit: 5 },
		{ where: { list: "a" } },
		{ where: { list: "a" }, limit: 0 },
		{ where: { list: "a" }, limit: 1.5 },
		{ where: { list: "a" }, limit: 10_001 },
		{ where: { list: "a" }, limit: Number.POSITIVE_INFINITY },
		{ where: { list: "a" }, limit: 5, withDeleted: true },
		{ where: { nope: 1 }, limit: 5 },
	]) {
		await expect(Tasks.deleteMany(options as never)).rejects.toBeInstanceOf(
			InvalidRepositoryQuery,
		);
		await expect(
			Tasks.patchMany({
				set: { status: "x" },
				...(options as object),
			} as never),
		).rejects.toBeInstanceOf(InvalidRepositoryQuery);
	}
	// A missing value matches nothing, and never everything.
	for (const where of [
		{ list: undefined },
		{ list: null },
		{ list: { in: [] } },
		{ list: { not: undefined } },
		{ or: [] },
	]) {
		expect(await Tasks.deleteMany({ where: where as never, limit: 5 })).toEqual(
			{ count: 0 },
		);
	}
	expect(await Tasks.findById(saved.id)).toBeDefined();
});

test("what it stores is checked: change keys, values, and no unique key (#664)", async () => {
	const Tasks = tasksOf();
	const base = { where: { list: "a" }, limit: 5 };
	for (const set of [
		{},
		undefined,
		{ list: "b" },
		{ status: 1 },
		{ status: null },
		{ version: 9 },
	]) {
		await expect(
			Tasks.patchMany({ ...base, set } as never),
		).rejects.toBeInstanceOf(InvalidRepositoryPatch);
	}
	await expect(
		Tasks.patchMany({ ...base, set: { slug: "x" } }),
	).rejects.toThrow('"slug", which is unique');
	for (const by of [{}, { status: 1 }, { tries: 0.5 }, { tries: "1" }]) {
		await expect(
			Tasks.incrementMany({ ...base, by } as never),
		).rejects.toBeInstanceOf(InvalidRepositoryIncrement);
	}
});

test("incrementMany that takes a key of one row out of its bounds writes none (#664)", async () => {
	class Item extends entityOf(
		blueprintOf((ctx) => ({
			stock: ctx.integer.with({ min: 0, max: 10 }),
			share: ctx.number.with({ exclusiveMin: 0, exclusiveMax: 1 }),
			size: ctx.optional.number,
			made: ctx.optional.integer,
		})),
		{ change: ["stock", "share", "size", "made"] },
	) {}
	const Items = repositoryOf({
		entity: Item,
		actions: ["create", "findMany", "incrementMany"],
	});
	for (const stock of [2, 5]) {
		await Items.create(
			new Item({ stock, share: 0.5, size: 1.7e308, made: 2 ** 53 - 2 }),
		);
	}
	const add = (by: object) =>
		Items.incrementMany({ where: { share: 0.5 }, by, limit: 9 });
	for (const by of [
		{ stock: -3 },
		{ stock: 6 },
		{ share: -0.5 },
		{ share: 0.5 },
		{ size: 1.7e308 },
		{ made: 2 },
	]) {
		const [key] = Object.keys(by);
		const error = await add(by).catch((thrown) => thrown);
		expect(error).toBeInstanceOf(InvalidRepositoryIncrement);
		expect(error.message).toContain(`"${key}" of an entity out of`);
	}
	expect((await Items.findMany()).map(({ stock }) => stock)).toEqual([2, 5]);
	// To the bound itself, and back.
	expect(await add({ stock: -2 })).toEqual({ count: 2 });
	expect(await add({ stock: 7 })).toEqual({ count: 2 });
	expect((await Items.findMany()).map(({ stock }) => stock)).toEqual([7, 10]);
});

test("incrementMany takes a key only when every sum in its bounds is a value of it (#664)", async () => {
	class Port extends Integer {
		static override safeParse(value: unknown): never {
			return super.safeParse(value) as never;
		}
	}
	const number = (schema: TSchema) =>
		propertyOf({ name: "own", schema: schema as TNumber, default: 0 });
	const fields = blueprintOf((ctx) => ({
		plain: ctx.optional.number.with({ description: "x", examples: [1] }),
		packs: ctx.integer.with({ multipleOf: 5, max: 100 }),
		both: ctx.number.with({ multipleOf: 2 }).with({ multipleOf: 3 }),
		price: moneyOf({ currency: "BRL", min: 0 }),
		cents: ctx.number.with({ min: 0, multipleOf: 0.01 }),
		mixed: ctx.number.with({ multipleOf: 2 }).with({ multipleOf: 0.5 }),
		listed: number(Type.Number({ enum: [0, 1, 5] })),
		fixed: number(Type.Literal(0)),
		negated: number(Type.Number({ not: { const: 3 } })),
		refined: number(Type.Refine(Type.Number(), (value) => value !== 3)),
		after: propertyOf({
			name: "after",
			schema: Type.Number(),
			default: 0,
			afterHandle: (value) => Math.round(value),
		}),
		before: propertyOf({
			name: "before",
			schema: Type.Number(),
			default: 0,
			preHandle: (value) => Math.abs(value),
		}),
		parsed: Port,
	}));
	const taken = ["plain", "packs", "both", "price"];
	const refused = Object.keys(fields.properties).filter(
		(key) => !taken.includes(key),
	);
	class Item extends entityOf(fields, {
		name: "Item",
		change: [...taken, ...refused] as never,
	}) {}
	const Items = repositoryOf({
		entity: Item,
		actions: ["create", "findMany", "incrementMany"],
	});
	const zeros = Object.fromEntries(
		[...taken, ...refused].map((key) => [key, 0]),
	);
	await Items.create(new Item(zeros as never));
	const add = (by: object) =>
		Items.incrementMany({ where: { packs: { gte: 0 } }, by, limit: 9 });
	for (const key of refused) {
		const error = await add({ [key]: 6 }).catch((thrown) => thrown);
		expect(error).toBeInstanceOf(InvalidRepositoryQuery);
		expect(error.message).toContain("write each entity");
	}
	for (const by of [{ packs: 3 }, { both: 2 }, { both: 3 }, { packs: 105 }]) {
		await expect(add(by)).rejects.toBeInstanceOf(InvalidRepositoryIncrement);
	}
	// A multiple is exact only up to the integers a number holds.
	await expect(add({ both: 6 * 2 ** 52 })).rejects.toBeInstanceOf(
		InvalidRepositoryIncrement,
	);
	expect(await add({ plain: 0.1, packs: 10, both: 6, price: 250 })).toEqual({
		count: 1,
	});
	const [item] = await Items.findMany();
	expect([item?.plain, item?.packs, item?.both, item?.price]).toEqual([
		0.1, 10, 6, 250,
	]);
});

test("an expired row is not reached (#664)", async () => {
	const Tasks = tasksOf();
	await Tasks.create(task({ until: "2020-01-01T00:00:00.000Z" }));
	await Tasks.create(task({ until: "2999-01-01T00:00:00.000Z" }));
	expect(
		await Tasks.patchMany({
			where: { list: "a" },
			set: { status: "x" },
			limit: 1,
		}),
	).toEqual({ count: 1 });
	const all = await Tasks.findMany({
		withExpired: true,
		orderBy: [{ key: "until" }],
	});
	expect(all.map(({ status }) => status)).toEqual(["open", "x"]);
});

describe("tenants", () => {
	class Note extends entityOf(
		blueprintOf((ctx) => ({
			projectId: ctx.string,
			text: ctx.string,
			n: ctx.integer,
		})),
		{ change: ["text", "n"] },
	) {}
	test("the rows of another tenant are never written (#664)", async () => {
		const Notes = repositoryOf({
			entity: Note,
			actions: [
				"create",
				"findMany",
				"patchMany",
				"incrementMany",
				"deleteMany",
			],
			scope: { key: "projectId", context: "projectId" },
		});
		const Context = blueprintOf((ctx) => ({ projectId: ctx.string }));
		const runOf = (work: (notes: typeof Notes) => Promise<unknown>) =>
			class extends useCaseOf({
				name: "Work",
				blueprint: blueprintOf(() => ({})),
				response: blueprintOf(() => ({})),
				context: Context,
				dependencies: { notes: Notes },
			}) {
				async execute(
					{ notes }: { notes: typeof Notes } = this.dependencies as never,
				) {
					await work(notes);
					return {};
				}
			};
		const as = (
			projectId: string,
			work: (notes: typeof Notes) => Promise<unknown>,
		) => runOf(work).run({}, { context: { projectId } } as never);
		for (const projectId of ["p1", "p2"]) {
			await as(projectId, (notes) =>
				notes.create(new Note({ projectId, text: "t", n: 1 })),
			);
		}
		const where = { text: "t" };
		await as("p1", async (notes) => {
			expect(await notes.patchMany({ where, set: { n: 5 }, limit: 1 })).toEqual(
				{ count: 1 },
			);
			expect(
				await notes.incrementMany({ where, by: { n: 1 }, limit: 1 }),
			).toEqual({ count: 1 });
			// One that names another tenant finds nothing, in a branch too.
			for (const other of [
				{ projectId: "p2" },
				{ or: [{ projectId: "p2" }] },
			]) {
				expect(await notes.deleteMany({ where: other, limit: 9 })).toEqual({
					count: 0,
				});
			}
		});
		await as("p2", async (notes) => {
			expect((await notes.findMany()).map(({ n }) => n)).toEqual([1]);
			expect(
				await notes.deleteMany({
					where: { or: [{ text: "t" }, { n: 6 }] },
					limit: 1,
				}),
			).toEqual({ count: 1 });
		});
		await as("p1", async (notes) => {
			expect((await notes.findMany()).map(({ n }) => n)).toEqual([6]);
		});
		// Outside of a call there is no tenant to write for.
		await expect(Notes.deleteMany({ where, limit: 9 })).rejects.toThrow();
	});
});

describe("what would be left out is refused when it is declared (#664)", () => {
	const Fields = blueprintOf((ctx) => ({ name: ctx.string }));
	const declare =
		(entity: never, action: string, provider?: IRepositoryProvider) => () =>
			repositoryOf({
				entity,
				actions: [action] as never,
				...(provider && { provider }),
			});

	test("an entity with events", () => {
		class Told extends entityOf(Fields, {
			change: ["name"],
			onUpdate: () => updated,
		}) {}
		const updated: ReturnType<typeof eventOf> = eventOf(
			"told.updated",
			Told,
			async () => {},
		);
		class Gone extends entityOf(Fields, {
			change: ["name"],
			onDelete: () => deleted,
		}) {}
		const deleted: ReturnType<typeof eventOf> = eventOf(
			"gone.deleted",
			Gone,
			async () => {},
		);
		expect(declare(Told as never, "patchMany")).toThrow("has onUpdate");
		expect(declare(Told as never, "incrementMany")).toThrow("has onUpdate");
		expect(declare(Told as never, "deleteMany")).not.toThrow();
		expect(declare(Gone as never, "deleteMany")).toThrow("has onDelete");
		expect(declare(Gone as never, "patchMany")).not.toThrow();
	});

	test("a class with a rule of its own", () => {
		class Ruled extends entityOf(Fields, { change: ["name"] }) {
			protected override onDestroy() {}
		}
		class Set_ extends entityOf(Fields, { change: ["name"] }) {
			protected override onSet() {
				return undefined as never;
			}
		}
		expect(declare(Ruled as never, "deleteMany")).toThrow("declares onDestroy");
		expect(declare(Set_ as never, "patchMany")).toThrow("declares onSet");
		expect(declare(Set_ as never, "incrementMany")).toThrow(
			'"incrementMany" writes without reading',
		);
	});

	test("a provider that does not write many at once", () => {
		const { writeMany: _, ...plain } = inMemoryProvider() as never as Record<
			string,
			unknown
		>;
		const provider = { ...plain, capabilities: { patch: true } } as never;
		class Plain extends entityOf(Fields, { change: ["name"] }) {}
		for (const action of ["patchMany", "deleteMany"]) {
			expect(declare(Plain as never, action, provider)).toThrow(
				InvalidRepositoryDeclaration,
			);
			expect(declare(Plain as never, action, provider)).toThrow(
				"capabilities.many",
			);
		}
	});
});

test("deleteMany of an entity with children is refused by the application (#664)", () => {
	class Folder extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
	class File extends entityOf(
		blueprintOf((ctx) => ({ folderId: ctx.string })),
	) {}
	const Folders = repositoryOf({
		entity: Folder,
		actions: ["create", "deleteMany", "delete"],
	});
	const Files = repositoryOf({
		entity: File,
		actions: ["create", "delete"],
		parents: { folderId: { repository: Folders, onDelete: "cascade" } },
	});
	expect(() =>
		applicationOf({
			name: "files",
			entities: { Folder, File },
			repositories: { Folders, Files },
		}),
	).toThrow('"deleteMany" of FolderRepository does not reach the children');
});

test("the types ask for a where and a limit (#664)", () => {
	const Tasks = tasksOf();
	const calls = () => [
		// @ts-expect-error no where
		Tasks.deleteMany({ limit: 1 }),
		// @ts-expect-error no limit
		Tasks.deleteMany({ where: { list: "a" } }),
		// @ts-expect-error "list" is not in change
		Tasks.patchMany({ where: { list: "a" }, set: { list: "b" }, limit: 1 }),
		// @ts-expect-error "status" is no number
		Tasks.incrementMany({ where: { list: "a" }, by: { status: 1 }, limit: 1 }),
	];
	expect(calls).toBeFunction();
});
