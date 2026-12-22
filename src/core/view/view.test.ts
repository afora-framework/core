import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	inMemoryProvider,
	recordOf,
	repositoryOf,
	useCaseOf,
	viewOf,
} from "../../index";
import { InvalidViewDeclaration, InvalidViewValue } from "./exceptions";

class Author extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		email: ctx.string,
		password: ctx.password,
	})),
	{ sensitive: ["email"] },
) {}
const Data = blueprintOf((ctx) => ({
	title: ctx.string,
	tags: ctx.listOf(ctx.string),
	summary: ctx.optional.string,
}));
class Post extends entityOf(
	blueprintOf((ctx) => ({
		slug: ctx.string,
		data: Data,
		author: Author,
		reviewer: ctx.optionalOf(Author),
		meta: ctx.json,
	})),
) {}

const hash = `$argon2id$v=19$m=8,t=1,p=1$${"c2FsdHNhbHQ"}$${"aGFzaGhhc2g"}`;
const authorOf = (name: string) =>
	new Author({ name, email: `${name}@a.dev`, password: hash });
const postOf = (slug = "hi", more: object = {}) =>
	new Post({
		slug,
		data: { title: "Hi", tags: ["a", "b"] },
		author: authorOf("ana"),
		meta: { views: 3 },
		...more,
	});

/** The reason `viewOf` refuses what `declare` declares. */
function refusalOf(declare: () => unknown): string {
	try {
		declare();
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidViewDeclaration);
		return (error as Error).message;
	}
	throw new Error("The view was declared.");
}

describe("viewOf", () => {
	const AuthorView = viewOf(Author, { id: "$.id", name: "$.name" });

	test("a view of an entity holds the values at its paths (#354)", () => {
		const PostView = viewOf(Post, {
			id: "$.id",
			title: "$.data.title",
			author: "$.author.name",
			first: "$.data.tags.0",
			updatedAt: "$.updatedAt",
		});
		const post = postOf();
		const view = PostView.present(post);
		const title: string = view.title;
		const first: string | undefined = view.first;
		expect([title, first]).toEqual(["Hi", "a"]);
		expect(view as object).toEqual({
			id: post.id,
			title: "Hi",
			author: "ana",
			first: "a",
			updatedAt: post.toJSON().updatedAt,
		});
		expect(Object.isFrozen(view)).toBe(true);
	});

	test("a view of a list holds the view of each item (#354)", () => {
		const View = viewOf(Post, { slug: "$.slug" });
		expect(View.present([postOf("a"), postOf("b")])).toEqual([
			{ slug: "a" },
			{ slug: "b" },
		]);
	});

	test("a field is a nested view of a value, or of each item of a list (#354)", () => {
		class Team extends recordOf(
			blueprintOf((ctx) => ({ lead: Author, members: ctx.listOf(Author) })),
		) {}
		const TeamView = viewOf(Team, {
			lead: { view: AuthorView, of: "$.lead" },
			members: { view: AuthorView, of: "$.members" },
		});
		const lead = authorOf("ana");
		const member = authorOf("bia");
		const view = TeamView.present(new Team({ lead, members: [member] }));
		const name: string | undefined = view.members[0]?.name;
		expect(name).toBe("bia");
		expect(view).toEqual({
			lead: { id: lead.id, name: "ana" },
			members: [{ id: member.id, name: "bia" }],
		});
	});

	test("a field is optional when something on its path may be missing (#354)", () => {
		const View = viewOf(Post, {
			reviewer: "$.reviewer.name",
			nested: { view: AuthorView, of: "$.reviewer" },
			summary: "$.data.summary",
			views: "$.meta.views",
		});
		expect(View.present(postOf()) as object).toEqual({ views: 3 });
		expect(View.safeParse({}).issues).toBeUndefined();
		const reviewer = authorOf("bia");
		expect(View.present(postOf("hi", { reviewer })) as object).toEqual({
			reviewer: "bia",
			nested: { id: reviewer.id, name: "bia" },
			views: 3,
		});
	});

	test("a field is what a function gives of values of the source (#354)", () => {
		const View = viewOf(Post, {
			label: {
				run: "label",
				args: ["$.data.title", "$.data.tags", "!"],
				params: blueprintOf((ctx) => ({
					title: ctx.string,
					tags: ctx.listOf(ctx.string),
					end: ctx.string,
				})),
				fn: (title: string, tags: readonly string[], end: string) =>
					`${title} (${tags.length})${end}`,
				returns: blueprintOf((ctx) => ({ text: ctx.string })).properties.text,
			},
		});
		expect(View.present(postOf())).toEqual({ label: "Hi (2)!" });
	});

	test("a function that gives a promise or is given a wrong argument is refused (#354)", () => {
		const { text } = blueprintOf((ctx) => ({ text: ctx.string })).properties;
		const Late = viewOf(Post, {
			late: { run: "late", fn: async () => "x", returns: text },
		});
		expect(() => Late.present(postOf())).toThrow(InvalidViewValue);
		const Wrong = viewOf(Post, {
			wrong: {
				run: "wrong",
				args: ["$.slug"],
				params: blueprintOf((ctx) => ({ count: ctx.integer })),
				fn: () => "x",
				returns: text,
			},
		});
		expect(() => Wrong.present(postOf())).toThrow(InvalidViewValue);
	});

	test("what is sensitive stays masked, alone and at any depth (#354)", () => {
		const View = viewOf(Post, {
			email: "$.author.email",
			password: "$.author.password",
			author: "$.author",
			whole: "$",
		});
		const text = JSON.stringify(View.present(postOf()));
		expect(text).not.toContain("ana@a.dev");
		expect(text).not.toContain("argon2");
	});

	test("a key a record declares sensitive is masked in its blueprint too (#354)", () => {
		const Contact = blueprintOf((ctx) => ({ phone: ctx.string }));
		class Client extends recordOf(Contact, { sensitive: ["phone"] }) {}
		class Shop extends recordOf(
			blueprintOf(() => ({ client: Client, other: Contact })),
		) {}
		const View = viewOf(Shop, {
			phone: "$.other.phone",
			other: "$.other",
			client: "$.client",
		});
		const shop = new Shop({
			client: new Client({ phone: "111" }),
			other: { phone: "222" },
		});
		const view = View.present(shop);
		expect(JSON.stringify(view)).not.toMatch(/111|222/);
		expect(View.safeParse(view).issues).toBeUndefined();
	});

	test("a masked json is valid for its own response, alone and in the whole (#354)", () => {
		class Client extends entityOf(
			blueprintOf((ctx) => ({ meta: ctx.json })),
			{
				sensitive: ["meta"],
			},
		) {}
		const ClientView = viewOf(Client, {
			all: "$",
			meta: "$.meta",
			inside: "$.meta.a",
			deeper: "$.meta.a.b",
		});
		const shown = ClientView.present(
			new Client({ meta: { a: { b: "s3cret" } } }),
		);
		expect(JSON.stringify(shown)).not.toContain("s3cret");
		const parsed = ClientView.safeParse(shown);
		expect(parsed.issues).toBeUndefined();
		expect(shown.meta).toEqual({ a: { b: "********" } } as never);
	});

	test("null is a value of a json, and a nested view of nothing is left out (#354)", async () => {
		class Client extends entityOf(
			blueprintOf((ctx) => ({
				meta: ctx.json,
				note: ctx.optional.json,
				secret: ctx.json,
			})),
			{ sensitive: ["secret"] },
		) {}
		const given: unknown[] = [];
		const ClientView = viewOf(Client, {
			all: "$",
			meta: "$.meta",
			inside: "$.meta.a",
			note: "$.note",
			secret: "$.secret",
			seen: {
				run: "seen",
				fn: (...args: unknown[]) => {
					given.push(args);
					return args[0] === null;
				},
				args: ["$.meta", "$.note"],
				params: blueprintOf((ctx) => ({
					meta: ctx.json,
					note: ctx.optional.json,
				})),
				returns: blueprintOf((ctx) => ({ seen: ctx.boolean })).properties.seen,
			},
		});
		const client = new Client({ meta: null, secret: null });
		const shown = ClientView.present(client);
		expect(shown).toMatchObject({ meta: null, secret: null, seen: true });
		expect(shown.all).toMatchObject({ meta: null, secret: null });
		expect(Object.keys(shown)).toEqual(["all", "meta", "secret", "seen"]);
		expect(given).toEqual([[null, undefined]]);
		expect(ClientView.safeParse(shown).issues).toBeUndefined();
		const inside = ClientView.present(
			new Client({ meta: { a: null }, note: null, secret: { b: null } }),
		);
		expect(inside).toMatchObject({
			meta: { a: null },
			inside: null,
			note: null,
			secret: { b: null },
		});
		expect(ClientView.safeParse(inside).issues).toBeUndefined();
		// The response of a use case, which refused it.
		class Show extends useCaseOf({
			name: "Show",
			blueprint: blueprintOf(() => ({})),
			response: ClientView,
		}) {
			override async execute() {
				return ClientView.present(client);
			}
		}
		expect(await new Show({}).execute()).toMatchObject({
			meta: null,
			secret: null,
		});

		const Data = blueprintOf((ctx) => ({ title: ctx.string }));
		const Holder = blueprintOf((ctx) => ({ data: ctx.optionalOf(Data) }));
		const HolderView = viewOf(Holder, {
			data: { view: viewOf(Data, { title: "$.title" }), of: "$.data" },
		});
		expect(HolderView.present({ data: null as never })).toEqual({});
	});

	test("a function is never given something sensitive (#354)", () => {
		const { text } = blueprintOf((ctx) => ({ text: ctx.string })).properties;
		for (const arg of ["$.author.email", "$.author", "$"] as const) {
			expect(
				refusalOf(() =>
					viewOf(Post, {
						x: { run: "x", args: [arg], fn: String, returns: text },
					}),
				),
			).toContain("sensitive");
		}
	});

	test("an unknown path is refused with the field of the view, by the types too (#354)", () => {
		expect(
			refusalOf(() =>
				viewOf(Post, {
					// @ts-expect-error `titel` is no key of data
					title: "$.data.titel",
				}),
			),
		).toContain('"title"');
		expect(
			refusalOf(() =>
				viewOf(Post, {
					// @ts-expect-error nothing is below a string
					size: "$.slug.length",
				}),
			),
		).toContain('"length"');
		expect(
			refusalOf(() =>
				viewOf(Post, {
					// @ts-expect-error a list has no `length`
					size: "$.data.tags.length",
				}),
			),
		).toContain('"length"');
	});

	test("a nested view is of what its path holds (#354)", () => {
		expect(
			refusalOf(() =>
				viewOf(Post, { data: { view: AuthorView, of: "$.data" } }),
			),
		).toContain("does not hold");
	});

	test("present refuses a value that is not of its source, and gives undefined for undefined (#354)", () => {
		expect(() => AuthorView.present(postOf() as never)).toThrow(
			InvalidViewValue,
		);
		expect(AuthorView.present(undefined)).toBeUndefined();
	});

	test("the source may be what a read with include gives (#354)", async () => {
		class Project extends entityOf(
			blueprintOf((ctx) => ({ name: ctx.string })),
		) {}
		class Language extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string, code: ctx.string })),
		) {}
		const Projects = repositoryOf({
			entity: Project,
			actions: ["findById", "findMany", "create"],
		});
		const Languages = repositoryOf({
			entity: Language,
			actions: ["findMany", "create"],
			parents: { projectId: { repository: Projects, onDelete: "cascade" } },
		});
		const LanguageView = viewOf(Language, { code: "$.code" });
		const ProjectView = viewOf(
			Project,
			{
				name: "$.entity.name",
				languages: { view: LanguageView, of: "$.languages" },
			},
			{ include: { languages: Language } },
		);
		const Counted = viewOf(
			Project,
			{ name: "$.entity.name", total: "$.languages" },
			{ include: { languages: { count: true } } },
		);
		const project = await Projects.create({ name: "site" });
		await Languages.create({ projectId: project.id, code: "pt" });
		const found = await Projects.findById(project.id, {
			include: { languages: { repository: Languages } },
		});
		expect(ProjectView.present(found)).toEqual({
			name: "site",
			languages: [{ code: "pt" }],
		});
		expect(Counted.present({ entity: project, languages: 1 })).toEqual({
			name: "site",
			total: 1,
		});
		expect(() =>
			ProjectView.present({ entity: project, languages: 1 } as never),
		).toThrow(InvalidViewValue);
	});

	test("a view is a blueprint: what it gives is valid for it (#354)", () => {
		const View = viewOf(Post, {
			id: "$.id",
			createdAt: "$.createdAt",
			author: { view: AuthorView, of: "$.author" },
			password: "$.author.password",
		});
		expect(View.safeParse(View.present(postOf())).issues).toBeUndefined();
		const Page = blueprintOf((ctx) => ({ items: ctx.listOf(View) }));
		expect(
			Page.safeParse({ items: [View.present(postOf())] }).issues,
		).toBeUndefined();
	});

	test("describe() gives a registered view, and one left out is refused (#354)", () => {
		const PostView = viewOf(Post, {
			title: "$.data.title",
			author: { view: AuthorView, of: "$.author" },
		});
		const app = applicationOf({
			name: "blog",
			provider: inMemoryProvider(),
			entities: { Author, Post },
			blueprints: { AuthorView, PostView },
		});
		expect(app.describe().blueprints.PostView?.view).toEqual({
			of: "Post",
			fields: {
				title: "$.data.title",
				author: { view: "AuthorView", of: "$.author" },
			},
		});
		expect(() =>
			applicationOf({
				name: "blog",
				entities: { Author, Post },
				blueprints: { PostView },
			}),
		).toThrow('field "author"');
	});
});
