import { describe, expect, test } from "bun:test";
import { generate, repairSpec, validateSpec } from "../src";
import type { Spec, SpecIssue, SpecPatchOperation } from "../src/spec/types";

// biome-ignore lint/suspicious/noExplicitAny: reading and changing JSON of any shape
type JsonObject = Record<string, any>;

const anySpec = (value: unknown) => value as Spec;

/** A blog whose command is named like its repository, with every kind of reference to it. */
const colliding = () => ({
	version: 1,
	name: "blog",
	entities: {
		User: { fields: { name: "text" } },
		Post: { fields: { title: "text", author: "User", blogId: "id" } },
		Blog: { fields: { title: "text" } },
	},
	repositories: {
		Users: { entity: "User", actions: ["findById", "create"] },
		Posts: {
			entity: "Post",
			actions: ["findById", "create", "delete", "findManyByBlogId"],
			relations: ["Users"],
			parents: { blogId: { repository: "Blogs", onDelete: "cascade" } },
		},
		Blogs: { entity: "Blog", actions: ["findById", "create", "delete"] },
	},
	useCases: {
		GetPost: { generic: "get", repository: "Posts" },
		CreateBlog: { generic: "create", repository: "Blogs" },
		CountUsers: {
			input: { fields: { id: "id" } },
			response: { fields: { name: "text?" } },
			dependencies: { Users: "Users", posts: "Posts" },
			implementation: {
				steps: [
					{ find: "Users.findById", args: ["$input.id"], as: "user" },
					{ return: { name: "$user.name" } },
				],
			},
		},
	},
	commands: {
		Posts: { useCases: { get: "GetPost" } },
		Users: { useCases: { count: "CountUsers" } },
		Blogs: { useCases: { create: "CreateBlog" } },
	},
	outputs: {
		Api: {
			commands: ["Posts", "Users", "Blogs"],
			pipe: [
				{
					sink: "openapi",
					options: {
						info: { title: "Blog", version: "1" },
						route: { "Posts.get": { method: "get" } },
					},
				},
			],
		},
	},
});

/** A small spec: a repository and a command of one name, with `more` merged in. */
const small = (more: Record<string, unknown> = {}) => ({
	version: 1,
	entities: { Post: { fields: { title: "text" } } },
	repositories: { Posts: { entity: "Post", actions: ["findById"] } },
	useCases: { GetPost: { generic: "get", repository: "Posts" } },
	commands: { Posts: { useCases: { get: "GetPost" } } },
	...more,
});
const collisions = (spec: unknown, extended = {}) =>
	validateSpec(spec, extended).filter(({ code }) => code === "name_collision");
const safetyOf = (spec: unknown, extended = {}) =>
	collisions(spec, extended)[0]?.fix?.safety;

/** The issues with every fix taken as safe, to see what one to review would do. */
const asSafe = (issues: readonly SpecIssue[]): SpecIssue[] =>
	issues.map(({ fix, ...issue }) =>
		fix ? { ...issue, fix: { ...fix, safety: "safe" } } : issue,
	);
/** Applies `ops` as one safe fix. */
const patch = (spec: unknown, ops: readonly SpecPatchOperation[]) =>
	repairSpec(anySpec(spec), [
		{ path: [], code: "x", message: "x", fix: { safety: "safe", ops } },
	]);

describe("the fix of name_collision", () => {
	test("a command named like its repository: the repository is renamed, with its references (#464)", () => {
		const spec = colliding();
		const { spec: fixed, repaired } = repairSpec(
			anySpec(spec),
			validateSpec(spec),
		);
		expect(repaired.map(({ code, path }) => `${code}@${path}`)).toEqual([
			"name_collision@commands,Blogs",
			"name_collision@commands,Posts",
			"name_collision@commands,Users",
		]);
		const expected = colliding() as JsonObject;
		const { Users, Posts, Blogs } = expected.repositories;
		Posts.relations = ["UsersRepository"];
		Posts.parents.blogId.repository = "BlogsRepository";
		expected.repositories = {
			UsersRepository: Users,
			PostsRepository: Posts,
			BlogsRepository: Blogs,
		};
		expected.useCases.GetPost.repository = "PostsRepository";
		expected.useCases.CreateBlog.repository = "BlogsRepository";
		expected.useCases.CountUsers.dependencies = {
			Users: "UsersRepository",
			posts: "PostsRepository",
		};
		expect(fixed as unknown).toEqual(expected);
		expect(validateSpec(fixed)).toEqual([]);
		expect(generate(fixed).length).toBeGreaterThan(0);
		// the key renamed keeps its place, and commands, routes and operations keep their names
		expect(Object.keys(fixed.repositories ?? {})).toEqual([
			"UsersRepository",
			"PostsRepository",
			"BlogsRepository",
		]);
		expect(fixed.commands as unknown).toEqual(spec.commands);
		expect(fixed.outputs as unknown).toEqual(spec.outputs);
	});

	test("the session repository and the one of auth.check follow the rename (#464)", () => {
		const spec = small({
			useCases: {
				GetPost: { generic: "get", repository: "Posts" },
				Login: {
					generic: "login",
					repository: "Posts",
					options: { sessions: "Posts", dependencies: { all: "Posts" } },
				},
			},
			outputs: {
				Api: {
					commands: ["Posts"],
					pipe: [
						{
							sink: "http",
							options: {
								auth: { check: { repository: "Posts", versionFrom: "v" } },
								docs: { info: { title: "Posts" } },
							},
						},
					],
				},
			},
		});
		// the name may also be a key of the repositories given to the sink in code
		expect(safetyOf(spec)).toBe("review");
		const fixed = repairSpec(anySpec(spec), asSafe(validateSpec(spec)))
			.spec as JsonObject;
		expect(fixed.useCases.Login.options).toEqual({
			sessions: "PostsRepository",
			dependencies: { all: "PostsRepository" },
		});
		expect(fixed.outputs.Api.commands).toEqual(["Posts"]);
		expect(fixed.outputs.Api.pipe[0].options).toEqual({
			auth: { check: { repository: "PostsRepository", versionFrom: "v" } },
			docs: { info: { title: "Posts" } },
		});
	});

	test("the repository of auth.apiKey follows the rename (#642)", () => {
		const spec = small({
			outputs: {
				Api: {
					commands: ["Posts"],
					pipe: [
						{
							sink: "http",
							options: { auth: { apiKey: { repository: "Posts" } } },
						},
					],
				},
			},
		});
		expect(safetyOf(spec)).toBe("review");
		const fixed = repairSpec(anySpec(spec), asSafe(validateSpec(spec)))
			.spec as JsonObject;
		expect(fixed.outputs.Api.pipe[0].options).toEqual({
			auth: { apiKey: { repository: "PostsRepository" } },
		});
	});

	test("an entity keeps its name, and so its table: its repository is renamed (#464)", () => {
		const spec = {
			version: 1,
			entities: { Post: { fields: { title: "text" } } },
			repositories: { Post: { entity: "Post", actions: ["findById"] } },
		};
		const { spec: fixed } = repairSpec(anySpec(spec), validateSpec(spec));
		expect(fixed.entities as unknown).toEqual(spec.entities);
		expect(fixed.repositories as unknown).toEqual({
			PostRepository: { entity: "Post", actions: ["findById"] },
		});
		expect(validateSpec(fixed)).toEqual([]);
	});

	test("a reference that could mean the other declaration is to review, and not applied (#464)", () => {
		const uses = {
			input: { fields: {} },
			response: { fields: {} },
			dependencies: { posts: "Posts" },
			implementation: { steps: [{ return: {} }] },
		};
		const spec = small({
			useCases: {
				Posts: { generic: "get", repository: "Posts" },
				Other: uses,
			},
			commands: undefined,
		});
		expect(safetyOf(spec)).toBe("review");
		const result = repairSpec(anySpec(spec), validateSpec(spec));
		expect(result.spec).toBe(anySpec(spec));
		expect(result.repaired).toEqual([]);
		// the name in options nothing here reads, as a value or as a key
		for (const options of [
			{ of: "Posts" },
			{ by: [{ Posts: { limit: 1 } }] },
		]) {
			expect(
				safetyOf(
					small({
						outputs: {
							Api: {
								commands: ["Posts"],
								pipe: [{ sink: "custom", options }],
							},
						},
					}),
				),
			).toBe("review");
		}
	});

	test("an extended declaration of the name: safe unless it is a repository too (#464)", () => {
		const own = {
			version: 1,
			extends: ["./base"],
			entities: { Post: { fields: { title: "text" } } },
			repositories: { Posts: { entity: "Post", actions: ["findById"] } },
		};
		const base = (more: object) => ({
			"./base": { spec: { version: 1, name: "base", ...more } as Spec },
		});
		const asBlueprint = base({ blueprints: { Posts: { fields: {} } } });
		expect(safetyOf(own, asBlueprint)).toBe("safe");
		const fixed = repairSpec(anySpec(own), validateSpec(own, asBlueprint));
		expect(validateSpec(fixed.spec, asBlueprint)).toEqual([]);
		const asRepository = base({
			entities: { Article: { fields: { title: "text" } } },
			repositories: { Posts: { entity: "Article", actions: ["findById"] } },
		});
		expect(safetyOf(own, asRepository)).toBe("review");
	});

	test("a collision the rename does not resolve carries no fix (#464)", () => {
		const own = {
			version: 1,
			extends: ["./base"],
			entities: { Posts: { fields: { title: "text" } } },
			repositories: { Posts: { entity: "Posts", actions: ["findById"] } },
		};
		const extended = {
			"./base": {
				spec: {
					version: 1,
					name: "base",
					blueprints: { Posts: { fields: {} } },
				} as Spec,
			},
		};
		const fixes = collisions(own, extended).map(({ path, fix }) => [
			path[0],
			fix?.safety,
		]);
		expect(fixes).toEqual([
			["entities", undefined],
			["repositories", "safe"],
		]);
		const { spec, repaired } = repairSpec(
			anySpec(own),
			validateSpec(own, extended),
		);
		expect(repaired.map(({ path }) => path[0])).toEqual(["repositories"]);
		expect(collisions(spec, extended).map(({ path }) => path[0])).toEqual([
			"entities",
		]);
	});

	test("no fix when no repository is involved or the new name is in use (#464)", () => {
		expect(
			collisions({
				version: 1,
				blueprints: { Post: { fields: {} } },
				records: { Post: { fields: {} } },
			})[0],
		).not.toHaveProperty("fix");
		const inUse = [
			{ blueprints: { PostsRepository: { fields: {} } } },
			{ services: { PostsRepository: { import: "./x.ts#x" } } },
			{
				useCases: {
					GetPost: { generic: "get", repository: "PostsRepository" },
				},
			},
		];
		for (const more of inUse) {
			expect(collisions(small(more))).toHaveLength(1);
			expect(collisions(small(more))[0]).not.toHaveProperty("fix");
		}
	});

	test("three declarations of one name: only the collision the rename fixes carries it (#464)", () => {
		const spec = small({
			useCases: { Posts: { generic: "get", repository: "Posts" } },
			commands: { Posts: { useCases: { get: "Posts" } } },
		});
		const { spec: fixed, repaired } = repairSpec(
			anySpec(spec),
			validateSpec(spec),
		);
		expect(repaired.map(({ path }) => path)).toEqual([["useCases", "Posts"]]);
		expect(collisions(fixed).map(({ path }) => path)).toEqual([
			["commands", "Posts"],
		]);
	});
});

describe("repairSpec", () => {
	test("never changes its input, and gives it back when nothing applies (#464)", () => {
		const freeze = <T>(value: T): T => {
			if (typeof value === "object" && value !== null) {
				for (const item of Object.values(value)) freeze(item);
				Object.freeze(value);
			}
			return value;
		};
		const spec = freeze(colliding());
		const before = JSON.stringify(spec);
		const result = repairSpec(anySpec(spec), validateSpec(spec));
		expect(JSON.stringify(spec)).toBe(before);
		expect(result.spec).not.toBe(anySpec(spec));
		expect(repairSpec(anySpec(spec), []).spec).toBe(anySpec(spec));
	});

	test("applies the operations of RFC 6902, with escaped pointers (#464)", () => {
		const spec = { "a/b": { "c~d": 1 }, list: [1, 2, 3] };
		expect(
			patch(spec, [
				{ op: "test", path: "/a~1b/c~0d", value: 1 },
				{ op: "replace", path: "/a~1b/c~0d", value: 2 },
				{ op: "copy", from: "/a~1b/c~0d", path: "/list/-" },
				{ op: "remove", path: "/list/0" },
				{ op: "add", path: "/list/1", value: 9 },
				{ op: "move", from: "/a~1b", path: "/~01" },
			]).spec as unknown,
		).toEqual({ "~1": { "c~d": 2 }, list: [2, 9, 3, 2] });
	});

	test("refuses a pointer that reaches a prototype, and applies a fix whole or not at all (#464)", () => {
		const spec = JSON.parse('{"a":{"__proto__":{"x":1},"b":1}}');
		const refused: SpecPatchOperation[] = [
			{ op: "add", path: "/__proto__/polluted", value: 1 },
			{ op: "add", path: "/a/__proto__", value: {} },
			{ op: "replace", path: "/a/__proto__/x", value: 2 },
			{ op: "add", path: "/constructor", value: 1 },
			{ op: "add", path: "/a/constructor/prototype/x", value: 1 },
			{ op: "move", from: "/a/b", path: "/a/prototype" },
			{ op: "copy", from: "/a/__proto__", path: "/c" },
			{ op: "replace", path: "/a/missing", value: 1 },
			{ op: "replace", path: "/a/toString", value: 1 },
			{ op: "add", path: "a", value: 1 },
			{ op: "add", path: "/a~2", value: 1 },
			{ op: "move", from: "/a", path: "/a/b" },
			{ op: "test", path: "/a/b", value: 2 },
		];
		for (const op of refused) {
			const result = patch(spec, [
				{ op: "replace", path: "/a/b", value: 5 },
				op,
			]);
			expect(result.repaired).toEqual([]);
			expect(result.spec).toBe(spec);
		}
		expect(({} as Record<string, unknown>).polluted).toBeUndefined();
		// an own "__proto__" key on the way is copied as a key
		const kept = patch(spec, [{ op: "replace", path: "/a/b", value: 5 }]);
		expect(JSON.stringify(kept.spec)).toBe('{"a":{"__proto__":{"x":1},"b":5}}');
	});

	test("every fix is written for the spec as given: one after a rename still finds its place (#464)", () => {
		const fix = (...ops: SpecPatchOperation[]): SpecIssue => ({
			path: [],
			code: "x",
			message: "x",
			fix: { safety: "safe", ops },
		});
		const issues = [
			fix({ op: "move", from: "/a", path: "/b" }),
			fix({ op: "replace", path: "/a/list/1", value: 9 }),
			fix({ op: "remove", path: "/a/list/0" }),
			// the indexes of the list shifted: it could name another item
			fix({ op: "replace", path: "/a/list/1", value: 0 }),
			fix({ op: "replace", path: "/c", value: 2 }),
		];
		const { spec, repaired } = repairSpec(
			anySpec({ a: { list: [1, 2, 3] }, c: 1 }),
			issues,
		);
		expect(spec as unknown).toEqual({ b: { list: [9, 3] }, c: 2 });
		expect(repaired).toEqual(issues.filter((_, index) => index !== 3));
	});

	test("a fix to review is never applied (#464)", () => {
		const issue: SpecIssue = {
			path: [],
			code: "x",
			message: "x",
			fix: { safety: "review", ops: [{ op: "remove", path: "/version" }] },
		};
		expect(repairSpec({ version: 1 }, [issue])).toEqual({
			spec: { version: 1 },
			repaired: [],
		});
	});
});
