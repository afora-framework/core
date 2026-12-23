import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	entityOf,
	inMemoryProvider,
	listOf,
	optionalOf,
	recordOf,
	recordPluginOf,
	repositoryOf,
	sequenceOf,
	variantOf,
} from "../../index";
import { sliceOf } from "../blueprint/slice";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	{
		name: "Post",
		unique: ["slug"],
		change: ["title"],
		derive: { slug: "title" },
	},
) {}

const issuesOf = (result: {
	readonly issues?: readonly {
		readonly path: readonly (string | number)[];
		readonly code: string;
	}[];
}) => result.issues?.map(({ path, code }) => [path.join("."), code]);

describe("derive", () => {
	test("new, safeParse and ~standard.validate fill the key, a given value wins (#416)", () => {
		expect(new Post({ title: "Olá Mundo" }).slug).toBe("ola-mundo");
		expect(new Post({ title: "Olá Mundo", slug: "custom" }).slug).toBe(
			"custom",
		);
		const parsed = Post.safeParse({ title: "Olá Mundo" });
		expect("value" in parsed && parsed.value.slug).toBe("ola-mundo");
		const validated = Post["~standard"].validate({ title: "Olá Mundo" }) as {
			readonly value: Post;
		};
		expect(validated.value.slug).toBe("ola-mundo");
		expect(Object.keys(new Post({ title: "A" }).toJSON())).toEqual([
			"id",
			"createdAt",
			"title",
			"slug",
		]);
	});

	test("an issue of the derived value is at the derived key, with every other issue (#416)", () => {
		class Tag extends recordOf(
			blueprintOf((ctx) => ({
				name: ctx.text,
				short: ctx.string.with({ max: 3 }),
				size: ctx.integer,
			})),
			{ derive: { short: "name" } },
		) {}
		expect(
			issuesOf(
				Tag.safeParse({ name: "too long", size: "x", extra: 1 } as never),
			),
		).toEqual([
			["extra", "undeclared_key"],
			["size", "invalid_value"],
			["short", "invalid_value"],
		]);
	});

	test("an invalid or missing source is reported once, at the source (#416)", () => {
		expect(issuesOf(Post.safeParse({ title: 1 }))).toEqual([
			["title", "invalid_value"],
		]);
		expect(issuesOf(Post.safeParse({}))).toEqual([["title", "required"]]);
		let ran = 0;
		class Label extends recordOf(
			blueprintOf((ctx) => ({ a: ctx.text, b: ctx.text })),
			{
				derive: {
					b: (value) => {
						ran += 1;
						return value.a;
					},
				},
			},
		) {}
		expect(issuesOf(Label.safeParse({ a: 1 }))).toEqual([
			["a", "invalid_value"],
		]);
		expect(ran).toBe(0);
	});

	test("an absent optional source leaves an optional key absent, and a required one required (#416)", () => {
		class Card extends recordOf(
			blueprintOf((ctx) => ({
				nick: ctx.optional.text,
				shown: ctx.optional.text,
				label: ctx.text,
			})),
			{ derive: { shown: "nick", label: "nick" } },
		) {}
		expect(issuesOf(Card.safeParse({}))).toEqual([["label", "required"]]);
		expect({ ...new Card({ label: "x" }).toJSON() }).toEqual({ label: "x" });
	});

	test("a chain gives every value, whatever the order of the keys (#416)", () => {
		const blueprint = blueprintOf((ctx) => ({
			path: ctx.text,
			slug: ctx.slug,
			title: ctx.text,
		}));
		for (const derive of [
			{ path: "slug", slug: "title" },
			{ slug: "title", path: "slug" },
		] as const) {
			class Page extends recordOf(blueprint, { derive }) {}
			expect({ ...new Page({ title: "Olá Mundo" }).toJSON() }).toEqual({
				path: "ola-mundo",
				slug: "ola-mundo",
				title: "Olá Mundo",
			});
		}
	});

	test("a function reads the other keys handled, in the order of the blueprint (#416)", () => {
		const seen: object[] = [];
		class Item extends entityOf(
			blueprintOf((ctx) => ({
				prefix: ctx.slug,
				label: ctx.text,
				long: ctx.text,
				copy: ctx.text,
			})),
			{
				derive: {
					copy: "long",
					long: (value) => `${value.label}!`,
					label: (value) => {
						seen.push(value);
						return `${value.prefix}: x`;
					},
				},
			},
		) {}
		const item = new Item({
			id: "0198c0de-0000-7000-8000-000000000001",
			prefix: "Olá Mundo",
		});
		expect([item.label, item.long, item.copy]).toEqual([
			"ola-mundo: x",
			"ola-mundo: x!",
			"ola-mundo: x!",
		]);
		// The identity is not shown, even when it was given.
		expect(seen).toEqual([{ prefix: "ola-mundo" }]);
		expect(Object.isFrozen(seen[0])).toBe(true);
	});

	test("a function that throws is an issue at its key: safeParse never throws (#416)", () => {
		class Broken extends recordOf(
			blueprintOf((ctx) => ({ a: ctx.text, b: ctx.text })),
			{
				derive: {
					b: () => {
						throw new Error("no value");
					},
				},
			},
		) {}
		const { issues } = Broken.safeParse({ a: "x" });
		expect(issues?.map(({ path, message }) => [path, message])).toEqual([
			[["b"], "no value"],
		]);
		expect(() => new Broken({ a: "x" })).toThrow('"b" of record "Broken"');
	});

	test("a change of the source does not fill the key again (#416)", () => {
		const post = new Post({ title: "One" });
		post.change.title("Two");
		expect(post.slug).toBe("one");
	});

	test("reads a path of a nested object, record or entity (#416)", () => {
		class Address extends recordOf(
			blueprintOf((ctx) => ({ city: ctx.text, key: ctx.slug })),
			{ derive: { key: "city" } },
		) {}
		class Shop extends recordOf(
			blueprintOf((ctx) => ({
				address: Address,
				extra: optionalOf(blueprintOf((ctx) => ({ code: ctx.text }))),
				city: ctx.slug,
				key: ctx.text,
				code: ctx.optional.text,
			})),
			{
				derive: {
					city: "address.city",
					key: "address.key",
					code: "extra.code",
				},
			},
		) {}
		const shop = new Shop({ address: { city: "São Paulo" } });
		expect([shop.city, shop.key, shop.code]).toEqual([
			"sao-paulo",
			"sao-paulo",
			undefined,
		]);
		expect(
			new Shop({
				address: new Address({ city: "Rio" }),
				extra: { code: "z" },
			}).code,
		).toBe("z");
		expect(issuesOf(Shop.safeParse({ address: { city: 1 } }))).toEqual([
			["address.city", "invalid_value"],
		]);
	});

	test("a nested entity, each of a list and one of a variant derive their own keys (#416)", () => {
		class Blog extends recordOf(
			blueprintOf(() => ({
				main: Post,
				posts: listOf(Post),
				one: variantOf("kind", { post: Post }),
			})),
		) {}
		const blog = new Blog({
			main: { title: "Main One" },
			posts: [{ title: "First One" }, { title: "Second", slug: "given" }],
			one: { kind: "post", title: "In It" },
		});
		expect(blog.main.slug).toBe("main-one");
		expect(blog.posts.map(({ slug }) => slug)).toEqual(["first-one", "given"]);
		expect((blog.one as Post).slug).toBe("in-it");
		expect(
			issuesOf(Blog.safeParse({ ...blog, main: { title: 1 }, posts: [{}] })),
		).toContainEqual(["posts.0.title", "required"]);
	});

	test("a stored row without the key is not filled by a read (#416)", async () => {
		class Note extends recordOf(
			blueprintOf((ctx) => ({ text: ctx.text, key: ctx.slug })),
			{ derive: { key: "text" } },
		) {}
		class Page extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug, note: Note })),
			{ name: "Page", derive: { slug: "title" } },
		) {}
		const provider = inMemoryProvider();
		const rows: Record<string, unknown>[] = [];
		const pages = repositoryOf({
			entity: Page,
			actions: ["create", "findById"],
			provider: {
				...provider,
				insert: async (_context, data) => {
					rows.push({ ...data });
				},
				findOne: async () => rows[0] as never,
			},
		});
		const { id } = await pages.create({
			title: "Olá Mundo",
			note: { text: "A b" },
		});
		expect(rows[0]).toMatchObject({ slug: "ola-mundo", note: { key: "a-b" } });
		expect((await pages.findById(id))?.slug).toBe("ola-mundo");
		const { slug: _slug, ...without } = rows[0] as Record<string, unknown>;
		rows[0] = without;
		await expect(pages.findById(id)).rejects.toThrow("Page");
		rows[0] = { ...without, slug: "x", note: { text: "A b" } };
		await expect(pages.findById(id)).rejects.toThrow("Page");
		// The next input derives again.
		expect(new Page({ title: "Z", note: { text: "Q" } }).slug).toBe("z");
	});

	test("a stored row is not derived when its class makes more than one record of itself", async () => {
		const Base = entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
			{ name: "Page", derive: { slug: "title" } },
		);
		class Again extends Base {
			static override safeParse(value: never): never {
				const first = Base.safeParse.call(Again, value) as never;
				return (first as { issues?: unknown }).issues
					? (Base.safeParse.call(Again, {
							...(value as object),
						} as never) as never)
					: first;
			}
		}
		class Twice extends Base {
			constructor(value: ConstructorParameters<typeof Base>[0]) {
				new Base({ title: "Other" });
				if ((value as { title: string }).title !== "Inner") {
					new Twice({ title: "Inner", slug: "inner" });
				}
				super(value);
			}
		}
		for (const Page of [Again, Twice]) {
			const row = { ...new Page({ title: "A b" }).toJSON(), slug: undefined };
			const pages = repositoryOf({
				entity: Page as unknown as typeof Base,
				actions: ["findById"],
				provider: { ...inMemoryProvider(), findOne: async () => row as never },
			});
			await expect(pages.findById(row.id)).rejects.toThrow("Page");
			expect(new Page({ title: "A b" }).slug).toBe("a-b");
		}
	});

	test("an entity that builds a record deriving its own keys is read back", async () => {
		class Seo extends recordOf(
			blueprintOf((ctx) => ({
				title: ctx.text,
				path: ctx.slug,
				label: ctx.optional.text,
			})),
			{ derive: { path: "title", label: "title" } },
		) {}
		const Base = entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug, seo: Seo })),
			{ name: "Page", derive: { slug: "title" } },
		);
		class Page extends Base {
			readonly field = new Seo({ title: this.title });
			readonly before: Seo;
			constructor(value: ConstructorParameters<typeof Base>[0]) {
				const before = new Seo({ title: "Be fore" });
				super(value);
				this.before = before;
			}
		}
		class Book extends entityOf(
			blueprintOf(() => ({
				page: Page,
				any: variantOf("kind", { seo: Seo }),
			})),
			{ name: "Book" },
		) {}
		const provider = inMemoryProvider();
		let row: Record<string, unknown> = {};
		const stored = {
			...provider,
			insert: async (_context: unknown, data: object) => {
				row = { ...data };
			},
			findOne: async () => row as never,
			findMany: async () => [row] as never,
		};
		const pages = repositoryOf({
			entity: Page,
			actions: ["create", "findById"],
			provider: stored,
		});
		const { id } = await pages.create({ title: "A b", seo: { title: "C d" } });
		const read = await pages.findById(id);
		for (const seo of [read?.field, read?.before]) {
			expect(seo?.path).toBe(seo === read?.field ? "a-b" : "be-fore");
			expect(seo?.label).toBe(seo?.title);
		}

		// What the row itself lacks is still not derived, at any depth.
		const whole = row;
		const lacking = async (change: object) => {
			row = { ...whole, ...change };
			await expect(pages.findById(id)).rejects.toThrow("Page");
		};
		await lacking({ slug: undefined });
		await lacking({ seo: { title: "C d" } });
		row = { ...whole, seo: { title: "C d", path: "c-d" } };
		expect((await pages.findById(id))?.seo.label).toBeUndefined();

		const page = new Page({ title: "A b", seo: { title: "C d" } });
		const books = repositoryOf({
			entity: Book,
			actions: ["create", "findById"],
			relations: [pages],
			provider: {
				...provider,
				insert: async (_context, data) => {
					book = { ...data };
				},
				findOne: async () => book as never,
			},
		});
		let book: Record<string, unknown> = {};
		row = { ...whole, id: page.id };
		await books.create({ page, any: { kind: "seo", title: "V w" } });
		expect(book.any).toMatchObject({ path: "v-w" });
		expect((await books.findById("x"))?.page.field.path).toBe("a-b");
		book = { ...book, any: { kind: "seo", title: "V w" } };
		await expect(books.findById("x")).rejects.toThrow("Book");
	});

	test("rejects at declaration an unknown key, itself, a cycle and what is not an object (#416)", () => {
		const declare = (derive: unknown) => () =>
			recordOf(
				blueprintOf((ctx) => ({
					a: ctx.text,
					b: ctx.text,
					c: ctx.text,
					o: blueprintOf((ctx) => ({ x: ctx.text })),
					l: ctx.list.text,
				})),
				{ derive: derive as never },
			);
		expect(declare({ z: "a" })).toThrow('"z" is not declared');
		expect(declare({ a: "z" })).toThrow('"z" is not declared');
		expect(declare({ a: "o.z" })).toThrow('"o.z" is not declared');
		expect(declare({ a: "__proto__.x" })).toThrow("is not declared");
		expect(declare({ a: "o.__proto__" })).toThrow("is not declared");
		expect(declare(JSON.parse('{"__proto__":"a"}'))).toThrow("is not declared");
		expect(declare({ a: "a" })).toThrow("derived from itself");
		expect(declare({ o: "o.x" })).toThrow("derived from itself");
		expect(declare({ a: "b", b: "c", c: "a" })).toThrow("cycle");
		expect(declare({ a: "l.0" })).toThrow("not an object of named keys");
		expect(declare({ a: "b.x" })).toThrow("not an object of named keys");
		expect(declare({ a: 1 })).toThrow("must be the key");
		expect(declare(["a"])).toThrow("must be an object");
	});

	test("rejects an identity key and a sequence, as a source and as a target (#416)", () => {
		const declare =
			(derive: unknown, options: object = {}) =>
			() =>
				entityOf(
					blueprintOf((ctx) => ({ a: ctx.text, n: sequenceOf() })),
					{ derive: derive as never, ...options },
				);
		for (const key of ["id", "createdAt", "updatedAt", "deletedAt", "n"]) {
			expect(declare({ a: key })).toThrow(`"${key}" is made by`);
			expect(declare({ [key]: "a" })).toThrow(`"${key}" is made by`);
		}
		expect(declare({ a: "version" }, { versioned: true })).toThrow(
			'"version" is made by',
		);
		expect(
			declare({ a: "expiresAt" }, { expires: { after: { days: 1 } } }),
		).toThrow('"expiresAt" is made by');
	});

	test("rejects a sensitive source of a key that is not (#416)", () => {
		class Secret extends recordOf(
			blueprintOf((ctx) => ({ pin: ctx.text, name: ctx.text })),
			{ sensitive: ["pin"] },
		) {}
		const blueprint = blueprintOf((ctx) => ({
			token: ctx.text,
			password: ctx.password,
			inner: Secret,
			twin: Secret,
			shown: ctx.text,
			any: ctx.json,
		}));
		const declare =
			(derive: unknown, sensitive: string[] = []) =>
			() =>
				recordOf(blueprint, {
					sensitive: ["token", ...sensitive] as never,
					derive: derive as never,
				});
		for (const source of ["token", "password", "inner.pin"]) {
			expect(declare({ shown: source })).toThrow("is sensitive");
			expect(declare({ shown: source }, ["shown"])).not.toThrow();
		}
		expect(declare({ any: "inner" })).toThrow("is sensitive");
		expect(declare({ twin: "inner", shown: "inner.name" })).not.toThrow();
	});

	test("a subclass, a plugin and a slice keep what they derive (#416)", () => {
		class Special extends Post {}
		expect(new Special({ title: "A b" }).slug).toBe("a-b");

		class Named extends recordOf(
			blueprintOf((ctx) => ({ name: ctx.text, key: ctx.slug })),
			{ derive: { key: "name" } },
		) {
			get path() {
				return `/${this.key}`;
			}
		}
		const named = recordPluginOf("named", Named);
		class City extends entityOf(
			blueprintOf((ctx) => ({ code: ctx.text })),
			{ plugins: [named], derive: { code: () => "x" } },
		) {}
		const city = new City({ name: "São Paulo" });
		expect([city.key, city.path, city.code]).toEqual([
			"sao-paulo",
			"/sao-paulo",
			"x",
		]);
		for (const derive of [{ code: "name" }, { name: "code" }]) {
			expect(() =>
				entityOf(
					blueprintOf((ctx) => ({ code: ctx.text })),
					{ plugins: [named], derive: derive as never },
				),
			).toThrow('"name" is a key of a plugin');
		}
		class Town extends entityOf(
			blueprintOf((ctx) => ({ code: ctx.text })),
			{ plugins: [named] },
		) {}
		// The type of the input knows what the plugin derives.
		expect(new Town({ code: "x", name: "A b" }).key).toBe("a-b");

		const Holder = blueprintOf(() => ({ post: Post }));
		const both = sliceOf(Holder, { post: { title: true, slug: true } });
		expect(
			(
				both.parse({ post: { title: "A b" } }) as {
					post: { slug: string };
				}
			).post.slug,
		).toBe("a-b");
		const alone = sliceOf(Holder, { post: { slug: true } });
		expect(issuesOf(alone.safeParse({ post: {} }))).toEqual([
			["post.slug", "required"],
		]);
	});

	test("a slice keeps a copy only when its key and its source are whole (#416)", () => {
		class Secret extends recordOf(
			blueprintOf((ctx) => ({ pin: ctx.text, name: ctx.text })),
			{ sensitive: ["pin"] },
		) {}
		class Pair extends recordOf(
			blueprintOf(() => ({ one: Secret, two: Secret })),
			{ derive: { two: "one" } },
		) {}
		const Holder = blueprintOf(() => ({ pair: Pair }));
		const one = { name: "a", pin: "1" };
		const whole = sliceOf(Holder, { pair: { one: true, two: true } });
		expect(whole.safeParse({ pair: { one } }).issues).toBeUndefined();
		for (const [pair, given] of [
			[{ one: { pin: true }, two: { pin: true } }, { pin: "1" }],
			[{ one: { name: true }, two: true }, { name: "a" }],
			[{ one: true, two: { name: true } }, one],
		] as const) {
			const sliced = sliceOf(Holder, { pair } as never) as typeof Holder;
			expect(
				issuesOf(sliced.safeParse({ pair: { one: given } } as never)),
			).toEqual([["pair.two", "required"]]);
		}
	});

	test("only the derived keys are optional in the input (#416)", () => {
		// @ts-expect-error the source is required
		expect(() => new Post({ slug: "x" })).toThrow();
		class Plain extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
		) {}
		// @ts-expect-error without derive, every key is required
		expect(() => new Plain({ title: "x" })).toThrow();
		const wrong = () =>
			recordOf(
				blueprintOf((ctx) => ({ a: ctx.text, n: ctx.integer })),
				// @ts-expect-error "z" is not a key of the blueprint
				{ derive: { z: "a" } },
			);
		expect(wrong).toThrow();
		class Typed extends recordOf(
			blueprintOf((ctx) => ({ a: ctx.text, n: ctx.integer })),
			{ derive: { n: (value) => value.a.length } },
		) {}
		expect(new Typed({ a: "four" }).n).toBe(4);
	});

	test("a scoped repository refuses a tenant derived from the input (#416)", () => {
		class Task extends entityOf(
			blueprintOf((ctx) => ({ projectId: ctx.string, room: ctx.string })),
			{ name: "Task", derive: { projectId: "room" } },
		) {}
		expect(() =>
			repositoryOf({
				entity: Task,
				actions: ["create"],
				scope: { key: "projectId", context: "projectId" },
			}),
		).toThrow("is derived");
	});
});
