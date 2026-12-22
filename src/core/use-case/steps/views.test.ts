import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
	useCaseOf as strictUseCaseOf,
	viewOf,
} from "../../../index";
import { InvalidCredentials, invalidStep, RUNNERS } from "./steps.fixtures";

class Author extends entityOf(blueprintOf((ctx) => ({ name: ctx.string }))) {}
class Entry extends entityOf(
	blueprintOf((ctx) => ({
		slug: ctx.string,
		data: blueprintOf((data) => ({ title: data.string })),
		author: Author,
	})),
) {}

const AuthorView = viewOf(Author, { name: "$.name" });
const EntryView = viewOf(Entry, {
	slug: "$.slug",
	title: "$.data.title",
	author: { view: AuthorView, of: "$.author" },
});
const Listed = blueprintOf((ctx) => ({
	total: ctx.integer,
	items: ctx.listOf(EntryView),
}));

const Authors = repositoryOf({
	entity: Author,
	actions: ["create", "findById"],
});
const Entries = repositoryOf({
	entity: Entry,
	actions: ["create", "findById", "findMany", "count"],
	relations: [Authors],
});
const dependencies = { entries: Entries };
const Input = blueprintOf((ctx) => ({ id: ctx.string }));

const view = (slug: string) => ({
	slug,
	title: slug.toUpperCase(),
	author: { name: "Ana" },
});

async function seeded() {
	const app = applicationOf({
		name: "blog",
		provider: inMemoryProvider(),
		entities: { Author, Entry },
		repositories: { Authors, Entries },
	});
	const { Authors: authors, Entries: entries } = app.repositories;
	const author = await authors.create({ name: "Ana" });
	const made = [];
	for (const slug of ["a", "b"]) {
		made.push(
			await entries.create({
				slug,
				data: { title: slug.toUpperCase() },
				author,
			}),
		);
	}
	return { entries, first: made[0] as Entry };
}

describe.each(RUNNERS)("return of a view, on %s", (_, { useCaseOf }) => {
	test("applies it to a value (#354)", async () => {
		const { entries, first } = await seeded();
		class Show extends useCaseOf({
			name: "Show",
			blueprint: Input,
			response: EntryView,
			dependencies,
			strictSteps: true,
			errors: [InvalidCredentials],
			steps: [
				{ find: "entries.findById", args: ["$input.id"], as: "entry" },
				{ ensure: "exists", value: "$entry", error: InvalidCredentials },
				{ return: { view: EntryView, of: "$entry" } },
			],
		}) {}
		expect(
			await new Show({ id: first.id }).execute({ entries } as never),
		).toEqual(view("a"));
	});

	test("applies it to each item of a list, below a mapping (#354)", async () => {
		const { entries } = await seeded();
		class List extends useCaseOf({
			name: "List",
			blueprint: blueprintOf(() => ({})),
			response: Listed,
			dependencies,
			strictSteps: true,
			steps: [
				{
					find: "entries.findMany",
					args: [{ orderBy: [{ key: "slug", direction: "asc" }] }],
					as: "entries",
				},
				{ find: "entries.count", as: "total" },
				{
					return: {
						total: "$total",
						items: { view: EntryView, of: "$entries" },
					},
				},
			],
		}) {}
		expect(await new List({}).execute({ entries } as never)).toEqual({
			total: 2,
			items: [view("a"), view("b")],
		});
	});
});

describe("a view in return", () => {
	test("of is checked by strictSteps and at declaration (#354)", () => {
		const settings = {
			name: "Show",
			blueprint: Input,
			response: EntryView,
			dependencies,
		} as const;
		strictUseCaseOf({
			...settings,
			strictSteps: true,
			steps: [
				// @ts-expect-error the input is not an entry
				{ return: { view: EntryView, of: "$input.id" } },
			],
		});
		strictUseCaseOf({
			...settings,
			errors: [InvalidCredentials],
			strictSteps: true,
			steps: [
				{
					find: "entries.findById",
					args: ["$input.id"],
					as: "entry",
				},
				{ ensure: "exists", value: "$entry", error: InvalidCredentials },
				// @ts-expect-error the response is another view
				{ return: { view: AuthorView, of: "$entry.author" } },
			],
		});
		const found = invalidStep(() =>
			strictUseCaseOf({
				...settings,
				steps: [{ return: { view: EntryView, of: "$nothing" } }],
			}),
		);
		expect(JSON.stringify(found)).toContain("nothing");
	});

	test("a source that may be missing fits an optional field of the response (#354)", async () => {
		class Maybe extends strictUseCaseOf({
			name: "Maybe",
			strictSteps: true,
			blueprint: Input,
			response: blueprintOf((ctx) => ({ entry: ctx.optionalOf(EntryView) })),
			dependencies,
			steps: [
				{
					find: "entries.findById",
					args: ["$input.id"],
					as: "entry",
				},
				{ return: { entry: { view: EntryView, of: "$entry" } } },
			],
		}) {}
		const entries = { findById: async () => undefined };
		const { id } = new Author({ name: "x" });
		expect({ ...(await new Maybe({ id }).execute({ entries })) }).toEqual({});
		strictUseCaseOf({
			name: "Needed",
			strictSteps: true,
			blueprint: Input,
			response: blueprintOf(() => ({ entry: EntryView })),
			dependencies,
			steps: [
				{
					find: "entries.findById",
					args: ["$input.id"],
					as: "entry",
				},
				// @ts-expect-error the response needs it
				{ return: { entry: { view: EntryView, of: "$entry" } } },
			],
		});
	});

	test("a mapping with a key view stays a mapping (#354)", async () => {
		class Plain extends strictUseCaseOf({
			name: "Plain",
			blueprint: Input,
			response: blueprintOf((ctx) => ({ view: ctx.string, of: ctx.string })),
			steps: [{ return: { view: "$input.id", of: "x" } }],
		}) {}
		expect(await new Plain({ id: "1" }).execute({})).toEqual({
			view: "1",
			of: "x",
		});
	});

	test("describe() gives it by name, and one that is not registered is refused (#354)", () => {
		class Show extends strictUseCaseOf({
			name: "Show",
			blueprint: Input,
			response: EntryView,
			dependencies,
			steps: [
				{ find: "entries.findById", args: ["$input.id"], as: "entry" },
				{ return: { view: EntryView, of: "$entry" } },
			],
		}) {}
		const base = {
			name: "blog",
			entities: { Author, Entry },
			repositories: { Authors, Entries },
			useCases: { Show },
		};
		const described = applicationOf({
			...base,
			blueprints: { AuthorView, EntryView },
		}).describe();
		const { implementation } = described.useCases.Show as {
			implementation: unknown;
		};
		expect(implementation).toMatchObject({
			steps: [{}, { return: { view: "EntryView", of: "$entry" } }],
		});
		expect(() => applicationOf(base)).toThrow("a view, in blueprints");
	});
});
