import { expect, test } from "bun:test";
import {
	Authenticatable,
	blueprintOf,
	commandOf,
	entityOf,
	optionalOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { ContentFormulas } from "../src/index";

const { revisioned } = ContentFormulas.context;

/** Declares the revisions of `Entry`; `tenants` scopes one of the two repositories. */
function declare(
	Entry: unknown,
	scoped: { entry?: boolean; revision?: boolean } = {},
	relations: readonly unknown[] = [],
) {
	const scope = { key: "tenantId", context: "tenantId" } as const;
	class Revision extends entityOf(
		blueprintOf((ctx) => ({
			tenantId: ctx.text,
			entry: optionalOf(Entry as never),
		})),
		{ name: "Revision", formulas: [revisioned] },
	) {}
	const Entries = repositoryOf({
		entity: Entry as never,
		actions: ["findById", "update"],
		relations,
		...(scoped.entry ? { scope } : {}),
	} as never);
	const Revisions = repositoryOf({
		entity: Revision,
		relations: [Entries],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
		...(scoped.revision ? { scope } : {}),
	} as never);
	return () =>
		commandOf({
			name: "Content",
			transaction: true,
			context: blueprintOf((ctx) => ({ tenantId: ctx.text })),
			useCases: (ctx) =>
				resourceOf(Revisions, {
					path: "/r",
					actions: [],
					access: {
						published: { public: true },
						publishedList: { public: true },
					},
				} as never)(ctx),
		});
}

/** Why a declaration was refused. */
function reasonOf(declare: () => unknown): string {
	try {
		declare();
	} catch (error) {
		return String(
			(error as { details?: { reason?: unknown } }).details?.reason ?? error,
		);
	}
	return "declared";
}

const change = ["title"] as never;

test("an entry with a sensitive key is refused when declared, with the key named (#657)", () => {
	class Account extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{ name: "Account", change, plugins: [Authenticatable] },
	) {}
	expect(reasonOf(declare(Account))).toContain('"password"');
});

test("an entry with a nested sensitive key is refused too (#657)", () => {
	class Note extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			meta: blueprintOf((inner) => ({ secret: inner.password })),
		})),
		{ name: "Note", change },
	) {}
	expect(reasonOf(declare(Note))).toContain('"meta.secret"');
});

test("an entry of another tenant scope than its revisions is refused (#657)", () => {
	class Page extends entityOf(
		blueprintOf((ctx) => ({ tenantId: ctx.text, title: ctx.text })),
		{ name: "Page", change },
	) {}
	expect(reasonOf(declare(Page, { revision: true }))).toContain("same scope");
	expect(reasonOf(declare(Page, { entry: true }))).toContain("same scope");
	expect(declare(Page, { entry: true, revision: true })).not.toThrow();
});

test("an entry that is ownable is refused: no use case of a revision checks an owner (#657)", () => {
	class Mine extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{ name: "Mine", change, formulas: (ctx) => [ctx.ownable] },
	) {}
	expect(reasonOf(declare(Mine))).toContain('is "ownable"');
});

test("an entry with an entity inside one of its blueprints is refused, with the key named (#657)", () => {
	class Writer extends entityOf(
		blueprintOf((ctx) => ({ name: ctx.text })),
		{ name: "Writer" },
	) {}
	class Story extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			credits: blueprintOf(() => ({ by: Writer })),
		})),
		{ name: "Story", change },
	) {}
	class Letter extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.text,
			signers: blueprintOf((inner) => ({
				all: inner.listOf(blueprintOf(() => ({ by: Writer }))),
			})),
		})),
		{ name: "Letter", change },
	) {}
	const Writers = repositoryOf({ entity: Writer, actions: ["findById"] });
	expect(reasonOf(declare(Story, {}, [Writers]))).toContain('"credits"');
	expect(reasonOf(declare(Letter, {}, [Writers]))).toContain('"signers"');
});

test("an entry that can be deleted for good is refused: its revisions would not read (#657)", () => {
	class Post extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{ name: "Post", change },
	) {}
	const declared = (deletion: "hard" | "soft") => {
		const Posts = repositoryOf({
			entity: Post,
			deletion,
			actions: ["findById", "update", "delete"],
		});
		return () => {
			const { context } = ContentFormulas;
			class PostRevision extends entityOf(
				blueprintOf(() => ({ entry: optionalOf(Post) })),
				{ name: "PostRevision", formulas: [context.revisioned] },
			) {}
			const Revisions = repositoryOf({
				entity: PostRevision,
				relations: [Posts],
				actions: [
					"findByNumberKey",
					"findByLiveOf",
					"findMany",
					"findPage",
					"create",
					"update",
				],
			});
			commandOf({
				name: "Posts",
				transaction: true,
				useCases: (ctx) =>
					resourceOf(Revisions, {
						path: "/r",
						actions: [],
						access: {
							published: { public: true },
							publishedList: { public: true },
						},
					} as never)(ctx),
			});
		};
	};
	expect(reasonOf(declared("hard"))).toContain('deletion "soft"');
	expect(declared("soft")).not.toThrow();
});

test("an entry that expires takes no revisions: they would outlive it (#657)", () => {
	class Offer extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{ name: "Offer", change: ["title"], expires: { after: { days: 1 } } },
	) {}
	expect(reasonOf(declare(Offer))).toContain("expires");
});

test("what writes, or answers a draft, is not declared public (#657)", () => {
	class Post extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.text })),
		{ name: "Post", change },
	) {}
	const Posts = repositoryOf({
		entity: Post,
		actions: ["findById", "update"],
	});
	class PostRevision extends entityOf(
		blueprintOf(() => ({ entry: optionalOf(Post) })),
		{
			name: "PostRevision",
			formulas: [
				ContentFormulas.context.revisioned,
				ContentFormulas.context.scheduled({}),
				ContentFormulas.context.previewable,
			],
		},
	) {}
	const Revisions = repositoryOf({
		entity: PostRevision,
		relations: [Posts],
		actions: [
			"findByNumberKey",
			"findByLiveOf",
			"findMany",
			"findPage",
			"create",
			"update",
		],
	});
	const open = (name: string) => () =>
		commandOf({
			name: "Posts",
			transaction: true,
			useCases: (ctx) =>
				resourceOf(Revisions, {
					path: "/r",
					actions: [],
					access: {
						published: { public: true },
						publishedList: { public: true },
						[name]: { public: true },
					},
				} as never)(ctx),
		});
	for (const name of [
		"revise",
		"revisions",
		"revision",
		"revert",
		"publish",
		"unpublish",
		"schedule",
		"previewLink",
	]) {
		expect([name, reasonOf(open(name))]).toEqual([
			name,
			expect.stringContaining("public"),
		]);
	}
});
