import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	type EventDefinition,
	entityOf,
	eventOf,
} from "@afora/core";
import { Value } from "typebox/value";
import {
	compactSpec,
	ExtractionError,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specGraphOf,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

/** A blog whose posts raise `published` and `renamed` with a payload, and `removed` whole. */
const blog: Spec = {
	version: 1,
	name: "blog",
	output: { dir: "src/domain" },
	provider: "main",
	providers: { main: "inMemory" },
	delivery: { provider: "main" },
	subscriptions: {
		noteOnPublished: {
			on: "Post.published",
			run: "Desk.note",
			input: { postId: "$event.postId", city: "$event.city" },
		},
	},
	records: {
		Address: {
			fields: { city: "text", door: "text?" },
			sensitive: ["door"],
		},
	},
	blueprints: {
		PostPublished: { fields: { postId: "id", title: "text", city: "text" } },
	},
	entities: {
		Post: {
			fields: {
				title: "text",
				subtitle: "text?",
				phone: "text",
				views: "integer",
				address: "Address",
			},
			sensitive: ["phone"],
			change: ["title"],
			events: {
				onCreate: {
					name: "published",
					payload: "PostPublished",
					from: { postId: "id", city: "address.city" },
				},
				onUpdate: [
					{
						name: "renamed",
						handler: { import: "../events#onRenamed" },
						payload: {
							fields: { id: "id", title: "text", at: "dateTime" },
						},
						from: { at: "updatedAt" },
					},
				],
				onDelete: "removed",
			},
		},
		Note: { fields: { postId: "text", city: "text" } },
	},
	repositories: {
		Posts: { entity: "Post", actions: ["create", "update", "findById"] },
		Notes: { entity: "Note", actions: ["create", "findMany"] },
	},
	useCases: {
		CreatePost: { generic: "create", repository: "Posts" },
		UpdatePost: { generic: "update", repository: "Posts" },
		CreateNote: { generic: "create", repository: "Notes" },
	},
	commands: {
		Blog: {
			useCases: { create: "CreatePost", update: "UpdatePost" },
			transaction: true,
		},
		Desk: { useCases: { note: "CreateNote" } },
	},
};
const EVENTS_TS = `
export const seen: unknown[] = [];
export const onRenamed = async (
	post: { readonly title: string },
	{ payload }: { readonly payload: { readonly title: string } },
): Promise<void> => {
	seen.push([post.title, payload.title]);
};
`;

// biome-ignore lint/suspicious/noExplicitAny: a spec under edition
type Any = any;
const edit = (change: (spec: Any) => void): Spec => {
	const spec = structuredClone(blog);
	change(spec);
	return spec;
};
const published = (spec: Any) => spec.entities.Post.events.onCreate;
const codes = (spec: unknown) =>
	validateSpec(spec).map(({ code, path }) => `${code}@${path.join(".")}`);

describe("an event with a payload in afora.json: validation (#417)", () => {
	test("a payload by name or in place is valid, and fits the schema (#417)", () => {
		expect(validateSpec(blog)).toEqual([]);
		expect(Value.Check(specSchema, blog)).toBe(true);
	});

	const AT = "entities.Post.events.onCreate";
	const cases: [string, (event: Any, spec: Any) => void, string][] = [
		[
			"names no blueprint",
			(e) => (e.payload = "Nope"),
			`unknown_blueprint@${AT}.payload`,
		],
		[
			"names an entity",
			(e) => (e.payload = "Note"),
			`wrong_kind@${AT}.payload`,
		],
		[
			"has a key of no type",
			(e) => (e.payload = { fields: { id: "nope" } }),
			`unknown_type@${AT}.payload.fields.id.type`,
		],
		[
			"takes a key the entity does not have",
			(e) => delete e.from.postId,
			`unknown_field@${AT}.payload`,
		],
		[
			"takes a path the entity does not have",
			(e) => (e.from.city = "address.town"),
			`unknown_field@${AT}.from.city`,
		],
		[
			"fills a key it does not have",
			(e) => (e.from.other = "title"),
			`unknown_key@${AT}.from.other`,
		],
		[
			"takes a function",
			(e) => (e.from.city = { import: "./x#y" }),
			`invalid_event_payload@${AT}.from.city`,
		],
		[
			"takes a sensitive key",
			(e) => (e.from.title = "phone"),
			`invalid_event_payload@${AT}.from.title`,
		],
		[
			"takes a sensitive key inside an object",
			(e) => (e.from.title = "address.door"),
			`invalid_event_payload@${AT}.from.title`,
		],
		[
			"takes a value that may be missing",
			(e) => (e.from.title = "subtitle"),
			`invalid_event_payload@${AT}.from.title`,
		],
		[
			"takes a value of another type",
			(e) => (e.from.title = "views"),
			`invalid_event_payload@${AT}.from.title`,
		],
		[
			"has a from and no payload",
			(e) => delete e.payload,
			`invalid_event_payload@${AT}.from`,
		],
		["has an unknown key", (e) => (e.form = {}), `unknown_key@${AT}.form`],
		[
			"is another one in another cycle",
			(_e, s) => (s.entities.Post.events.onDelete = "published"),
			"event_conflict@entities.Post.events.onDelete",
		],
	];
	for (const [name, change, code] of cases) {
		test(`a payload that ${name} is refused (#417)`, () => {
			expect(codes(edit((spec) => change(published(spec), spec)))).toContain(
				code,
			);
		});
	}

	test("a subscription reads the payload, not the entity (#417)", () => {
		for (const key of ["id", "phone", "address"]) {
			expect(
				codes(
					edit((spec) => {
						spec.subscriptions.noteOnPublished.input.city = `$event.${key}`;
					}),
				),
			).toEqual(["unknown_key@subscriptions.noteOnPublished.input.city"]);
		}
	});
});

describe("an event with a payload in afora.json: the code (#417)", () => {
	test("from names only the keys that differ, in the canonical form (#417)", () => {
		const spec = edit((s) => {
			published(s).from.title = "title";
		});
		expect(normalizeSpec(spec)).toEqual(normalizeSpec(blog));
		expect(
			compactSpec(
				normalizeSpec(
					edit((s) => {
						published(s).payload = { fields: { title: { type: "text" } } };
						published(s).from = { title: "title" };
						s.subscriptions = undefined;
					}),
				),
			).entities?.Post?.events?.onCreate,
		).toEqual([{ name: "published", payload: { fields: { title: "text" } } }]);
	});

	test("a spec whose events have no payload generates the code it did (#417)", () => {
		const code = generate(
			edit((s) => {
				s.entities.Post.events = { onCreate: ["published"] };
				s.subscriptions = undefined;
			}),
		)
			.map(({ contents }) => contents)
			.join("\n");
		expect(code).toContain('published: eventOf("published", Post)');
	});

	test("the graph says the entity uses the blueprint of its payload (#417)", () => {
		const post = specGraphOf(blog).get("Post");
		expect(JSON.stringify(post)).toContain("PostPublished");
	});

	test("the generated code compiles, runs, and is extracted back to the same spec (#417)", async () => {
		const dir = await makeProject(generate(blog), {
			"src/events.ts": EVENTS_TS,
		});
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		const { seen } = (await import(join(dir, "src/events.ts"))) as Any;
		expect(
			normalizeSpec(
				extractSpec(App, {
					imports: { "entities.Post.events.renamed": "../events#onRenamed" },
				}) as Spec,
			),
		).toEqual(normalizeSpec({ ...blog, output: undefined } as Spec));

		const { item } = await App.commands.Blog.run("create", {
			title: "First",
			phone: "555",
			views: 0,
			address: { city: "Recife", door: "7B" },
		});
		expect(await App.deliveries.drain()).toMatchObject({ done: 1, dead: 0 });
		const notes = await App.repositories.Notes.findMany();
		expect(notes[0].toJSON()).toMatchObject({
			postId: item.id,
			city: "Recife",
		});
		await App.commands.Blog.run("update", { id: item.id, title: "Second" });
		expect(seen).toEqual([["Second", "Second"]]);
	}, 120_000);

	test("a payload taken with a function is not portable (#417)", () => {
		class Thing extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.text })),
			{
				name: "Thing",
				emits: () => [Moved],
			},
		) {}
		const Moved: EventDefinition = eventOf("moved", Thing, {
			payload: blueprintOf((ctx) => ({ name: ctx.text })),
			from: ({ name }) => ({ name }),
		});
		const app = applicationOf({ name: "a", entities: { Thing } });
		expect(() => extractSpec(app)).toThrow(ExtractionError);
		expect(() => extractSpec(app)).toThrow("not portable");
	});
});

/** Notes brought back, whose `back` runs `Desk.seen` with the date of the restore. */
const desk = (events: Any): Spec =>
	({
		version: 1,
		name: "desk",
		output: { dir: "src/domain" },
		provider: "main",
		providers: { main: "inMemory" },
		delivery: { provider: "main" },
		subscriptions: {
			seeBack: {
				on: "Note.back",
				run: "Desk.seen",
				input: { noteId: "$event.id", at: "$event.updatedAt" },
			},
		},
		entities: {
			Note: { fields: { title: "text" }, events },
			Seen: { fields: { noteId: "text", at: "dateTime" } },
		},
		repositories: {
			Notes: {
				entity: "Note",
				deletion: "soft",
				actions: ["create", "findById", "delete", "restore"],
			},
			Seens: { entity: "Seen", actions: ["create", "findMany"] },
		},
		useCases: {
			RestoreNote: { generic: "restore", repository: "Notes" },
			CreateSeen: { generic: "create", repository: "Seens" },
		},
		commands: {
			Desk: {
				useCases: { restore: "RestoreNote", seen: "CreateSeen" },
				transaction: true,
			},
		},
	}) as unknown as Spec;

describe("onRestore in afora.json (#913)", () => {
	test("onRestore validates, generates, extracts back and type-checks (#913)", async () => {
		const spec = desk({ onRestore: "back" });
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		const dir = await makeProject(generate(spec));
		projects.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
		expect(
			normalizeSpec(extractSpec(App) as Spec).entities?.Note?.events,
		).toEqual(normalizeSpec(spec).entities?.Note?.events);
	}, 120_000);

	test.each([
		["$event.updatedAt of a restored event is a date", { onRestore: "back" }],
		[
			"an event of onUpdate and onRestore keeps updatedAt",
			{ onUpdate: "back", onRestore: "back" },
		],
	])(
		"%s (#913)",
		async (_, events) => {
			const spec = desk(events);
			expect(validateSpec(spec)).toEqual([]);
			const dir = await makeProject(generate(spec));
			projects.push(dir);
			const { App } = (await import(join(dir, "src/domain/index.ts"))) as Any;
			const { id } = await App.repositories.Notes.create({ title: "a" });
			await App.repositories.Notes.delete(id);
			await App.commands.Desk.run("restore", { id });
			expect((await App.deliveries.drain()).done).toBe(1);
			const [seen] = await App.repositories.Seens.findMany();
			const note = await App.repositories.Notes.findById(id);
			expect(seen.toJSON()).toMatchObject({ noteId: id, at: note.updatedAt });
		},
		120_000,
	);

	test("a payload takes updatedAt from the cycles that both set it (#913)", () => {
		const back = {
			name: "back",
			payload: { fields: { id: "id", at: "dateTime" } },
			from: { at: "updatedAt" },
		};
		const of = (events: Record<string, unknown>) => {
			const spec = desk(events) as Any;
			spec.subscriptions.seeBack.input.at = "$event.at";
			return codes(spec);
		};
		expect(of({ onRestore: back })).toEqual([]);
		expect(of({ onUpdate: back, onRestore: back })).toEqual([]);
		expect(of({ onDelete: back, onRestore: back })).not.toEqual([]);
	});
});
