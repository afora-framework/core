import { describe, expect, test } from "bun:test";
import { catalog, type Spec, validateSpec } from "@afora/codegen";
import { adaptCard, mergeFragment } from "../src/adapt";
import { CATALOG, pagesWithCards } from "./cards-support";

// biome-ignore lint/suspicious/noExplicitAny: specs written as data, changed by each test
type Loose = any;

const cards = pagesWithCards().map(({ card }) => card);
const validate = (spec: unknown) => validateSpec(spec, {}, CATALOG);

/** A card for `spec`, which must be valid: the spec merged with it, or why it is as written. */
function adapt(id: string, spec: Loose) {
	expect(validate(spec)).toEqual([]);
	const card = cards.find((one) => one.id === id);
	if (!card) throw new Error(`No card "${id}".`);
	const adapted = adaptCard(card, {
		spec: spec as Spec,
		plugins: catalog().recordPlugins,
		validate,
	});
	if (adapted.asWritten !== undefined) {
		expect(adapted.fragment).toEqual(card.fragment);
	}
	const after = mergeFragment(
		mergeFragment(spec, adapted.fragment),
		adapted.add ?? {},
	) as Loose;
	return { ...adapted, after };
}

const outputs = { Api: { commands: ["Blog"], pipe: [{ sink: "openapi" }] } };

const pages = (): Loose => ({
	version: 1,
	provider: "inMemory",
	entities: { Page: { fields: { orgId: "id", slug: "slug" } } },
	repositories: {
		Pages: {
			entity: "Page",
			actions: ["create", "findById", "findPage"],
			scope: { key: "orgId", context: "orgId" },
		},
	},
	useCases: {
		ListPages: {
			generic: "list",
			repository: "Pages",
			access: { context: { orgId: "claims.orgId" } },
		},
	},
	commands: { Blog: { useCases: { list: "ListPages" } } },
	outputs,
});

describe("SEC-69: a card changes no value the spec has", () => {
	test("SEC-69: the scope of a repository stays, whatever keys the entity has", () => {
		const both = pages();
		both.entities.Page.fields.tenantId = "id";
		both.useCases.ListPages.access.context.tenantId = "claims.tenantId";
		both.commands.Blog.context = { fields: { orgId: "id", tenantId: "id" } };
		for (const spec of [pages(), both]) {
			expect(adapt("tenant-uniqueness", spec).asWritten).toContain(
				'"Pages" already says its "scope.key"',
			);
		}
	});

	test("SEC-69: a value is refused whatever its key or its kind", () => {
		const spec = (): Loose => ({
			version: 1,
			provider: "inMemory",
			entities: {
				Post: { fields: { title: "text", authorId: "id", status: "text" } },
			},
			repositories: {
				Posts: { entity: "Post", actions: ["findById", "findPage", "create"] },
			},
			useCases: {
				CreatePost: {
					generic: "create",
					repository: "Posts",
					options: { owner: { key: "authorId", context: "userId" } },
					access: { context: { userId: "subject" } },
				},
			},
			commands: { Blog: { useCases: { create: "CreatePost" } } },
			outputs,
		});
		const events = spec();
		events.entities.Post.events = { onCreate: "registered" };
		expect(adapt("domain-events", events).asWritten).toContain(
			'already says its "events.onCreate"',
		);
		const values = spec();
		values.useCases.CreatePost.options.values = { status: "published" };
		expect(adapt("create-fixed-values", values).asWritten).toContain(
			'already says its "options.values.status"',
		);
		const alone = spec();
		alone.useCases.BuyTicket = alone.useCases.CreatePost;
		alone.commands = {
			Blog: { useCases: { buy: "BuyTicket" }, transaction: false },
		};
		delete alone.useCases.CreatePost;
		expect(adapt("count-transaction", alone).asWritten).toContain(
			'already says its "transaction"',
		);
	});
});

const steps = [
	{ find: "posts.findById", args: ["$input.id"], as: "post" },
	{ ensure: "exists", value: "$post", error: "PostNotFound" },
];
const isOwner = {
	ensure: "equals",
	value: "$post.authorId",
	other: "$context.userId",
	error: "PostNotFound",
};
const answer = { return: { title: "$post.title" } };

/** A project whose one use case is written by hand, with `useCase` over its keys. */
const reads = (useCase: object): Loose => ({
	version: 1,
	provider: "inMemory",
	blueprints: { PostView: { fields: { title: "text" } } },
	exceptions: { PostNotFound: { layer: "use-case" } },
	entities: { Post: { fields: { title: "text", authorId: "id" } } },
	repositories: {
		Posts: { entity: "Post", actions: ["findById", "findPage", "delete"] },
	},
	useCases: {
		ReadPost: {
			input: { fields: { id: "id" } },
			response: "PostView",
			dependencies: { posts: "Posts" },
			errors: ["PostNotFound"],
			...useCase,
		},
	},
	commands: { Blog: { useCases: { read: "ReadPost" } } },
	outputs,
});
const caller = {
	context: { fields: { userId: "id" } },
	access: { scopes: ["admin"], context: { userId: "subject" } },
};
const code = { import: "../read.ts#ReadPost" };

describe("SEC-70: a guarded use case counts for each repository it reaches", () => {
	test("SEC-70: what checks its caller in code or in steps is not passed by", () => {
		for (const implementation of [
			code,
			{ steps: [...steps, isOwner, answer] },
			// The same check the other way round.
			{
				steps: [
					...steps,
					{ ...isOwner, value: isOwner.other, other: isOwner.value },
					answer,
				],
			},
		]) {
			for (const id of ["list-by-key", "access-levels"]) {
				const { asWritten } = adapt(id, reads({ ...caller, implementation }));
				expect(asWritten).toBeDefined();
			}
		}
	});

	test("SEC-70: an early return that depends on the caller is a check too (#359)", () => {
		const when = (operator: "eq" | "ne") => ({
			when: { [operator]: ["$post.authorId", "$context.userId"] },
		});
		const masked = { title: "Hidden" };
		const refused = {
			ensure: "true",
			value: false,
			error: "PostNotFound",
		};
		for (const checked of [
			[{ ...when("ne"), return: masked }, answer],
			[{ ...when("eq"), ...answer }, refused, { return: masked }],
			[{ ...when("eq"), ...answer }, { return: masked }],
		]) {
			const implementation = { steps: [...steps, ...checked] };
			for (const id of ["list-by-key", "access-levels"]) {
				const { asWritten } = adapt(id, reads({ ...caller, implementation }));
				expect(asWritten).toBeDefined();
			}
		}
	});

	test("SEC-70: a new use case beside it takes the access, and the owner its steps check", () => {
		const access = { scopes: ["admin"] };
		for (const implementation of [code, { steps: [...steps, answer] }]) {
			const spec = reads({ access, implementation });
			expect(adapt("access-levels", spec).asWritten).toBeDefined();
			const { after, asWritten } = adapt("list-by-key", spec);
			expect(asWritten).toBeUndefined();
			expect(after.useCases.ListAuthorPosts.access).toEqual(access);
		}
	});

	test("SEC-70: a use case reached through another one counts too", () => {
		const spec = reads({
			access: {},
			implementation: { steps: [...steps, answer] },
		});
		spec.useCases.ReadTwice = {
			input: { fields: { id: "id" } },
			response: "PostView",
			dependencies: { read: "ReadPost" },
			access: { scopes: ["admin"] },
			implementation: { import: "../twice.ts#ReadTwice" },
		};
		// Two ways in that ask for different things: which one is for the spec to say.
		expect(adapt("list-by-key", spec).asWritten).toBeDefined();
	});
});
