import { describe, expect, expectTypeOf, test } from "bun:test";
import { Type } from "typebox";
import { compileRoutes } from "../../adapters";
import { problemOf } from "../../core/output/problem";
import {
	blueprintBuilderOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	openapi,
	outputOf,
	propertyOf,
	RepositoryConcurrencyConflict,
	repositoryOf,
	Std,
	StdUseCases,
	toOpenAPI,
} from "../../index";
import { localizedPluginOf } from "../localized";

const I18n = localizedPluginOf({ default: "pt", others: ["en", "es"] });
const blueprintOf = blueprintBuilderOf(Std, I18n);
const Code = propertyOf({
	name: "code",
	schema: Type.String(),
	default: "c",
	sensitive: true,
});

const shape = blueprintOf((ctx) => ({
	slug: ctx.string,
	title: ctx.localizedOf(ctx.text),
	summary: ctx.optionalOf(ctx.localizedOf(ctx.text)),
	code: ctx.localizedOf(Code),
}));
const change = ["slug", "title", "summary", "code"] as const;
class Post extends entityOf(shape, {
	name: "Post",
	change,
	onUpdate: () => PostUpdated,
}) {}
const PostUpdated: EventDefinition = eventOf(
	"post.updated",
	Post,
	async () => {},
);
class Draft extends entityOf(shape, {
	name: "Draft",
	change,
	versioned: true,
}) {}

const values = {
	slug: "a",
	title: { pt: "Olá", en: "Hello" },
	summary: { pt: "Resumo", es: "Resumen" },
	code: { pt: "s" },
};

function parts() {
	const Posts = repositoryOf({
		entity: Post,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});
	class UpdatePost extends StdUseCases.context.update(Posts) {}
	const id = async () => (await Posts.create(new Post(values))).id;
	const read = async (given: string) => (await Posts.findById(given)) as Post;
	return { Posts, UpdatePost, id, read };
}

function drafts() {
	const Drafts = repositoryOf({
		entity: Draft,
		provider: inMemoryProvider(),
		actions: ["create", "findById", "update"],
	});
	class UpdateDraft extends StdUseCases.context.update(Drafts) {}
	return { Drafts, UpdateDraft };
}

describe("the standard update of a localized key", () => {
	test("is documented as some of the languages (#677)", () => {
		const { UpdatePost } = parts();
		const document = outputOf({
			name: "Docs",
			commands: [
				commandOf({ name: "Posts", useCases: { update: UpdatePost } }),
			],
			pipe: [openapi({ info: { title: "t", version: "1" } })],
		}).build();
		const body = document.paths["/posts/update"]?.post as {
			requestBody: {
				content: {
					"application/json": {
						schema: { properties: { title: { required?: string[] } } };
					};
				};
			};
		};
		const { title } =
			body.requestBody.content["application/json"].schema.properties;
		expect(title).toMatchObject({ type: "object" });
		expect(title.required).toBeUndefined();
	});

	test("changes the languages given and keeps the others (#677)", async () => {
		const { UpdatePost, id, read } = parts();
		const post = await id();
		await new UpdatePost({ id: post, title: { en: "Hi" } }).execute();
		expect((await read(post)).title).toEqual({ pt: "Olá", en: "Hi" });
		await new UpdatePost({
			id: post,
			title: { es: "Hola" },
			summary: { pt: "Novo" },
		}).execute();
		const stored = await read(post);
		expect(stored.title).toEqual({ pt: "Olá", en: "Hi", es: "Hola" });
		expect(stored.summary).toEqual({ pt: "Novo", es: "Resumen" });
		expect(stored.slug).toBe("a");
	});

	test("removes an optional language given null (#677)", async () => {
		const { UpdatePost, id, read } = parts();
		const post = await id();
		await new UpdatePost({
			id: post,
			title: { en: null },
			summary: { es: null },
		}).execute();
		const stored = await read(post);
		expect(stored.title).toEqual({ pt: "Olá" });
		expect(stored.summary).toEqual({ pt: "Resumo" });
	});

	test("clears an optional localized key given null, and starts it with the default (#677)", async () => {
		const { UpdatePost, id, read } = parts();
		const post = await id();
		await new UpdatePost({ id: post, summary: null }).execute();
		expect((await read(post)).summary).toBeUndefined();
		await new UpdatePost({ id: post, summary: { en: null } }).execute();
		expect((await read(post)).summary).toBeUndefined();
		const refused = await UpdatePost.run({
			id: post,
			summary: { en: "x" },
		}).catch((error: unknown) => error);
		expect(problemOf(refused, { status: 400 }).issues).toMatchObject([
			{ path: ["summary", "pt"], code: "required" },
		]);
		await new UpdatePost({ id: post, summary: { pt: "De novo" } }).execute();
		expect((await read(post)).summary).toEqual({ pt: "De novo" });
	});

	test("refuses null for the default and an unknown language, writing nothing (#677)", async () => {
		const { UpdatePost, id, read } = parts();
		const post = await id();
		const before = (await read(post)).toJSON();
		expect(
			UpdatePost.blueprint.safeParse({ id: post, title: { pt: null } }).issues,
		).toMatchObject([{ path: ["title", "pt"] }]);
		expect(
			UpdatePost.blueprint.safeParse({ id: post, title: { fr: "x" } }).issues,
		).toMatchObject([{ path: ["title", "fr"], code: "undeclared_key" }]);
		expect(
			UpdatePost.blueprint.safeParse({ id: post, title: { en: " " } }).issues,
		).toMatchObject([{ path: ["title", "en"] }]);
		await expect(
			UpdatePost.run({ id: post, slug: "b", title: { pt: null } } as never),
		).rejects.toMatchObject({
			details: { issues: [{ path: ["title", "pt"] }] },
		});
		expect((await read(post)).toJSON()).toEqual(before);
	});

	test("makes events as an update of any key does (#677)", async () => {
		const { UpdatePost, id } = parts();
		const post = await id();
		const eventsOf = async (input: object) => {
			const command = new UpdatePost({ id: post, ...input });
			await command.execute();
			return command.pullEvents().length;
		};
		expect(await eventsOf({ title: {} })).toBe(await eventsOf({}));
		expect(await eventsOf({ title: { en: "Hello" } })).toBe(
			await eventsOf({ slug: "a" }),
		);
	});

	test("never takes a sensitive localized key (#677)", () => {
		const { UpdatePost } = parts();
		expect(Object.keys(UpdatePost.blueprint.properties)).toEqual([
			"id",
			"slug",
			"title",
			"summary",
		]);
		expect(Post.options.sensitive).toContain("code");
	});

	test("types and documents the input as partial (#677)", () => {
		const { UpdatePost } = parts();
		type Input = ConstructorParameters<typeof UpdatePost>[0];
		expectTypeOf<Input["title"]>().toEqualTypeOf<
			{ pt?: string; en?: string | null; es?: string | null } | undefined
		>();
		expectTypeOf<Input["summary"]>().toEqualTypeOf<
			{ pt?: string; en?: string | null; es?: string | null } | null | undefined
		>();
		expectTypeOf<keyof Input>().toEqualTypeOf<
			"id" | "slug" | "title" | "summary"
		>();
		const document = toOpenAPI({ Update: UpdatePost.blueprint }) as unknown as {
			schemas: Record<
				string,
				{ properties: Record<string, { required?: string[] }> }
			>;
		};
		const { title } = document.schemas.Update?.properties ?? {};
		expect(title).toBeDefined();
		expect(title?.required ?? []).toEqual([]);
	});

	test("keeps the default required on create (#677)", () => {
		const Create = StdUseCases.context.create(
			repositoryOf({ entity: Post, actions: ["create"] }),
		);
		expect(
			Create.blueprint.safeParse({ ...values, title: { en: "x" } }).issues,
		).toMatchObject([{ path: ["title", "pt"] }]);
	});

	test("keeps both languages of two updates at once when versioned (#677)", async () => {
		const { Drafts, UpdateDraft } = drafts();
		const { id } = await Drafts.create(new Draft(values));
		const run = (title: object) =>
			new UpdateDraft({ id, title }).execute().then(
				() => undefined,
				(error: unknown) => error,
			);
		const results = await Promise.all([run({ en: "E" }), run({ es: "S" })]);
		const failed = results.filter((error) => error !== undefined);
		expect(failed).toHaveLength(1);
		expect(failed[0]).toBeInstanceOf(RepositoryConcurrencyConflict);
		// The one refused asks again, and both are there.
		await run(results[0] === undefined ? { es: "S" } : { en: "E" });
		expect(((await Drafts.findById(id)) as Draft).title).toEqual({
			pt: "Olá",
			en: "E",
			es: "S",
		});
	});

	test("writes with the If-Match of an answer in one language (#677)", async () => {
		const { Drafts, UpdateDraft } = drafts();
		const { id } = await Drafts.create(new Draft(values));
		const output = outputOf({
			name: "Api",
			commands: [
				commandOf({ name: "Site", useCases: { update: UpdateDraft } }),
			],
		});
		const { routes } = compileRoutes(
			output.operations,
			{},
			{ output: { name: "Api", statuses: output.statuses } },
			{ source: "test" },
		);
		const write = async (tag: string, en: string) => {
			const result = await (routes[0] as (typeof routes)[number]).handle({
				param: () => undefined,
				query: () => ({}),
				header: (name) =>
					({ "if-match": tag, "content-type": "application/json" })[name],
				text: () => JSON.stringify({ id, title: { en } }),
			});
			return { status: result.status, etag: result.headers.etag };
		};
		expect((await write('"2;en"', "no")).status).toBe(
			(await write('"2"', "no")).status,
		);
		expect((await write('"2;en"', "no")).status).toBe(409);
		expect(await write('"1;en"', "yes")).toEqual({ status: 200, etag: '"2"' });
		expect(((await Drafts.findById(id)) as Draft).title).toEqual({
			pt: "Olá",
			en: "yes",
		});
	});
});
