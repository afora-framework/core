import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
	inMemoryProvider,
	repositoryOf,
} from "../../index";
import { excerptOf, searchWordsOf } from "./search";

class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		body: ctx.optional.string,
		secret: ctx.optional.string,
		votes: ctx.optional.integer,
	})),
	{ name: "Post", sensitive: ["secret"], change: ["title", "body"] },
) {}

const actions = [
	"search",
	"create",
	"update",
	"patch",
	"delete",
	"findById",
] as const;
const indexes = {
	bySearch: { where: [], search: ["title", "body"] },
} as const;
const postsOf = () => repositoryOf({ entity: Post, actions, indexes });

describe("search of a repository", () => {
	test("finds what holds every word in any key, best first, regardless of case and accents (#662)", async () => {
		const Posts = postsOf();
		await Posts.create({ title: "Bread", body: "Um pão, e outro pão" });
		await Posts.create({ title: "PAO", body: "e muita coisa a dizer dele" });
		await Posts.create({ title: "Cake" });
		const found = await Posts.search("Pão");
		expect(found.items.map(({ title }) => title)).toEqual(["Bread", "PAO"]);
		expect(found).toMatchObject({ total: 2, limit: 20, offset: 0 });
		expect((await Posts.search("bread PAO")).total).toBe(1);
		expect((await Posts.search("bread cake")).total).toBe(0);
		expect((await Posts.search("brea")).total).toBe(0);
	});

	test("pages, counts and narrows by where (#662)", async () => {
		const Posts = postsOf();
		for (const votes of [1, 2, 3]) await Posts.create({ title: "one", votes });
		const page = await Posts.search("one", {
			where: { votes: { gte: 2 } },
			limit: 1,
			offset: 1,
		});
		expect(page.total).toBe(2);
		expect(page.items).toHaveLength(1);
	});

	test("takes any text up to 200 characters, and no engine syntax (#662)", async () => {
		const Posts = postsOf();
		await Posts.create({ title: "cat and dog" });
		for (const text of ["", " ", "'", '"', "* OR", "!&|", "(", "\0", "\ud800"])
			expect((await Posts.search(text)).total).toBe(0);
		expect((await Posts.search('cat" & (dog:*')).total).toBe(1);
		expect((await Posts.search("cat -dog")).total).toBe(1);
		await expect(Posts.search("a".repeat(201))).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		await expect(Posts.search(1 as never)).rejects.toThrow(
			InvalidRepositoryQuery,
		);
		await expect(
			Posts.search("cat", { orderBy: [{ key: "title" }] } as never),
		).rejects.toThrow(/Unknown query option "orderBy"/);
	});

	test("gives excerpts as plain text with positions, never HTML (#662)", async () => {
		const Posts = postsOf();
		await Posts.create({ title: "<b>Pão</b> & pao", body: "nothing" });
		expect((await Posts.search("pao")).excerpts).toEqual([]);
		const { excerpts, items } = await Posts.search("pao", { excerpts: true });
		expect(excerpts).toEqual([
			{
				id: items[0]?.id as string,
				key: "title",
				text: "<b>Pão</b> & pao",
				marks: [
					{ start: 3, end: 6 },
					{ start: 13, end: 16 },
				],
			},
		]);
	});

	test("a change is found at once, and one rolled back leaves the index as it was (#662)", async () => {
		const provider = inMemoryProvider();
		const Posts = repositoryOf({ entity: Post, actions, indexes, provider });
		const post = await Posts.create({ title: "before" });
		await Posts.patch(post.id, { title: "after" });
		expect((await Posts.search("before")).total).toBe(0);
		expect((await Posts.search("after")).total).toBe(1);
		const Desk = commandOf({
			name: "Desk",
			transaction: true,
			useCases: (ctx) => ({ create: ctx.create(Posts) }),
		});
		const app = applicationOf({
			name: "app",
			entities: { Post },
			repositories: { Posts },
			commands: { Desk },
		});
		expect(app.describe().repositories.Posts?.indexes).toEqual(indexes);
		await expect(
			provider.transaction?.(async (tx) => {
				const { context } = Posts as never as { context: never };
				await tx.insert(context, { id: "x", title: "ghost" });
				throw new Error("undone");
			}) as Promise<unknown>,
		).rejects.toThrow("undone");
		expect((await Posts.search("ghost")).total).toBe(0);
		await Posts.delete(post.id);
		expect((await Posts.search("after")).total).toBe(0);
	});

	test("a declaration that cannot be searched is refused (#662)", () => {
		const declared = (index: object, more: object = {}) => {
			try {
				repositoryOf({
					entity: Post,
					actions: ["search"],
					indexes: { bySearch: index } as never,
					...more,
				});
			} catch (error) {
				expect(error).toBeInstanceOf(InvalidRepositoryDeclaration);
				return JSON.stringify((error as { details: unknown }).details);
			}
			return "taken";
		};
		const where: string[] = [];
		expect(declared({ where, search: ["title"] })).toBe("taken");
		expect(declared({ where, search: ["secret"] })).toContain("sensitive");
		expect(declared({ where, search: ["votes"] })).toContain("not hold a text");
		expect(declared({ where, search: ["nope"] })).toContain("not a key");
		expect(declared({ where, search: [] })).toContain("must be");
		expect(declared({ where: ["title"], search: ["body"] })).toContain("must");
		expect(
			declared({ where, search: ["title"], language: "klingon" }),
		).toContain("klingon");
		expect(declared({ where: ["title"] })).toContain("needs an index");
		const { capabilities, ...provider } = inMemoryProvider();
		expect(
			declared({ where, search: ["title"] }, { provider: { ...provider } }),
		).toContain("capabilities.search");
	});
});

describe("the words of a text", () => {
	test("are its letters and digits, folded, the same on every store (#662)", () => {
		expect(searchWordsOf("São João's e-mail: a_b, 42% ΟΔΟΣ がく")).toBe(
			"sao joao s e mail a b 42 οδοσ がく",
		);
		expect(searchWordsOf(undefined)).toBe("");
		expect(searchWordsOf("x".repeat(100))).toBe("x".repeat(64));
		expect(searchWordsOf("ab ".repeat(200_000), 2).length).toBeLessThan(80_000);
	});

	test("an excerpt of a long text starts and ends at a word, around the first found (#662)", () => {
		const text = `${"before ".repeat(50)}needle ${"after ".repeat(80)}needle`;
		const excerpt = excerptOf(text, ["needle"]);
		const [mark] = excerpt?.marks ?? [];
		expect(excerpt?.marks).toHaveLength(1);
		expect(excerpt?.text.slice(mark?.start, mark?.end)).toBe("needle");
		expect(excerpt?.text.length).toBeLessThanOrEqual(200);
		expect(excerpt?.text).toMatch(/^before .* after$/);
		expect(excerptOf(text, ["none"])).toBeUndefined();
		const long = excerptOf("\u{20000}".repeat(300), ["\u{20000}".repeat(64)]);
		expect(long?.text.isWellFormed()).toBe(true);
		expect(long?.marks[0]?.end).toBe(long?.text.length);
	});

	test("an excerpt reads a text up to its end alone, and no further than a search does (#662)", () => {
		// Words past those kept to search are not found, so they are not marked.
		const far = `${"ab ".repeat(60_000)}needle`;
		expect(excerptOf(far, ["needle"])).toBeUndefined();
		expect(excerptOf(`${"ab ".repeat(40_000)}needle`, ["needle"], 2)).toBe(
			undefined,
		);
		// What is no word takes none of that room.
		expect(
			excerptOf(`${"... ".repeat(100_000)}needle`, ["needle"])?.marks,
		).toHaveLength(1);
		const text = `needle ${"after ".repeat(170_000)}`;
		const start = performance.now();
		for (let i = 0; i < 100; i++) excerptOf(text, ["needle"]);
		expect(performance.now() - start).toBeLessThan(500);
	});
});
