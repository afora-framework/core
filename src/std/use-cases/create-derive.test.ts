import { describe, expect, expectTypeOf, test } from "bun:test";
import { contractsDocumentOf, problemOf, statusOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	jsonSchemaOf,
	openapi,
	outputOf,
	recordOf,
	repositoryOf,
	toOpenAPI,
	useCaseOf,
} from "../../index";
import { exampleOf, factoryOf } from "../../testing";

class Author extends recordOf(
	blueprintOf((ctx) => ({ name: ctx.text, key: ctx.slug })),
	{ name: "Author", derive: { key: "name" } },
) {}

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		slug: ctx.slug,
		author: Author,
		label: ctx.text,
	})),
	{
		name: "Post",
		unique: ["slug"],
		change: ["title"],
		derive: { slug: "title", label: (value) => `Post: ${value.title}` },
	},
) {}

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text, handle: ctx.slug })),
	{ plugins: (ctx) => [ctx.authenticatable], derive: { handle: "name" } },
) {}

function domain() {
	const Posts = repositoryOf({
		entity: Post,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "findBySlug", "update"],
	});
	const Members = repositoryOf({
		entity: Member,
		provider: inMemoryProvider(),
		actions: ["create", "findByEmail"],
	});
	const Blog = commandOf({
		name: "Blog",
		useCases: (ctx) => ({
			create: ctx.create(Posts),
			register: ctx.register(Members),
			omitted: ctx.create(Posts, { name: "OmittedPost", omit: ["slug"] }),
			hooked: ctx.create(Posts, {
				name: "HookedPost",
				before: ({ input }) => {
					expectTypeOf(input.slug).toEqualTypeOf<string | undefined>();
					return input;
				},
			}),
			byPath: ctx.create(Posts, {
				name: "PostAt",
				route: { method: "put", path: "/posts/{slug}" },
			}),
			custom: useCaseOf({
				name: "Custom",
				blueprint: blueprintOf(() => ({ author: Author })),
				response: blueprintOf(() => ({ author: Author })),
				steps: [{ return: { author: "$input.author" } }],
			}),
		}),
	});
	return { Posts, Members, Blog };
}

const author = { name: "Ana Reis" };

describe("standard use cases of an entity that derives keys", () => {
	test("create gives what the entity gives, a given value kept (#416)", async () => {
		const { Blog, Posts } = domain();
		const { item } = await Blog.run("create", { title: "Olá Mundo", author });
		const built = new Post({ title: "Olá Mundo", author });
		expect([item.slug, item.label, item.author.key]).toEqual([
			built.slug,
			built.label,
			built.author.key,
		]);
		expect(item.slug).toBe("ola-mundo");
		expect((await Posts.findBySlug("ola-mundo"))?.id).toBe(item.id);
		const given = await Blog.run("create", {
			title: "Olá Mundo",
			slug: "custom",
			author,
		});
		expect(given.item.slug).toBe("custom");
		const hooked = await Blog.run("hooked", { title: "A b", author });
		expect(hooked.item.slug).toBe("a-b");
	});

	test("omit takes a derived key, register derives, a path parameter stays required (#416)", async () => {
		const { Blog } = domain();
		const omitted = await Blog.run("omitted", { title: "A b", author });
		expect(omitted.item.slug).toBe("a-b");
		const { item } = await Blog.run("register", {
			name: "Ana Reis",
			email: "ana@example.com",
			password: "Long-enough-password-1",
		});
		expect(item.handle).toBe("ana-reis");
		await expect(
			// @ts-expect-error the path gives the slug
			Blog.run("byPath", { title: "A b", author }),
		).rejects.toThrow('"slug"');
	});

	test("create and register refuse a derived value as invalid input (#416)", async () => {
		const fields = blueprintOf((ctx) => ({
			title: ctx.optional.text,
			slug: ctx.slug,
		}));
		class Note extends entityOf(fields, {
			name: "Note",
			derive: { slug: "title" },
		}) {}
		class Person extends entityOf(fields, {
			name: "Person",
			plugins: (ctx) => [ctx.authenticatable],
			derive: { slug: "title" },
		}) {}
		const provider = inMemoryProvider();
		const Notes = repositoryOf({ entity: Note, provider, actions: ["create"] });
		const People = repositoryOf({
			entity: Person,
			provider,
			actions: ["create", "findByEmail"],
		});
		const Api = commandOf({
			name: "Api",
			useCases: (ctx) => ({
				create: ctx.create(Notes),
				register: ctx.register(People),
				fixed: ctx.create(Notes, { name: "Fixed", values: { slug: "!!!" } }),
			}),
		});
		const login = {
			email: "ana@example.com",
			password: "Long-enough-password-1",
		};
		// biome-ignore lint/suspicious/noExplicitAny: the error of any of them
		const refusal = (run: Promise<unknown>): Promise<any> =>
			run.then(
				() => undefined,
				(error) => error,
			);
		for (const given of [{ title: "!!!" }, {}]) {
			for (const run of [
				Api.run("create", given),
				Api.run("register", { ...login, ...given }),
			]) {
				const error = await refusal(run);
				expect([error.name, statusOf(error)]).toEqual([
					"InvalidUseCaseInput",
					400,
				]);
				expect(
					problemOf(error, { status: 400 }).issues?.map(({ path }) => path),
				).toEqual([["slug"]]);
			}
		}
		// A value the use case fixes is not the caller's.
		expect(statusOf(await refusal(Api.run("fixed", { title: "x" })))).toBe(500);
	});

	test("OpenAPI requires a derived key in what is sent, not in what is given (#416)", () => {
		const { Blog } = domain();
		const output = outputOf({
			name: "Doc",
			commands: [Blog],
			pipe: [openapi({ info: { title: "Blog", version: "1.0.0" } })],
		});
		const document = JSON.parse(JSON.stringify(output.build()));
		const bodyOf = (path: string) =>
			document.paths[path].post.requestBody.content["application/json"].schema;
		expect(document.components.schemas.Author.required).toEqual([
			"name",
			"key",
		]);
		expect(document.components.schemas.Post.required).toContain("slug");
		const create = bodyOf("/blog/create");
		expect(create.required).toEqual(["title", "author"]);
		expect(create.properties.author.required).toEqual(["name"]);
		expect(bodyOf("/blog/custom").properties.author.required).toEqual(["name"]);

		expect(toOpenAPI(Author).required).toEqual(["name", "key"]);
		expect(toOpenAPI(Author, { input: true }).required).toEqual(["name"]);
		// The whole value, which a table is made from.
		expect(jsonSchemaOf(Author).required).toEqual(["name", "key"]);
	});

	test("the contracts carry the copies, a function cannot be written (#416)", () => {
		const { Blog } = domain();
		const output = outputOf({ name: "Api", commands: [Blog] });
		const document = contractsDocumentOf(output.operations, {
			contracts: { access: "all" },
		}) as never as {
			entities: Record<string, object>;
			records: Record<string, object>;
		};
		expect(document.entities.Post).toHaveProperty("derive", { slug: "title" });
		expect(document.records.Author).toHaveProperty("derive", { key: "name" });
	});

	test("describe shows what is derived, a function as opaque (#416)", () => {
		class Plain extends recordOf(blueprintOf((ctx) => ({ a: ctx.text }))) {}
		const { entities, records } = applicationOf({
			name: "blog",
			entities: { Post },
			records: { Author, Plain },
		}).describe();
		expect(entities?.Post?.derive).toEqual({
			slug: "title",
			label: { kind: "opaque" },
		});
		expect(records?.Author?.derive).toEqual({ key: "name" });
		expect(records?.Plain).not.toHaveProperty("derive");
	});

	test("the sample of a derived key is that of its source (#416)", () => {
		const input = exampleOf(blueprintOf(() => ({ author: Author })));
		expect(input).toEqual({ author: { name: "Demo" } });

		const posts = factoryOf(Post);
		const [first, second] = [posts.build(), posts.build()];
		expect(first.slug).toBe(new Post({ title: first.title, author }).slug);
		expect(first.label).toBe(`Post: ${first.title}`);
		expect(first.author.key).toBe("demo");
		expect(second.slug).not.toBe(first.slug);
		expect(posts.build({ title: "Olá Mundo" }).slug).toBe("ola-mundo");
		expect(posts.build({ slug: "given" }).slug).toBe("given");
		expect(posts.input()).not.toHaveProperty("slug");
		expect(() => posts.input({ title: 1 as never })).toThrow("title");
	});

	test("an entity that derives keys keeps its plugins (#416)", () => {
		class Article extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
			{
				plugins: (ctx) => [ctx.publishable, ctx.taggable],
				derive: { slug: "title" },
			},
		) {}
		const article = new Article({ title: "A b" });
		expect(article.slug).toBe("a-b");
		expect(article.publish().isPublished).toBe(true);
	});
});
