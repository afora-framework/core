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
			response: { fields: { item: "Post?" } },
			dependencies: { posts: "Posts" },
			implementation: {
				steps: [
					{ find: "posts.findById", args: ["$input.post.id"], as: "item" },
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

/** `B0` holds an author; each `B<n>` above it names `B<n-1>` twice, so the paths double per level. */
const doubling = (levels: number, leaf: Record<string, string>): Spec => {
	const blueprints: Record<string, { fields: Record<string, string> }> = {
		B0: { fields: leaf },
	};
	for (let n = 1; n < levels; n++) {
		blueprints[`B${n}`] = { fields: { a: `B${n - 1}`, b: `B${n - 1}` } };
	}
	const top = `B${levels - 1}`;
	return {
		...idsSpec,
		blueprints,
		useCases: {
			Deep: {
				input: { fields: { top } },
				response: { fields: { top } },
				implementation: "class",
			},
		},
		commands: { Blog: { useCases: { deep: "Deep" } } },
	} as unknown as Spec;
};

type Bounded = {
	input: Record<string, string>;
	response: Record<string, string>;
	truncated?: true;
};

describe("useCaseIdsOf: a bound on work and paths", () => {
	test("40 levels of blueprints that double give at most 1000 paths per side and say so (#525)", () => {
		const ids = useCaseIdsOf(
			doubling(40, { key: "id" }),
			"Deep",
		) as unknown as Bounded;
		expect(ids.truncated).toBe(true);
		expect(Object.keys(ids.input)).toHaveLength(1_000);
		expect(Object.keys(ids.response)).toHaveLength(1_000);
	});

	test("40 levels that hold no id stop too, and say so (#525)", () => {
		const ids = useCaseIdsOf(
			doubling(40, { name: "text" }),
			"Deep",
		) as unknown as Bounded;
		expect(ids).toEqual({ input: {}, response: {}, truncated: true });
	});

	test("the targets of a variant count as work (#525)", () => {
		const of: Record<string, unknown> = {};
		for (let n = 0; n < 400; n++)
			of[`t${n}`] = n % 2 ? "Empty" : { fields: {} };
		const spec = doubling(40, {}) as unknown as {
			blueprints: Record<string, unknown>;
		};
		spec.blueprints.Empty = { fields: {} };
		spec.blueprints.B0 = { fields: { v: { variant: { key: "kind", of } } } };
		const started = performance.now();
		const ids = useCaseIdsOf(spec as unknown as Spec, "Deep");
		expect(ids).toEqual({ input: {}, response: {}, truncated: true } as never);
		expect(performance.now() - started).toBeLessThan(2_000);
	});

	test("a chain deeper than 64 types is cut and says so (#525)", () => {
		const blueprints: Record<string, { fields: Record<string, string> }> = {
			C0: { fields: { key: "id" } },
		};
		for (let n = 1; n < 5_000; n++) {
			blueprints[`C${n}`] = { fields: { a: `C${n - 1}` } };
		}
		const spec = {
			...idsSpec,
			blueprints,
			useCases: { Chain: { input: { fields: { top: "C4999" } } } },
		} as unknown as Spec;
		expect(useCaseIdsOf(spec, "Chain")).toEqual({
			input: {},
			response: {},
			truncated: true,
		} as never);
	});

	test("an answer within the bound has no `truncated` (#525)", () => {
		expect(
			Object.keys(useCaseIdsOf(doubling(5, { key: "id" }), "Deep")),
		).toEqual(["input", "response"]);
	});
});
