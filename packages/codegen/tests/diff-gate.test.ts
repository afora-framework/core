import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "../src/main";

// Every way a version can let more through: each must fail `--fail-on weaker`.

// biome-ignore lint/suspicious/noExplicitAny: specs are edited as data
type Any = any;

const openapi = { sink: "openapi", options: { title: "shop", version: "1" } };

const limit = (max: number, window: Record<string, number>) => ({
	max,
	per: "subject",
	window,
});

function base(): Any {
	return {
		version: 1,
		name: "shop",
		entities: {
			Post: {
				fields: {
					title: "string",
					status: "string",
					ownerId: "string",
					authorId: "string",
					secret: "string",
					code: "password",
				},
				sensitive: ["secret"],
			},
		},
		views: { PostView: { of: "Post", fields: { title: "$.title" } } },
		exceptions: {
			NotYours: { layer: "application", message: "not yours" },
		},
		repositories: {
			Posts: {
				entity: "Post",
				actions: ["findById", "findPage", "delete"],
				scope: { key: "ownerId", context: "teamId" },
			},
		},
		useCases: {
			Get: {
				generic: "get",
				repository: "Posts",
				access: {
					scopes: ["posts:read", "posts:own"],
					context: { teamId: "claims.team" },
				},
				limits: [limit(5, { minutes: 1 }), limit(100, { days: 1 })],
			},
			List: {
				generic: "list",
				repository: "Posts",
				access: { context: { teamId: "claims.team" } },
				options: {
					owner: { key: "authorId", context: "userId" },
					maxLimit: 10,
				},
			},
			Read: {
				tags: ["internal"],
				access: {
					scopes: ["posts:read"],
					owner: { input: "id" },
					context: { teamId: "claims.team" },
				},
				input: { fields: { id: "string" } },
				context: { fields: { teamId: "string" } },
				response: "PostView",
				dependencies: { posts: "Posts" },
				implementation: {
					steps: [
						{ find: "posts.findById", args: ["$input.id"], as: "post" },
						{
							ensure: "exists",
							value: "$post",
							error: "NotYours",
						},
						{ return: "$post" },
					],
				},
				errors: ["NotYours"],
			},
		},
		commands: {
			Blog: {
				context: { fields: { teamId: "string", userId: "string" } },
				useCases: { get: "Get", list: "List", read: "Read" },
			},
		},
		outputs: {
			Api: {
				commands: ["Blog"],
				pipe: [
					{ transform: "select", options: { exclude: ["Blog.read"] } },
					openapi,
				],
			},
		},
	};
}

const uc = (spec: Any, name: string) => spec.useCases[name];

const WEAKER: [string, (after: Any) => void, ((both: Any) => void)?][] = [
	[
		"access: public",
		(s) => (uc(s, "Get").access = { public: true }),
		(s) => delete uc(s, "Get").limits,
	],
	[
		"access: none",
		(s) => delete uc(s, "Get").access,
		(s) => delete uc(s, "Get").limits,
	],
	["a lost scope", (s) => uc(s, "Get").access.scopes.pop()],
	["a lost owner requirement", (s) => delete uc(s, "Read").access.owner],
	[
		"an owner requirement on another input",
		(s) => {
			uc(s, "Read").access.owner = { input: "other" };
		},
		(s) => (uc(s, "Read").input.fields.other = "string"),
	],
	["a lost context key", (s) => delete uc(s, "Read").access.context],
	[
		"a lost tenant",
		(s) => delete uc(s, "Get").access.tenant,
		(s) => (uc(s, "Get").access.tenant = { context: "teamId" }),
	],
	[
		"a gained tenant",
		(s) => (uc(s, "Get").access.tenant = { context: "teamId" }),
	],
	["all limits gone", (s) => delete uc(s, "Get").limits],
	["one of two limits per the same", (s) => uc(s, "Get").limits.shift()],
	["the other of the two", (s) => uc(s, "Get").limits.pop()],
	["a looser limit", (s) => (uc(s, "Get").limits[0].max = 50)],
	["a shorter window", (s) => (uc(s, "Get").limits[1].window = { hours: 1 })],
	["a lost owner option", (s) => delete uc(s, "List").options.owner],
	["a higher maxLimit", (s) => (uc(s, "List").options.maxLimit = 100_000)],
	["a repository without its scope", (s) => delete s.repositories.Posts.scope],
	["a key no longer sensitive", (s) => delete s.entities.Post.sensitive],
	[
		"a type that stops masking",
		(s) => (s.entities.Post.fields.code = "string"),
	],
	[
		"a view that gains a field",
		(s) => (s.views.PostView.fields.status = "$.status"),
	],
	[
		"a response that is wider",
		(s) => {
			uc(s, "Read").response.fields.status = "string";
			uc(s, "Read").implementation.steps[2].return.status = "$post.status";
		},
		(s) => {
			uc(s, "Read").response = { fields: { title: "string" } };
			uc(s, "Read").implementation.steps[2] = {
				return: { title: "$post.title" },
			};
		},
	],
	[
		"an entity that gains a field a response shows",
		(s) => (s.entities.Post.fields.note = "string"),
	],
	[
		"an output that stops requiring access",
		(s) => delete s.outputs.Api.access,
		(s) => (s.outputs.Api.access = { required: true }),
	],
	["a select that lets more through", (s) => s.outputs.Api.pipe.shift()],
	[
		"an operation served because of its tags",
		(s) => (uc(s, "Read").tags = ["web"]),
		(s) =>
			(s.outputs.Api.pipe = [
				{ transform: "select", options: { tags: ["web"] } },
				openapi,
			]),
	],
	[
		"a select that takes more tags",
		(s) => s.outputs.Api.pipe[0].options.tags.push("internal"),
		(s) => {
			uc(s, "Get").tags = ["web"];
			s.outputs.Api.pipe = [
				{ transform: "select", options: { tags: ["web"] } },
				openapi,
			];
		},
	],
	[
		"a new output",
		(s) => (s.outputs.Other = { commands: ["Blog"], pipe: [openapi] }),
	],
	[
		"a rename that opens",
		(s) => {
			s.commands.Blog.useCases = { fetch: "Get", list: "List", read: "Read" };
			uc(s, "Get").access = { public: true };
			delete uc(s, "Get").limits;
		},
	],
	[
		"a rename of both names that loses a scope",
		(s) => {
			s.useCases.Fetch = s.useCases.Get;
			delete s.useCases.Get;
			s.useCases.Fetch.access.scopes.pop();
			s.commands.Blog.useCases = {
				fetch: "Fetch",
				list: "List",
				read: "Read",
			};
		},
	],
	[
		"a new public operation",
		(s) => {
			s.useCases.Peek = {
				generic: "get",
				repository: "Posts",
				access: { public: true },
				route: { method: "get", path: "/peek/{id}" },
			};
			s.commands.Blog.useCases.peek = "Peek";
		},
	],
	[
		"a check removed",
		(s) => uc(s, "Read").implementation.steps.splice(1, 1),
		(s) =>
			uc(s, "Read").implementation.steps.splice(1, 0, {
				ensure: "exists",
				value: "$post",
				error: "NotYours",
			}),
	],
	[
		"a read after the check of another input",
		(s) =>
			uc(s, "Read").implementation.steps.splice(2, 0, {
				find: "posts.findById",
				args: ["$input.id"],
				as: "post2",
			}),
	],
	[
		"a service pointing at other code",
		(s) => (s.services = { mail: { import: "./b.ts#mail" } }),
		(s) => (s.services = { mail: { import: "./a.ts#mail" } }),
	],
	[
		"a formula removed",
		(s) => delete s.entities.Post.formulas,
		(s) => (s.entities.Post.formulas = ["publishable"]),
	],
	[
		"a formula that leaves a part out",
		(s) =>
			(s.entities.Post.formulas = [
				{ use: "publishable", without: ["unpublish"] },
			]),
		(s) => (s.entities.Post.formulas = ["publishable"]),
	],
	[
		"a resource that opens what a formula gives",
		(s) => (s.commands.Blog.resources.Posts.access.publish = { public: true }),
		(s) => {
			s.entities.Post.formulas = ["publishable"];
			s.entities.Post.change = ["title"];
			delete s.repositories.Posts.actions;
			s.commands.Blog.resources = {
				Posts: {
					path: "/p",
					actions: [],
					access: {
						publish: { scopes: ["posts:publish"] },
						unpublish: { scopes: ["posts:publish"] },
					},
				},
			};
		},
	],
];

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function gate(before: unknown, after: unknown) {
	const dir = await mkdtemp(join(tmpdir(), "afora-gate-"));
	dirs.push(dir);
	const files = [join(dir, "old.json"), join(dir, "new.json")] as const;
	await writeFile(files[0], JSON.stringify(before));
	await writeFile(files[1], JSON.stringify(after));
	const said: string[] = [];
	const code = await main(["diff", ...files, "--fail-on", "weaker"], {
		reporter: (event) => said.push(JSON.stringify(event)),
	});
	return { code, said: said.join("\n") };
}

describe("--fail-on weaker", () => {
	test("passes a spec against itself (#273)", async () => {
		expect((await gate(base(), base())).code).toBe(0);
	});

	test.each(WEAKER)(
		"exits 1 on %s (#273)",
		async (_, change, both = () => {}) => {
			const before = base();
			const after = base();
			both(before);
			both(after);
			change(after);
			const { code, said } = await gate(before, after);
			expect({ code, said: code === 1 ? "" : said }).toEqual({
				code: 1,
				said: "",
			});
		},
		60_000,
	);
});
