import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	configure,
	entityOf,
	Id,
	InvalidApplicationDeclaration,
	resetRuntime,
	useCaseOf,
} from "../index";
import { testApplicationOf } from "./application";
import { sequentialIds } from "./ids";

const Title = blueprintOf((ctx) => ({ title: ctx.text }));
class Note extends entityOf(Title) {}
class AddNote extends useCaseOf({
	name: "AddNote",
	blueprint: Title,
	response: blueprintOf(() => ({ note: Note })),
}) {
	override async execute() {
		return { note: new Note(this.input) };
	}
}
const App = applicationOf({
	name: "notes",
	entities: { Note },
	useCases: { AddNote },
});

afterEach(() => resetRuntime());

describe("sequentialIds", () => {
	test("gives valid UUID v7 forms, numbered from 1 (#310)", () => {
		const next = sequentialIds();
		const ids = [next(), next(), next()];
		expect(ids).toEqual([
			"00000000-0000-7000-8000-000000000001",
			"00000000-0000-7000-8000-000000000002",
			"00000000-0000-7000-8000-000000000003",
		]);
		for (const id of ids) expect(Id.safeParse(id).issues).toBeUndefined();
	});

	test("gives the same ids in the same order in two runs (#310)", () => {
		const run = () => {
			const next = sequentialIds();
			return Array.from({ length: 12 }, () => next());
		};
		expect(run()).toEqual(run());
		expect(run()[11]).toBe("00000000-0000-7000-8000-000000000012");
	});
});

describe("testApplicationOf({ ids })", () => {
	test("gives each application its own counter (#310)", async () => {
		await using first = await testApplicationOf(App, { ids: sequentialIds() });
		await using second = await testApplicationOf(App, {
			ids: sequentialIds(),
		});

		const a1 = await first.run(AddNote, { title: "a" });
		const a2 = await first.run(AddNote, { title: "b" });
		const b1 = await second.run(AddNote, { title: "c" });
		expect([a1.note.id, a2.note.id, b1.note.id]).toEqual([
			"00000000-0000-7000-8000-000000000001",
			"00000000-0000-7000-8000-000000000002",
			"00000000-0000-7000-8000-000000000001",
		]);
	});

	test("does not leak into the process, before or after it stops (#310)", async () => {
		configure({ idGenerator: () => "01a173d2-051c-77bb-8166-a371e999573e" });
		{
			await using app = await testApplicationOf(App, {
				ids: sequentialIds(),
			});
			const { note } = await app.run(AddNote, { title: "a" });
			expect(note.id).toBe("00000000-0000-7000-8000-000000000001");
			expect(new Note({ title: "outside" }).id).toBe(
				"01a173d2-051c-77bb-8166-a371e999573e",
			);
		}
		expect(new Note({ title: "after" }).id).toBe(
			"01a173d2-051c-77bb-8166-a371e999573e",
		);
	});

	test("refuses ids together with runtime.idGenerator, and ids that are not a function (#310)", async () => {
		await expect(
			testApplicationOf(App, {
				ids: sequentialIds(),
				runtime: { idGenerator: sequentialIds() },
			}),
		).rejects.toThrow(InvalidApplicationDeclaration);
		await expect(testApplicationOf(App, { ids: "x" as never })).rejects.toThrow(
			InvalidApplicationDeclaration,
		);
	});

	test("refuses runtime: null with ids, as without them (#310)", async () => {
		await expect(
			testApplicationOf(App, { ids: sequentialIds(), runtime: null as never }),
		).rejects.toThrow(InvalidApplicationDeclaration);
	});

	test("keeps each counter apart when runs of two ids apps and a plain one interleave (#310)", async () => {
		configure({ idGenerator: () => "01a173d2-051c-77bb-8166-a371e999573e" });
		await using first = await testApplicationOf(App, { ids: sequentialIds() });
		await using second = await testApplicationOf(App, {
			ids: sequentialIds(),
		});
		await using plain = await testApplicationOf(App);

		const runs = await Promise.all(
			[1, 2, 3].flatMap((n) => [
				first.run(AddNote, { title: `first ${n}` }),
				second.run(AddNote, { title: `second ${n}` }),
				plain.run(AddNote, { title: `plain ${n}` }),
			]),
		);
		const ids = (prefix: string) =>
			runs
				.map(({ note }) => note)
				.filter((note) => note.title.startsWith(prefix))
				.map((note) => note.id)
				.sort();
		expect(ids("first")).toEqual([
			"00000000-0000-7000-8000-000000000001",
			"00000000-0000-7000-8000-000000000002",
			"00000000-0000-7000-8000-000000000003",
		]);
		expect(ids("second")).toEqual(ids("first"));
		expect(new Set(ids("plain"))).toEqual(
			new Set(["01a173d2-051c-77bb-8166-a371e999573e"]),
		);
	});
});
