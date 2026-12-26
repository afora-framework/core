import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	Password,
	repositoryOf,
	resourceOf,
} from "../../index";

const open = { public: true } as const;
const signed = { context: { userId: "subject" } } as const;

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		body: ctx.string,
		tenantId: ctx.string,
		ownerId: ctx.string,
		pin: ctx.optional.string,
	})),
	{
		name: "Post",
		sensitive: ["pin"],
		change: ["title"],
		expires: { after: { days: 1 } },
		formulas: (ctx) => [
			ctx.searchable({ keys: ["title", "body"], language: "portuguese" }),
		],
	},
) {}

const actions = ["search", "create", "delete", "findById"] as const;

const blogOf = () => {
	const provider = inMemoryProvider();
	const Posts = repositoryOf({
		entity: Post,
		actions,
		provider,
		deletion: "soft",
		scope: { key: "tenantId", context: "tenantId" },
	});
	const Blog = commandOf({
		name: "Blog",
		context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
		useCases: resourceOf(Posts, {
			path: "/posts",
			actions: ["create", "delete", "get"],
			access: open,
		}),
	});
	return { provider, Posts, Blog };
};

const post = (title: string, more: object = {}) => ({
	title,
	body: "corpo",
	ownerId: "ana",
	...more,
});

describe("searchable", () => {
	test("gives the index, the use case and its route, and describe shows them (#662)", () => {
		const { Posts, Blog } = blogOf();
		const described = applicationOf({
			name: "app",
			entities: { Post },
			repositories: { Posts },
			commands: { Blog },
		}).describe();
		expect(described.repositories.Posts?.indexes.words).toMatchObject({
			where: [],
			search: ["title", "body"],
			language: "portuguese",
			origin: { formula: "searchable" },
		});
		expect(JSON.stringify(described)).toContain('"path":"/posts/search"');
	});

	test("a row of another tenant, a deleted or expired one and a sensitive value never reach a result (#662)", async () => {
		const { Posts, Blog, provider } = blogOf();
		const at = (tenantId: string) => ({ context: { tenantId } });
		const run = (
			name: "create" | "search" | "delete",
			input: object,
			tenant = "a",
		) => Blog.run(name, input as never, at(tenant) as never) as Promise<never>;
		const make = async (title: string, more: object, tenant = "a") =>
			(
				(await run("create", post(title, more), tenant)) as {
					item: { id: string };
				}
			).item.id;
		await make("agulha minha", {});
		await make("agulha alheia", {}, "b");
		const deleted = await make("agulha apagada", {});
		await run("delete", { id: deleted });
		const expired = await make("agulha vencida", {});
		await provider.patch?.(
			{
				entity: Post,
				name: "Posts",
				unique: ["id"],
				scope: { key: "tenantId", value: "a" },
			} as never,
			expired,
			{ expiresAt: "2020-01-01T00:00:00.000Z" },
		);
		const titles = async (q: string, tenant?: string) =>
			(
				(await run("search", { q }, tenant)) as {
					items: { title: string }[];
					total: number;
				}
			).items.map(({ title }) => title);
		// Each would be found, were it not left out.
		expect(await titles("agulha")).toEqual(["agulha minha"]);
		expect(await titles("agulha", "b")).toEqual(["agulha alheia"]);
		expect(await titles("apagada")).toEqual([]);
		expect(await titles("vencida")).toEqual([]);
		expect(await titles("alheia")).toEqual([]);
	});

	test("a sensitive key, a key of another type and none are refused (#662)", () => {
		const Fields = blueprintOf((ctx) => ({
			name: ctx.string,
			pin: ctx.string,
			age: ctx.integer,
			password: Password,
		}));
		const over =
			(...keys: string[]) =>
			() =>
				entityOf(Fields, {
					sensitive: ["pin"],
					formulas: (ctx) => [ctx.searchable({ keys })],
				});
		expect(over("name")).not.toThrow();
		expect(over("pin")).toThrow(/pin/);
		expect(over("password")).toThrow(/password/);
		expect(over("age")).toThrow(/age/);
		expect(over("nope")).toThrow(/nope/);
		expect(over()).toThrow(/keys/);
	});

	test("the access has to be said, and owner searches only what the caller owns (#662)", async () => {
		class Note extends entityOf(
			blueprintOf((ctx) => ({ text: ctx.string, ownerId: ctx.string })),
			{
				name: "Note",
				formulas: (ctx) => [
					ctx.searchable({
						keys: ["text"],
						excerpts: true,
						owner: { context: "userId" },
					}),
				],
			},
		) {}
		const Notes = repositoryOf({ entity: Note, actions: ["search", "create"] });
		const of = (access?: object) =>
			commandOf({
				name: "Desk",
				useCases: resourceOf(Notes, {
					path: "/notes",
					actions: [],
					...(access === undefined ? {} : { access }),
				} as never) as never,
			});
		expect(() => of()).toThrow(/access/);
		expect(() => of(open)).toThrow(/public/);
		await Notes.create({ text: "a word", ownerId: "ana" });
		await Notes.create({ text: "my word", ownerId: "bia" });
		const found = (await of(signed).run(
			"search" as never,
			{ q: "Word" } as never,
			{ context: { userId: "ana" } } as never,
		)) as unknown as {
			items: { text: string }[];
			excerpts: { text: string; marks: unknown }[];
		};
		expect(found.items.map(({ text }) => text)).toEqual(["a word"]);
		expect(found.excerpts).toMatchObject([
			{ text: "a word", marks: [{ start: 2, end: 6 }] },
		]);
	});

	test("any q is a valid search, and one too long is an invalid input (#662)", async () => {
		const { Blog } = blogOf();
		const run = (q: string) =>
			Blog.run("search", { q }, { context: { tenantId: "a" } } as never);
		for (const q of ["", " ", '"', "a OR", "(*", "!", "\0", "\ud800", ":*"])
			expect(await run(q)).toMatchObject({ total: 0 });
		for (const q of ["a".repeat(201), "\u{1F600}".repeat(150)])
			await expect(run(q)).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
			});
	});
});
