import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	recordOf,
} from "@afora/core";
import { Value } from "typebox/value";
import {
	compactSpec,
	ExtractionError,
	extractSpec,
	generate,
	generateClient,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

// biome-ignore lint/suspicious/noExplicitAny: specs are edited into invalid ones, and applications loaded dynamically
type Any = any;

const blog = {
	version: 1,
	name: "blog",
	output: { dir: "src/domain" },
	provider: "inMemory",
	records: {
		Author: {
			fields: { name: "text", key: "slug", pin: "string" },
			sensitive: ["pin"],
			derive: { key: "name" },
		},
		Plain: { fields: { note: "text" } },
	},
	entities: {
		Post: {
			fields: {
				author: "Author",
				byline: "text",
				path: "text",
				room: "string?",
				slug: "slug",
				tags: "text[]",
				title: "text",
			},
			derive: { slug: "title", path: "slug", byline: "author.name" },
		},
	},
	repositories: {
		Posts: { entity: "Post", actions: ["create", "findById", "findBySlug"] },
	},
	useCases: {
		CreatePost: { generic: "create", repository: "Posts" },
	},
	commands: { Blog: { useCases: { create: "CreatePost" } } },
} as unknown as Spec;

/** The spec with `edit` applied, and its issues as `code path`. */
function issuesOf(edit: (spec: Any) => void): string[] {
	const spec = structuredClone(blog) as Any;
	edit(spec);
	return validateSpec(spec).map(
		(issue) => `${issue.code} ${issue.path.join("/")}`,
	);
}

const deriving = (derive: unknown) =>
	issuesOf((spec) => {
		spec.entities.Post.derive = derive;
	});

describe("derive in afora.json", () => {
	test("is valid in a record and in an entity, in the JSON Schema too (#416)", () => {
		expect(validateSpec(blog)).toEqual([]);
		expect(Value.Check(specSchema, blog)).toBe(true);
		const wrong = structuredClone(blog) as Any;
		wrong.records.Author.derive.key = { import: "./x.ts#y" };
		expect(Value.Check(specSchema, wrong)).toBe(false);
	});

	test("generates the option, runs, and comes back unchanged (#416)", async () => {
		const files = generate(blog);
		const entities = files.find(({ path }) => path.endsWith("entities.ts"));
		expect(entities?.contents.replace(/\s+/g, " ")).toContain(
			'derive: { byline: "author.name", path: "slug", slug: "title" }',
		);
		const dir = await makeProject(files);
		projects.push(dir);
		const { App }: Any = await import(join(dir, "src/domain/index.ts"));
		const extracted = extractSpec(App, { outputDir: "src/domain" });
		expect(normalizeSpec(extracted)).toEqual(normalizeSpec(blog));
		expect(generate(extracted)).toEqual(files);
		expect((compactSpec(blog) as Any).entities.Post.derive).toEqual({
			byline: "author.name",
			path: "slug",
			slug: "title",
		});
		const { item } = await App.commands.Blog.run("create", {
			title: "Olá Mundo",
			tags: [],
			author: { name: "Ana Reis", pin: "1" },
		});
		expect([item.slug, item.path, item.byline, item.author.key]).toEqual([
			"ola-mundo",
			"ola-mundo",
			"Ana Reis",
			"ana-reis",
		]);
	});

	test("a spec without it generates what it did, an empty one included (#416)", () => {
		const without = structuredClone(blog) as Any;
		delete without.entities.Post.derive;
		delete without.records.Author.derive;
		const text = JSON.stringify(generate(without));
		expect(text).not.toContain("derive");
		without.entities.Post.derive = {};
		expect(JSON.stringify(generate(without))).toBe(text);
	});

	test("a function is reported as not portable (#416)", () => {
		class Post extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, label: ctx.text })),
			{ derive: { label: (value) => `Post: ${value.title}` } },
		) {}
		class Tag extends recordOf(
			blueprintOf((ctx) => ({ name: ctx.text, label: ctx.text })),
			{ derive: { label: (value) => value.name } },
		) {}
		for (const settings of [{ entities: { Post } }, { records: { Tag } }]) {
			const app = applicationOf({
				name: "blog",
				provider: inMemoryProvider(),
				...settings,
			} as never);
			expect(() => extractSpec(app)).toThrow(ExtractionError);
			expect(() => extractSpec(app)).toThrow(
				/derives "label" with a function.*not portable/,
			);
		}
	});

	test("what the declaration refuses is an issue at its key (#416)", () => {
		const at = "entities/Post/derive";
		expect(deriving({ nope: "title" })).toEqual([`unknown_field ${at}/nope`]);
		expect(deriving({ slug: "nope" })).toEqual([`unknown_field ${at}/slug`]);
		expect(deriving({ byline: "author.nope" })).toEqual([
			`unknown_field ${at}/byline`,
		]);
		expect(deriving({ byline: "author.__proto__" })).toEqual([
			`unknown_field ${at}/byline`,
		]);
		expect(deriving({ slug: "slug" })).toEqual([`invalid_derive ${at}/slug`]);
		expect(deriving({ slug: "path", path: "slug" })).toEqual([
			`invalid_derive ${at}/slug`,
		]);
		expect(deriving({ id: "title" })).toEqual([`invalid_derive ${at}/id`]);
		expect(deriving({ slug: "createdAt" })).toEqual([
			`invalid_derive ${at}/slug`,
		]);
		expect(deriving({ slug: "tags.0" })).toEqual([`invalid_derive ${at}/slug`]);
		expect(deriving({ slug: "title.x" })).toEqual([
			`invalid_derive ${at}/slug`,
		]);
		expect(deriving(["slug"])).toEqual([`invalid_derive ${at}`]);
		expect(deriving({ slug: { import: "./x.ts#y" } })).toEqual([
			`invalid_derive ${at}/slug`,
		]);
	});

	test("a sensitive source needs a sensitive key, and a tenant is never derived (#416)", () => {
		expect(deriving({ byline: "author.pin" })).toEqual([
			"invalid_derive entities/Post/derive/byline",
		]);
		expect(
			issuesOf((spec) => {
				spec.entities.Post.derive = { byline: "author.pin" };
				spec.entities.Post.sensitive = ["byline"];
			}),
		).toEqual([]);
		expect(
			issuesOf((spec) => {
				spec.entities.Post.fields.room = "string";
				spec.entities.Post.derive = { room: "title" };
				spec.repositories.Posts.scope = { key: "room", context: "room" };
			}),
		).toContain("invalid_scope repositories/Posts/scope/key");
	});

	test("the client may leave a derived key out of what it gives, and reads it in what it receives (#416)", () => {
		const spec = structuredClone(blog) as Any;
		spec.useCases.SignUp = {
			input: { fields: { author: "Author", plain: "Plain" } },
			response: { fields: { author: "Author", plain: "Plain" } },
			route: { method: "post", path: "/authors" },
			implementation: { import: "./sign-up.ts#SignUp" },
		};
		const [contracts] = generateClient(spec).files;
		const text = contracts?.contents.replace(/\s+/g, " ") ?? "";
		expect(text).toContain("export const AuthorInput = blueprintOf(");
		expect(text).toContain("key: ctx.optional.slug");
		expect(text).toContain("key: ctx.slug");
		expect(text).toContain("author: AuthorInput, plain: Plain");
		expect(text).toContain("author: Author, plain: Plain");
		expect(text).not.toContain("PlainInput");
	});
});
