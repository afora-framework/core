import { describe, expect, test } from "bun:test";
import {
	type BlueprintField,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	listOf,
	optionalOf,
	recordOf,
	repositoryOf,
	UseCaseEntityNotFound,
	variantOf,
} from "../../index";

const alice = "0190a000-0000-7000-8000-00000000000a";
const bob = "0190a000-0000-7000-8000-00000000000b";
const missing = "0190a000-0000-7000-8000-0000000000ff";
const as = (userId: string) => ({ context: { userId } }) as never;
const access = { context: { userId: "subject" } } as const;
const owner = { context: "userId" } as const;

// biome-ignore lint/suspicious/noExplicitAny: the shape changes in each test
type Any = any;

/** A post of an owner, and a comment with `fields`, each as `create` and `update` of a caller. */
function build(
	fields: (Post: Any) => Readonly<Record<string, unknown>>,
	options: object = {},
) {
	class Post extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{ name: "Post", plugins: (ctx) => [ctx.ownable] },
	) {}
	const memory = inMemoryProvider();
	const reads: unknown[] = [];
	const provider = {
		...memory,
		findMany: (context: Any, query: Any) => {
			if (context.entity === Post) reads.push(query.where);
			return memory.findMany(context, query);
		},
	} as typeof memory;
	const Posts = repositoryOf({
		entity: Post,
		actions: ["findById", "create", "delete"],
		deletion: "soft",
		provider,
	});
	const more = fields(Post);
	class Comment extends entityOf(
		blueprintOf((ctx) => ({
			text: ctx.text,
			...(more as Record<string, BlueprintField>),
		})),
		{
			name: "Comment",
			change: ["text", ...Object.keys(more)] as Any,
			plugins: (ctx) => [ctx.ownable],
		},
	) {}
	const Comments = repositoryOf({
		entity: Comment as Any,
		actions: ["findById", "create", "update"],
		relations: [Posts],
		provider,
	} as Any) as Any;
	const Desk = commandOf({
		name: "Desk",
		useCases: ((ctx: Any) => ({
			create: ctx.create(Comments, { owner, access, ...options }),
			update: ctx.update(Comments, { owner, access, ...options }),
		})) as Any,
	}) as Any;
	const post = (ownerId: string) =>
		Posts.create(new Post({ title: "a", ownerId } as Any)) as Any;
	return { Desk, Posts, Comments, post, reads };
}

/** Each place an entity may be held, with an input that puts `post` there. */
const SHAPES: Readonly<
	Record<string, [(Post: Any) => Any, (post: Any) => Any]>
> = {
	object: [
		(Post) => ({ meta: blueprintOf(() => ({ post: Post })) }),
		(post) => ({ meta: { post } }),
	],
	"optional in an object": [
		(Post) => ({ meta: blueprintOf(() => ({ post: optionalOf(Post) })) }),
		(post) => ({ meta: { post } }),
	],
	"object in an object": [
		(Post) => ({
			meta: blueprintOf(() => ({ in: blueprintOf(() => ({ post: Post })) })),
		}),
		(post) => ({ meta: { in: { post } } }),
	],
	"list of objects": [
		(Post) => ({ metas: listOf(blueprintOf(() => ({ post: Post }))) }),
		(post) => ({ metas: [{ post }] }),
	],
	"list in an object": [
		(Post) => ({ meta: blueprintOf(() => ({ posts: listOf(Post) })) }),
		(post) => ({ meta: { posts: [post] } }),
	],
	variant: [
		(Post) => ({
			meta: variantOf("kind", {
				post: blueprintOf(() => ({ post: Post })),
				none: blueprintOf((ctx) => ({ why: ctx.text })),
			}),
		}),
		(post) => ({ meta: { kind: "post", post } }),
	],
	"entity as a variant": [
		(Post) => ({
			meta: variantOf("kind", {
				post: Post,
				none: blueprintOf((ctx) => ({ why: ctx.text })),
			}),
		}),
		(post) => ({ meta: { kind: "post", ...post } }),
	],
	record: [
		(Post) => ({
			meta: class Meta extends recordOf(blueprintOf(() => ({ post: Post }))) {},
		}),
		(post) => ({ meta: { post } }),
	],
};
/** What a caller sends of a post: any value it likes beside the id. */
const sent = (id: string) => ({ id, title: "made up", ownerId: bob });

describe("with owner, an entity held at any depth is the caller's", () => {
	for (const [shape, [fields, input]] of Object.entries(SHAPES)) {
		test(`SEC-120: ${shape}`, async () => {
			const { Desk, post } = build(fields);
			const theirs = await post(alice);
			const own = await post(bob);
			for (const id of [theirs.id, missing]) {
				await expect(
					Desk.run("create", { text: "x", ...input(sent(id)) }, as(bob)),
				).rejects.toBeInstanceOf(UseCaseEntityNotFound);
			}
			const { item } = await Desk.run(
				"create",
				{ text: "x", ...input(sent(own.id)) },
				as(bob),
			);
			await expect(
				Desk.run("update", { id: item.id, ...input(sent(theirs.id)) }, as(bob)),
			).rejects.toBeInstanceOf(UseCaseEntityNotFound);
			const other = await post(bob);
			await Desk.run(
				"update",
				{ id: item.id, ...input(sent(other.id)) },
				as(bob),
			);
		});
	}

	const [listFields] = SHAPES["list of objects"] as Any;

	test("SEC-120: one read for all of them, and none when the input has none", async () => {
		const { Desk, post, reads } = build(listFields);
		const metas = [];
		for (let index = 0; index < 5; index++) {
			metas.push({ post: sent((await post(bob)).id) });
		}
		const { item } = await Desk.run("create", { text: "x", metas }, as(bob));
		// The check, and the one the repository makes of what it stores.
		expect(reads).toHaveLength(2);
		reads.length = 0;
		const empty = await Desk.run("create", { text: "x", metas: [] }, as(bob));
		expect(reads).toHaveLength(0);
		await Desk.run("update", { id: empty.item.id, text: "y" }, as(bob));
		expect(reads).toHaveLength(0);
		await expect(
			Desk.run(
				"update",
				{
					id: item.id,
					metas: [...metas, { post: sent((await post(alice)).id) }],
				},
				as(bob),
			),
		).rejects.toBeInstanceOf(UseCaseEntityNotFound);
	});

	test("SEC-120: update keeps what the entity already held, and a deleted one is not found", async () => {
		const { Desk, Posts, post } = build(listFields);
		const own = await post(bob);
		const metas = [{ post: sent(own.id) }];
		const { item } = await Desk.run("create", { text: "x", metas }, as(bob));
		await Posts.delete(own);
		await Desk.run("update", { id: item.id, metas }, as(bob));
		await expect(
			Desk.run("create", { text: "x", metas }, as(bob)),
		).rejects.toBeInstanceOf(UseCaseEntityNotFound);
	});

	test("SEC-120: shared lets any owner's in", async () => {
		const { Desk, post } = build(listFields, {
			relations: { metas: { shared: true } },
		});
		const metas = [{ post: sent((await post(alice)).id) }];
		const { item } = await Desk.run("create", { text: "x", metas }, as(bob));
		await Desk.run("update", { id: item.id, metas }, as(bob));
		expect(() =>
			build(listFields, { relations: { text: { shared: true } } }),
		).toThrow(/relations.text must name a key that holds an entity/);
	});

	test("SEC-120: register too, and nothing is added where nothing is held", () => {
		const Fields = blueprintOf((ctx) => ({ text: ctx.text }));
		class Note extends entityOf(Fields, {
			name: "Note",
			change: ["text"],
			plugins: (ctx) => [ctx.ownable],
		}) {}
		const Notes = repositoryOf({
			entity: Note,
			actions: ["findById", "create", "update"],
		});
		const Desk = commandOf({
			name: "Desk",
			useCases: (ctx) => ({
				create: ctx.create(Notes, { owner, access }),
				update: ctx.update(Notes, { owner, access }),
			}),
		});
		for (const { steps } of Object.values(Desk.useCases) as Any[]) {
			expect(JSON.stringify(steps)).not.toContain("Held");
		}

		class Post extends entityOf(Fields, {
			name: "Post",
			plugins: (ctx) => [ctx.ownable],
		}) {}
		class Account extends entityOf(
			blueprintOf((ctx) => ({
				text: ctx.text,
				meta: blueprintOf(() => ({ post: Post })),
			})),
			{
				name: "Account",
				plugins: (ctx) => [ctx.ownable, ctx.authenticatable],
			},
		) {}
		const Accounts = repositoryOf({
			entity: Account as Any,
			actions: ["findByEmail", "create"],
			relations: [repositoryOf({ entity: Post, actions: ["findById"] })],
		} as Any) as Any;
		const Door = commandOf({
			name: "Door",
			useCases: ((ctx: Any) => ({
				register: ctx.register(Accounts, { owner, access }),
			})) as Any,
		}) as Any;
		expect(Door.useCases.register.steps.map(({ run }: Any) => run)).toContain(
			"checkHeld",
		);
	});

	const Titled = blueprintOf((ctx) => ({ title: ctx.text }));
	class Owned extends entityOf(Titled, {
		name: "File",
		plugins: (ctx) => [ctx.ownable],
	}) {}
	class ByHand extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text, ownerId: ctx.id })),
		{ name: "File" },
	) {}
	class Person extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{ name: "Person" },
	) {}
	class ByReference extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text, ownerId: Person })),
		{ name: "File" },
	) {}
	class Unowned extends entityOf(Titled, { name: "File" }) {}

	/** A user that updates itself, by `owner.key` "id", and holds a `File` in its profile. */
	async function selfUpdate(File: Any, options: object = {}) {
		const provider = inMemoryProvider();
		const People = repositoryOf({
			entity: Person,
			actions: ["findById", "create"],
			provider,
		});
		const Files = repositoryOf({
			entity: File,
			actions: ["findById", "create"],
			...(File === ByReference ? { relations: [People] } : {}),
			provider,
		} as Any) as Any;
		class User extends entityOf(
			blueprintOf((ctx) => ({
				name: ctx.text,
				profile: optionalOf(blueprintOf(() => ({ avatar: File }))),
			})),
			{ name: "User", change: ["name", "profile"] as Any },
		) {}
		const Users = repositoryOf({
			entity: User as Any,
			actions: ["findById", "create", "update"],
			relations: [Files],
			provider,
		} as Any) as Any;
		const Desk = commandOf({
			name: "Desk",
			useCases: ((ctx: Any) => ({
				update: ctx.update(Users, {
					owner: { key: "id", context: "userId" },
					access,
					...options,
				}),
			})) as Any,
		}) as Any;
		const me = await Users.create(new User({ name: "bob" } as Any));
		const ownerKey = (id: string) => {
			if (File === Unowned) return {};
			return { ownerId: File === ByReference ? { id, name: "x" } : id };
		};
		for (const id of [me.id, alice]) {
			await People.create(new Person({ id, name: "x" } as Any));
		}
		const file = (owner: string) =>
			Files.create(new File({ title: "a", ...ownerKey(owner) }));
		return {
			own: await file(me.id),
			theirs: await file(alice),
			put: ({ id }: { readonly id: string }) =>
				Desk.run(
					"update",
					{
						id: me.id,
						profile: { avatar: { id, title: "z", ...ownerKey(me.id) } },
					},
					as(me.id),
				),
		};
	}

	for (const [how, File] of [
		["ownable", Owned],
		["an ownerId written by hand", ByHand],
		["an ownerId that holds an entity", ByReference],
	] as const) {
		test(`SEC-120: who updates itself holds only its own, by ${how}`, async () => {
			const { own, theirs, put } = await selfUpdate(File);
			await put(own);
			await expect(put(theirs)).rejects.toBeInstanceOf(UseCaseEntityNotFound);
			await put(own);
		});
	}

	test("SEC-120: who updates itself holds what has no owner, and what is shared", async () => {
		const open = await selfUpdate(Unowned);
		await open.put(open.theirs);
		const shared = await selfUpdate(Owned, {
			relations: { profile: { shared: true } },
		});
		await shared.put(shared.theirs);
	});
});
