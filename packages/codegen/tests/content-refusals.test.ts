/** What `@afora/content` refuses as the application loads, told by the validator (#657). */
import { expect, test } from "bun:test";
import { formulaEntriesOf } from "@afora/core/experimental";
import { ContentFormulas } from "../../content/src/index";
import { validateSpec } from "../src";

const options = {
	formulas: JSON.parse(
		JSON.stringify(
			formulaEntriesOf(ContentFormulas, {
				module: "@afora/content",
				export: "ContentFormulas",
			}),
		),
	),
};

function blog(post: object, repository: object, page: object = {}) {
	return {
		version: 1,
		name: "blog",
		provider: "inMemory",
		entities: {
			Post: {
				fields: { title: "text", secret: "text?" },
				versioned: true,
				change: ["title"],
				...post,
			},
			PostRevision: { fields: { entry: "Post?" }, formulas: ["revisioned"] },
			Page: {
				fields: { slug: "text" },
				versioned: true,
				formulas: ["tree"],
				...page,
			},
		},
		repositories: {
			Posts: {
				entity: "Post",
				actions: ["findById", "create", "update"],
				...repository,
			},
			PostRevisions: {
				entity: "PostRevision",
				relations: ["Posts"],
				actions: [
					"findByNumberKey",
					"findByLiveOf",
					"findMany",
					"findPage",
					"create",
					"update",
				],
			},
		},
	};
}

const messages = (spec: object) =>
	validateSpec(spec as never, undefined, options).map(({ message }) => message);

test("a sensitive key on the entry, its hard delete and a tree with no version are told (#657)", () => {
	expect(messages(blog({}, {}))).toEqual([]);
	expect(messages(blog({ sensitive: ["secret"] }, {})).join()).toContain(
		'"secret" of Post is sensitive or encrypted',
	);
	expect(
		messages(blog({}, { actions: ["findById", "update", "delete"] })).join(),
	).toContain('deletion "soft"');
	expect(
		messages(
			blog({}, { deletion: "soft", actions: ["findById", "update", "delete"] }),
		),
	).toEqual([]);
	expect(messages(blog({}, {}, { versioned: false })).join()).toContain(
		'"Page" must be "versioned"',
	);
});
