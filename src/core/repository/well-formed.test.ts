import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	InvalidRepositoryIncrement,
	InvalidRepositoryPatch,
	InvalidRepositoryQuery,
	inMemoryProvider,
	repositoryOf,
} from "../../index";

class Note extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		tags: ctx.listOf(ctx.string),
		views: ctx.integer,
	})),
	{ name: "Note", change: ["title", "views"] },
) {}

const notes = () =>
	repositoryOf({
		entity: Note,
		provider: inMemoryProvider(),
		actions: [
			"create",
			"update",
			"patch",
			"patchMany",
			"increment",
			"findMany",
			"count",
		],
	});

/** Half of a surrogate pair. */
const half = "a\ud800";

describe("a string that is not well formed (#893)", () => {
	test("is refused by every write", async () => {
		const Notes = notes();
		const input = { title: "ok", tags: ["ok"], views: 0 };
		const note = await Notes.create(input);
		await expect(Notes.create({ ...input, title: half })).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		await expect(Notes.create({ ...input, tags: [half] })).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		note.change.title(half);
		await expect(Notes.update(note)).rejects.toThrow(InvalidRepositoryQuery);
		await expect(Notes.patch(note.id, { title: half })).rejects.toThrow(
			InvalidRepositoryPatch,
		);
		await expect(
			Notes.patchMany({
				where: { title: "ok" },
				set: { title: half },
				limit: 5,
			}),
		).rejects.toThrow(InvalidRepositoryPatch);
		await expect(
			Notes.increment(
				"01890000-0000-7000-8000-000000000001",
				{ views: 1 },
				{ create: { title: half, tags: [] } },
			),
		).rejects.toThrow(InvalidRepositoryIncrement);
		expect(await Notes.count()).toBe(1);
	});

	test("is refused in a where", async () => {
		const Notes = notes();
		for (const where of [
			{ title: half },
			{ title: { in: ["ok", half] } },
			{ or: [{ title: "ok" }, { title: half }] },
		]) {
			await expect(Notes.findMany({ where })).rejects.toThrow(
				InvalidRepositoryQuery,
			);
		}
		expect(await Notes.findMany({ where: { title: "😀" } })).toEqual([]);
	});
});

describe("an id that is not a well formed string (#893)", () => {
	const Notes = () =>
		repositoryOf({
			entity: Note,
			provider: inMemoryProvider(),
			deletion: "soft",
			actions: ["findById", "patch", "increment", "delete", "restore"],
		});
	const calls = {
		findById: () => Notes().findById(half),
		patch: () => Notes().patch(half, { title: "ok" }),
		increment: () => Notes().increment(half, { views: 1 }),
		"increment with create": () =>
			Notes().increment(
				half,
				{ views: 1 },
				{ create: { title: "ok", tags: [] } },
			),
		delete: () => Notes().delete(half),
		restore: () => Notes().restore(half),
	};

	for (const [name, call] of Object.entries(calls)) {
		test(`is refused by ${name} (#893)`, async () => {
			const error = await call().then(
				() => undefined,
				(thrown: unknown) => thrown,
			);
			expect(error).toBeInstanceOf(InvalidRepositoryQuery);
			const { details } = error as { details: { issues?: unknown[] } };
			expect(details.issues).toMatchObject([{ path: ["id"] }]);
		});
	}
});
