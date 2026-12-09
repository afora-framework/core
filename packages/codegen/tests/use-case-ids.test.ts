import { describe, expect, test } from "bun:test";
import * as codegen from "../src";
import { catalog, type Spec, validateSpec } from "../src";

/** Read off the namespace so a missing export fails each test, not the whole file. */
const useCaseIdsOf = (
	codegen as unknown as {
		useCaseIdsOf(
			spec: Spec,
			name: string,
		): {
			input: Record<string, "string" | "integer">;
			response: Record<string, "string" | "integer">;
		};
	}
).useCaseIdsOf;

/** A serial entity (Post) holding a uuid7 one (Author), served by standard use cases and one with steps. */
export const idsSpec: Spec = {
	version: 1,
	name: "ids",
	entities: {
		Author: { fields: { name: "text" } },
		Post: {
			fields: { title: "text", author: "Author" },
			id: "serial",
			change: ["title"],
		},
	},
	repositories: {
		Authors: { entity: "Author", actions: ["create", "findById"] },
		Posts: {
			entity: "Post",
			relations: ["Authors"],
			actions: ["create", "findById", "findPage", "update", "delete"],
		},
	},
	useCases: {
		GetPost: { generic: "get", repository: "Posts" },
		ListPosts: { generic: "list", repository: "Posts" },
		CreatePost: { generic: "create", repository: "Posts" },
		Reassign: {
			input: { fields: { post: "Post", author: "Author" } },
			response: { fields: { item: "Post" } },
			dependencies: { posts: "Posts" },
			implementation: {
				steps: [
					{ find: "posts.findById", args: ["$input.post"], as: "item" },
					{ return: { item: "$item" } },
				],
			},
		},
	},
	commands: {
		Blog: {
			useCases: {
				get: "GetPost",
				list: "ListPosts",
				create: "CreatePost",
				reassign: "Reassign",
			},
		},
	},
} as Spec;

describe("the wire type of ids per use case: the catalog and useCaseIdsOf", () => {
	test("the spec is valid (#189)", () => {
		expect(validateSpec(idsSpec)).toEqual([]);
	});

	test("each standard use case lists the paths that are ids of its entity (#189)", () => {
		const idsOf = (name: string) =>
			catalog().useCases.find((useCase) => useCase.name === name)?.ids;
		expect(idsOf("get")).toEqual({ input: ["id"], response: ["item.id"] });
		expect(idsOf("list")).toEqual({ input: [], response: ["items[].id"] });
		expect(idsOf("create")).toEqual({ input: [], response: ["item.id"] });
		expect(idsOf("update")?.input).toContain("id");
	});

	test("a standard use case resolves its paths with the id of its entity (#189)", () => {
		expect(useCaseIdsOf(idsSpec, "GetPost")).toEqual({
			input: { id: "integer" },
			response: { "item.id": "integer", "item.author.id": "string" },
		});
		expect(useCaseIdsOf(idsSpec, "ListPosts")).toEqual({
			input: {},
			response: { "items[].id": "integer", "items[].author.id": "string" },
		});
		expect(useCaseIdsOf(idsSpec, "CreatePost")).toEqual({
			input: { authorId: "string" },
			response: { "item.id": "integer", "item.author.id": "string" },
		});
	});

	test("a use case with steps is read from its input and response fields (#189)", () => {
		expect(useCaseIdsOf(idsSpec, "Reassign")).toEqual({
			input: {
				"post.id": "integer",
				"post.author.id": "string",
				"author.id": "string",
			},
			response: { "item.id": "integer", "item.author.id": "string" },
		});
	});
});
