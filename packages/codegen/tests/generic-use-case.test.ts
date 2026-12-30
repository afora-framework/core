import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { blueprintOf, entityOf, repositoryOf, StdUseCases } from "@afora/core";
import { auditEntriesOf } from "@afora/core/experimental";
import { Value } from "typebox/value";
import {
	catalog,
	extractSpec,
	generate,
	normalizeSpec,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const owner = { key: "author", context: "userId" };

/** A blog whose use cases are all standard ones. */
const blog: Spec = {
	version: 1,
	name: "blog",
	output: { dir: "src/domain" },
	provider: "inMemory",
	entities: {
		User: { fields: { name: "text" }, plugins: ["authenticatable"] },
		Post: {
			fields: { title: "text", status: "string", author: "User" },
			change: ["title", "status"],
			plugins: ["publishable", "taggable"],
		},
	},
	repositories: {
		Users: { entity: "User", actions: ["findById", "findByEmail", "create"] },
		Posts: {
			entity: "Post",
			deletion: "soft",
			relations: ["Users"],
			actions: [
				"findById",
				"findPage",
				"create",
				"update",
				"delete",
				"restore",
			],
		},
	},
	exceptions: { PostNotFound: { layer: "use-case" } },
	useCases: {
		Register: {
			generic: "register",
			repository: "Users",
			options: { as: "user" },
			description: "Signs a user up.",
			tags: ["accounts"],
		},
		Login: {
			generic: "login",
			repository: "Users",
			options: { errors: { invalid: "UseCaseInvalidCredentials" } },
		},
		CreatePost: {
			generic: "create",
			repository: "Posts",
			options: {
				as: "post",
				omit: ["publishedAt"],
				values: { status: "draft" },
				owner,
			},
		},
		Publish: {
			generic: "publish",
			repository: "Posts",
			options: {
				owner,
				set: { status: "published" },
				errors: { notFound: "PostNotFound" },
			},
		},
		ListPosts: { generic: "list", repository: "Posts" },
		EditPost: { generic: "update", repository: "Posts", deprecated: true },
		TagPost: { generic: "tag", repository: "Posts" },
		DeletePost: { generic: "delete", repository: "Posts" },
		RestorePost: { generic: "restore", repository: "Posts" },
	},
	commands: {
		Blog: {
			useCases: {
				register: "Register",
				login: "Login",
				create: "CreatePost",
				publish: "Publish",
				list: "ListPosts",
				edit: "EditPost",
				tag: "TagPost",
				remove: "DeletePost",
				restore: "RestorePost",
			},
		},
	},
};

// biome-ignore lint/suspicious/noExplicitAny: a JSON draft the tests mutate freely
type Draft = any;
const draft = (change: (spec: Draft) => void): Draft => {
	const copy = JSON.parse(JSON.stringify(blog));
	change(copy);
	return copy;
};
const codes = (spec: unknown) =>
	validateSpec(spec).map((i) => `${i.code}@${i.path.join(".")}`);

describe("catalog", () => {
	test("lists the standard use cases, with what each needs", () => {
		const { useCases } = catalog();
		expect(useCases.map((useCase) => useCase.name)).toEqual(
			StdUseCases.list.map((plugin) => plugin.name),
		);
		expect(useCases.find((useCase) => useCase.name === "publish")).toEqual({
			name: "publish",
			version: "1.0.0",
			description: "Publishes the publishable entity of an id and stores it.",
			actions: ["findById", "update"],
			plugins: ["publishable"],
			options: [
				"as",
				"owner",
				"set",
				"before",
				"after",
				"dependencies",
				"throws",
				"errors",
			],
			ids: { input: ["id"], response: ["item.id"] },
		});
	});

	test("the options it lists are those each use case takes", () => {
		class Everything extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{
				change: ["title"],
				plugins: (ctx) => [
					ctx.publishable,
					ctx.archivable,
					ctx.taggable,
					ctx.authenticatable,
					ctx.verifiable,
				],
			},
		) {}
		const repository = repositoryOf({
			entity: Everything,
			deletion: "soft",
			actions: [
				"findById",
				"findByEmail",
				"findPage",
				"create",
				"update",
				"delete",
				"restore",
				"search",
				"findCursor",
				"aggregate",
			],
			indexes: { words: { where: [], search: ["title"] } },
		});
		class Key extends entityOf(
			blueprintOf((ctx) => ({ title: ctx.string })),
			{ versioned: true, plugins: (ctx) => [ctx.apiKey] },
		) {}
		const keys = repositoryOf({
			entity: Key,
			actions: ["findById", "create", "update"],
		});
		class Device extends entityOf(
			blueprintOf(() => ({})),
			{ expires: { after: { days: 30 } }, plugins: (ctx) => [ctx.session] },
		) {}
		const sessions = repositoryOf({
			entity: Device,
			actions: ["findById", "findPage", "findMany", "delete"],
		});
		for (const info of catalog().useCases) {
			const make = StdUseCases.plugins[
				info.name as keyof typeof StdUseCases.plugins
			].make as unknown as (repository: unknown, options: unknown) => unknown;
			let message = "";
			try {
				const target = info.name.startsWith("apiKey")
					? keys
					: info.name.startsWith("session")
						? sessions
						: info.name.startsWith("audit")
							? auditEntriesOf()
							: repository;
				make(target, { nope: 1 });
			} catch (error) {
				message = (error as Error).message;
			}
			const listed = /\(options: (.+)\)/.exec(message)?.[1]?.split(", ");
			expect([info.name, [...(listed ?? [])].sort()]).toEqual([
				info.name,
				[
					"name",
					"description",
					"tags",
					"deprecated",
					"route",
					"access",
					"limits",
					"idempotent",
					"live",
					...info.options,
				].sort(),
			]);
		}
	});
});

describe("validation", () => {
	test("the fixture is valid and fits the schema", () => {
		expect(validateSpec(blog)).toEqual([]);
		expect(Value.Check(specSchema, blog)).toBe(true);
	});

	test("the members of a team are read in one tenant or by the caller, as the core asks (#643)", () => {
		const over = (generic: string, repository: object, options?: object) =>
			codes({
				version: 1,
				entities: {
					Member: { fields: {}, plugins: ["teamMember"], versioned: true },
				},
				repositories: {
					Members: {
						entity: "Member",
						actions: ["findById", "findPage", "create", "delete"],
						...repository,
					},
				},
				useCases: {
					Go: {
						generic,
						repository: "Members",
						...(options === undefined ? {} : { options }),
					},
				},
			});
		const refused = ["invalid_generic_option@useCases.Go.options"];
		const scope = { scope: { key: "teamId", context: "workspaceId" } };
		for (const generic of ["create", "delete"])
			expect([generic, over(generic, scope)]).toEqual([generic, refused]);
		expect(over("apiKeyCreate", scope)).toEqual(
			expect.arrayContaining(refused),
		);
		expect(over("list", {})).toEqual(refused);
		expect(over("list", scope)).toEqual([]);
		expect(
			over("list", {}, { owner: { key: "memberId", context: "userId" } }),
		).toEqual([]);
	});

	test("refuses in change the keys a plugin keeps, and takes the others (#560, #642, #643)", () => {
		const over = (plugin: string, change: string[]) =>
			codes({
				version: 1,
				entities: {
					Held: {
						fields: { note: "text?" },
						plugins: [plugin],
						versioned: true,
						change,
					},
				},
			});
		const refused = ["plugin_conflict@entities.Held.change.1"];
		for (const [plugin, key] of [
			["teamMember", "role"],
			["teamMember", "memberId"],
			["emailLink", "email"],
			["apiKey", "scopes"],
			["session", "subject"],
		] as const) {
			expect([key, over(plugin, ["note", key])]).toEqual([key, refused]);
		}
		// The keys a plugin itself changes.
		expect(over("emailLink", ["note", "uses"])).toEqual([]);
		expect(over("session", ["note", "generation"])).toEqual([]);
	});

	const cases: [string, (spec: Draft) => void, string][] = [
		[
			"an unknown standard use case",
			(c) => (c.useCases.ListPosts.generic = "nope"),
			"unknown_generic@useCases.ListPosts.generic",
		],
		[
			"an unknown repository",
			(c) => (c.useCases.ListPosts.repository = "Nope"),
			"unknown_repository@useCases.ListPosts.repository",
		],
		[
			"a repository that is something else",
			(c) => (c.useCases.ListPosts.repository = "Post"),
			"wrong_kind@useCases.ListPosts.repository",
		],
		[
			"an action the repository lacks",
			(c) => (c.useCases.ListPosts.repository = "Users"),
			"generic_requires_action@useCases.ListPosts.repository",
		],
		[
			"a plugin the entity lacks",
			(c) => (c.entities.Post.plugins = ["taggable"]),
			"generic_requires_plugin@useCases.Publish.repository",
		],
		[
			"a key of a written use case",
			(c) => (c.useCases.ListPosts.input = "X"),
			"unknown_key@useCases.ListPosts.input",
		],
		[
			"options that are not an object",
			(c) => (c.useCases.ListPosts.options = []),
			"invalid_generic_option@useCases.ListPosts.options",
		],
		[
			"an option the use case does not take",
			(c) => (c.useCases.ListPosts.options = { set: {} }),
			"invalid_generic_option@useCases.ListPosts.options.set",
		],
		[
			"the name as an option",
			(c) => (c.useCases.ListPosts.options = { name: "List" }),
			"invalid_generic_option@useCases.ListPosts.options.name",
		],
		[
			"as that is not an identifier",
			(c) => (c.useCases.CreatePost.options.as = "the post"),
			"invalid_generic_option@useCases.CreatePost.options.as",
		],
		[
			"an owner without context",
			(c) => (c.useCases.CreatePost.options.owner = { key: "author" }),
			"invalid_generic_option@useCases.CreatePost.options.owner",
		],
		[
			"an owner key the entity lacks",
			(c) => (c.useCases.CreatePost.options.owner = { context: "userId" }),
			"invalid_generic_option@useCases.CreatePost.options.owner",
		],
		[
			"an omitted key the entity lacks",
			(c) => (c.useCases.CreatePost.options.omit = ["nope"]),
			"invalid_generic_option@useCases.CreatePost.options.omit",
		],
		[
			"a value for a key the entity lacks",
			(c) => (c.useCases.CreatePost.options.values = { nope: 1 }),
			"invalid_generic_option@useCases.CreatePost.options.values",
		],
		[
			"an order by a key the entity lacks",
			(c) => (c.useCases.ListPosts.options = { orderBy: [{ key: "nope" }] }),
			"invalid_generic_option@useCases.ListPosts.options.orderBy",
		],
		[
			"an error that is not declared",
			(c) => (c.useCases.Publish.options.errors = { notFound: "Nope" }),
			"invalid_generic_option@useCases.Publish.options.errors",
		],
		[
			"an error kind that does not exist",
			(c) => (c.useCases.Publish.options.errors = { missing: "PostNotFound" }),
			"invalid_generic_option@useCases.Publish.options.errors",
		],
		[
			"a description that is not a string",
			(c) => (c.useCases.ListPosts.description = 1),
			"invalid_option@useCases.ListPosts.description",
		],
		[
			"an operation of an unknown use case",
			(c) => delete c.useCases.ListPosts,
			"unknown_use_case@commands.Blog.useCases.list",
		],
	];
	test.each(cases)("%s", (_name, change, expected) => {
		expect(codes(draft(change))).toContain(expected);
	});

	test("a written use case can depend on a standard one", () => {
		const spec = draft((c) => {
			c.useCases.Invite = {
				input: { fields: { email: "email" } },
				response: { fields: {} },
				dependencies: { register: "Register" },
				implementation: {
					steps: [
						{
							call: "register",
							input: {
								name: "Guest",
								email: "$input.email",
								password: "Demo@123",
							},
						},
						{ return: {} },
					],
				},
			};
		});
		expect(validateSpec(spec)).toEqual([]);
	});
});

describe("normalization", () => {
	test("core errors become { core }, and empty options and defaults are dropped", () => {
		const normalized = normalizeSpec(
			draft((c) => {
				c.useCases.ListPosts.options = {};
				c.useCases.ListPosts.tags = [];
				c.useCases.ListPosts.deprecated = false;
			}),
		);
		expect(normalized.useCases?.ListPosts).toEqual({
			generic: "list",
			repository: "Posts",
		});
		expect(normalized.useCases?.Login).toEqual({
			generic: "login",
			repository: "Users",
			options: { errors: { invalid: { core: "UseCaseInvalidCredentials" } } },
		});
		expect(normalized.useCases?.Register).toEqual({
			generic: "register",
			repository: "Users",
			options: { as: "user" },
			description: "Signs a user up.",
			tags: ["accounts"],
		});
	});
});

describe("generation", () => {
	const files = Object.fromEntries(
		generate(blog).map((file) => [file.path, file.contents]),
	);

	test("a standard use case is the plugin called with its repository", () => {
		const useCases = files["src/domain/use-cases.ts"] as string;
		expect(useCases).toMatchSnapshot();
		expect(useCases).toContain(
			'import { StdUseCases, UseCaseInvalidCredentials } from "@afora/core";',
		);
		expect(useCases).toContain(
			"export const Publish = StdUseCases.context.publish(Posts, {",
		);
		expect(useCases).toContain("errors: { notFound: PostNotFound },");
		expect(files["src/domain/commands.ts"]).toContain("create: CreatePost");
		expect(files["src/domain/application.ts"]).toContain("CreatePost");
	});
});

describe("JSON -> generate -> run -> extract", () => {
	const build = async () => {
		const dir = await makeProject(generate(blog));
		projects.push(dir);
		return { dir, domain: await import(join(dir, "src/domain/index.ts")) };
	};

	test("the generated command runs, and the code type-checks", async () => {
		const { dir, domain } = await build();
		const { Blog } = domain.App.commands;
		const { user } = await Blog.run("register", {
			name: "Ana",
			email: "ana@example.com",
			password: "Demo@123",
		});
		const context = { userId: user.id };
		const { post } = await Blog.run("create", { title: "Hi" }, { context });
		expect(post.status).toBe("draft");
		const published = await Blog.run("publish", { id: post.id }, { context });
		expect(published.item.status).toBe("published");
		expect((await Blog.run("list", {})).total).toBe(1);
		await Blog.run("remove", { id: post.id });
		expect((await Blog.run("list", {})).total).toBe(0);
		expect((await Blog.run("restore", { id: post.id })).item.isDeleted).toBe(
			false,
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
	}, 120_000);

	test("extraction gives the spec back, with no import to map", async () => {
		const { domain } = await build();
		const described = domain.App.describe().useCases.CreatePost;
		expect(described.generic).toEqual({
			name: "create",
			version: "1.0.0",
			repository: "Posts",
			options: {
				name: "CreatePost",
				as: "post",
				omit: ["publishedAt"],
				values: { status: "draft" },
				owner,
			},
		});
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(normalizeSpec(blog));
	});
});

describe("before, after, dependencies and throws", () => {
	/** The blog, with an edit that checks its title and records it after. */
	const hooked = draft((c) => {
		c.exceptions.TitleTaken = { layer: "use-case" };
		c.useCases.EditPost.options = {
			before: { import: "../hooks#checkTitle" },
			after: { import: "../hooks#recordEdit" },
			dependencies: { users: "Users", logger: "Logger" },
			throws: ["TitleTaken", "UseCaseEntityConflict"],
		};
	}) as Spec;
	const HOOKS = `
import { TitleTaken } from "./domain/exceptions";

export const edits: string[] = [];

export async function checkTitle({
	input,
	entity,
	dependencies,
}: {
	input: { readonly id: string; readonly title?: string };
	entity: { readonly title: string; readonly author: { readonly id: string } };
	dependencies: { users: { findById(id: string): Promise<unknown> } };
}) {
	if (input.title === "taken") throw new TitleTaken({ source: entity.title });
	if (!(await dependencies.users.findById(entity.author.id))) {
		throw new Error("no author");
	}
	return { ...input, title: input.title?.trim() };
}

export function recordEdit({ entity }: { entity: { readonly title: string } }) {
	edits.push(entity.title);
}
`;
	const IMPORTS = {
		"useCases.EditPost.before": "../hooks#checkTitle",
		"useCases.EditPost.after": "../hooks#recordEdit",
	};

	test("are options of the use cases that write, and checked", () => {
		expect(validateSpec(hooked)).toEqual([]);
		expect(Value.Check(specSchema, hooked)).toBe(true);
		const edit = (options: object) =>
			codes(
				draft((c) => {
					c.useCases.EditPost.options = options;
				}),
			);
		expect(edit({ before: "../hooks#checkTitle" })).toContain(
			"invalid_generic_option@useCases.EditPost.options.before",
		);
		expect(edit({ after: { import: "nope" } })).toContain(
			"invalid_import@useCases.EditPost.options.after",
		);
		expect(edit({ dependencies: { users: "Nope" } })).toContain(
			"unknown_dependency@useCases.EditPost.options.dependencies.users",
		);
		expect(edit({ dependencies: { repository: "Users" } })).toContain(
			"invalid_generic_option@useCases.EditPost.options.dependencies",
		);
		expect(edit({ throws: ["Nope"] })).toContain(
			"invalid_generic_option@useCases.EditPost.options.throws",
		);
		expect(
			codes(
				draft((c) => {
					c.useCases.ListPosts.options = { before: { import: "../h#f" } };
				}),
			),
		).toContain("invalid_generic_option@useCases.ListPosts.options.before");
	});

	test("normalization gives a core exception in throws as { core }", () => {
		expect(normalizeSpec(hooked).useCases?.EditPost).toMatchObject({
			options: { throws: ["TitleTaken", { core: "UseCaseEntityConflict" }] },
		});
	});

	test("generate -> run -> extract", async () => {
		const files = generate(hooked);
		const useCases = files.find(
			(file) => file.path === "src/domain/use-cases.ts",
		)?.contents as string;
		expect(useCases).toContain(
			'import { checkTitle, recordEdit } from "../hooks";',
		);
		expect(useCases).toContain("before: checkTitle,");
		expect(useCases).toContain(
			"dependencies: { users: Users, logger: Logger },",
		);
		expect(useCases).toContain("throws: [TitleTaken, UseCaseEntityConflict],");

		const dir = await makeProject(files, { "src/hooks.ts": HOOKS });
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { edits } = await import(join(dir, "src/hooks.ts"));
		const { Blog } = domain.App.commands;
		const { user } = await Blog.run("register", {
			name: "Ana",
			email: "ana@example.com",
			password: "Demo@123",
		});
		const context = { userId: user.id };
		const { post } = await Blog.run("create", { title: "Hi" }, { context });
		const edited = await Blog.run("edit", { id: post.id, title: "  Hey " });
		expect(edited.item.title).toBe("Hey");
		expect(edits).toEqual(["Hey"]);
		const taken = await Blog.run("edit", {
			id: post.id,
			title: "taken",
		}).catch((error: unknown) => error);
		expect((taken as Error).name).toBe("TitleTaken");
		expect(
			domain.App.useCases.EditPost.errors.map((e: Error) => e.name),
		).toEqual(["UseCaseEntityNotFound", "TitleTaken", "UseCaseEntityConflict"]);

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");

		expect(() => extractSpec(domain.App)).toThrow(/useCases\.EditPost\.before/);
		expect(
			normalizeSpec(extractSpec(domain.App, { imports: IMPORTS })),
		).toEqual(normalizeSpec(hooked));
	}, 120_000);
});

describe("list with where", () => {
	/** The lessons of a module: a key that holds the parent, listed by it. */
	const school: Spec = {
		version: 1,
		name: "school",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Lesson: {
				fields: {
					moduleId: "string",
					title: "text",
					position: "integer",
					tags: { type: "string", list: true },
					note: "string?",
				},
				plugins: ["ownable"],
			},
		},
		repositories: {
			Lessons: {
				entity: "Lesson",
				actions: ["create", "findPage"],
				indexes: { byModule: { where: ["moduleId"], orderBy: "position" } },
			},
		},
		useCases: {
			AddLesson: { generic: "create", repository: "Lessons" },
			ListLessons: {
				generic: "list",
				repository: "Lessons",
				options: {
					where: ["moduleId"],
					orderBy: [{ key: "position" }],
					maxLimit: 50,
				},
			},
		},
		commands: {
			Course: { useCases: { add: "AddLesson", lessons: "ListLessons" } },
		},
	};

	test("validates and fits the schema", () => {
		expect(validateSpec(school)).toEqual([]);
		expect(Value.Check(specSchema, school)).toBe(true);
		expect(
			catalog().useCases.find((u) => u.name === "list")?.options,
		).toContain("where");
	});

	test("refuses a key the entity lacks, a repeated one and one that is not scalar", () => {
		const where = (value: unknown) =>
			codes({
				...school,
				useCases: {
					...school.useCases,
					ListLessons: {
						generic: "list",
						repository: "Lessons",
						options: { where: value },
					},
				},
			});
		const expected =
			"invalid_generic_option@useCases.ListLessons.options.where";
		expect(where(["nope"])).toEqual([expected]);
		expect(where(["moduleId", "moduleId"])).toEqual([expected]);
		expect(where(["tags"])).toEqual([expected]);
		expect(where(["note"])).toEqual([expected]);
		expect(where("moduleId")).toEqual([expected]);
		expect(where(["moduleId"])).toEqual([]);
	});

	test("generate -> run -> extract", async () => {
		const files = generate(school);
		const useCases = files.find(
			(file) => file.path === "src/domain/use-cases.ts",
		)?.contents as string;
		expect(useCases).toContain('where: ["moduleId"]');
		const dir = await makeProject(files);
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { Course } = domain.App.commands;
		const owner = "0190a6a0-0000-7000-8000-00000000000a";
		for (const [moduleId, position] of [
			["m1", 2],
			["m1", 1],
			["m2", 1],
		] as const) {
			await Course.run("add", {
				moduleId,
				title: `${moduleId}-${position}`,
				position,
				tags: [],
				ownerId: owner,
			});
		}
		const page = await Course.run("lessons", { moduleId: "m1" });
		expect(page.items.map((lesson: { title: string }) => lesson.title)).toEqual(
			["m1-1", "m1-2"],
		);
		await expect(Course.run("lessons", {})).rejects.toThrow();
		expect(domain.App.describe().useCases.ListLessons.generic.index).toBe(
			"byModule",
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(
			normalizeSpec(school),
		);
	}, 120_000);
});

describe("create with computed", () => {
	/** A lesson whose position is worked out in `before`, not given. */
	const school: Spec = {
		version: 1,
		name: "school",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Lesson: {
				fields: { moduleId: "string", title: "text", position: "integer" },
			},
		},
		repositories: {
			Lessons: { entity: "Lesson", actions: ["create", "findPage"] },
		},
		useCases: {
			AddLesson: {
				generic: "create",
				repository: "Lessons",
				options: {
					computed: ["position"],
					before: { import: "../hooks#place" },
				},
			},
		},
		commands: { Course: { useCases: { add: "AddLesson" } } },
	};
	const HOOKS = `export function place({ input }: { input: { readonly moduleId: string; readonly title: string } }) {
	return { ...input, position: input.title.length };
}
`;
	const IMPORTS = { "useCases.AddLesson.before": "../hooks#place" };

	test("validates, fits the schema and is catalogued", () => {
		expect(validateSpec(school)).toEqual([]);
		expect(Value.Check(specSchema, school)).toBe(true);
		expect(
			catalog().useCases.find((u) => u.name === "create")?.options,
		).toContain("computed");
	});

	test("refuses what the use case would refuse", () => {
		const options = (value: object) =>
			codes({
				...school,
				useCases: {
					AddLesson: {
						generic: "create",
						repository: "Lessons",
						options: value,
					},
				},
			});
		const before = { import: "../hooks#place" };
		const expected =
			"invalid_generic_option@useCases.AddLesson.options.computed";
		expect(options({ computed: ["position"] })).toEqual([expected]);
		expect(options({ computed: ["nope"], before })).toEqual([expected]);
		expect(options({ computed: ["position", "position"], before })).toEqual([
			expected,
		]);
		expect(options({ computed: "position", before })).toEqual([expected]);
		expect(
			options({ computed: ["position"], values: { position: 1 }, before }),
		).toEqual([expected]);
		expect(options({ computed: ["position"], before })).toEqual([]);
	});

	test("generate -> run -> extract", async () => {
		const files = generate(school);
		const useCases = files.find(
			(file) => file.path === "src/domain/use-cases.ts",
		)?.contents as string;
		expect(useCases).toContain('computed: ["position"]');
		const dir = await makeProject(files, { "src/hooks.ts": HOOKS });
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { Course } = domain.App.commands;
		const { item } = await Course.run("add", { moduleId: "m1", title: "abc" });
		expect(item.position).toBe(3);
		expect(Object.keys(domain.App.describe().useCases.AddLesson.input)).toEqual(
			["moduleId", "title"],
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(
			normalizeSpec(extractSpec(domain.App, { imports: IMPORTS })),
		).toEqual(normalizeSpec(school));
	}, 120_000);
});

describe("an owner key named by the domain", () => {
	/** Events owned by their organizer: a plain id field, no ownable plugin. */
	const events: Spec = {
		version: 1,
		name: "events",
		output: { dir: "src/domain" },
		provider: "inMemory",
		entities: {
			Event: {
				fields: { name: "text", organizerId: "id" },
				change: ["name"],
			},
		},
		repositories: {
			Events: {
				entity: "Event",
				actions: ["findById", "findPage", "create", "update", "delete"],
			},
		},
		useCases: Object.fromEntries(
			(["create", "get", "update", "delete", "list"] as const).map((verb) => [
				`${verb[0]?.toUpperCase()}${verb.slice(1)}Event`,
				{
					generic: verb,
					repository: "Events",
					options: { owner: { key: "organizerId", context: "userId" } },
				},
			]),
		),
		commands: {
			Organizing: {
				context: { fields: { userId: "id" } },
				useCases: {
					create: "CreateEvent",
					get: "GetEvent",
					update: "UpdateEvent",
					remove: "DeleteEvent",
					list: "ListEvent",
				},
			},
		},
	};

	test('owner.key "organizerId" on a plain id field enforces ownership on create/get/update/delete/list like ownable (#424)', async () => {
		expect(validateSpec(events)).toEqual([]);
		const dir = await makeProject(generate(events));
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		const { Organizing: Events } = domain.App.commands;
		const ana = { context: { userId: "0190a6a0-0000-7000-8000-00000000000a" } };
		const bia = { context: { userId: "0190a6a0-0000-7000-8000-00000000000b" } };

		// create stores the caller, whatever the input says
		const { item } = await Events.run("create", { name: "Launch" }, ana);
		expect(item.organizerId).toBe(ana.context.userId);
		await expect(
			Events.run(
				"create",
				{ name: "Other", organizerId: bia.context.userId },
				ana,
			),
		).rejects.toThrow();

		const notFound = { name: "UseCaseEntityNotFound" };
		// another organizer sees nothing and changes nothing
		await expect(Events.run("get", { id: item.id }, bia)).rejects.toMatchObject(
			notFound,
		);
		await expect(
			Events.run("update", { id: item.id, name: "Taken" }, bia),
		).rejects.toMatchObject(notFound);
		await expect(
			Events.run("remove", { id: item.id }, bia),
		).rejects.toMatchObject(notFound);
		expect((await Events.run("list", {}, bia)).total).toBe(0);

		// the organizer does
		expect((await Events.run("get", { id: item.id }, ana)).item.name).toBe(
			"Launch",
		);
		expect(
			(await Events.run("update", { id: item.id, name: "Launch 2" }, ana)).item
				.name,
		).toBe("Launch 2");
		expect((await Events.run("list", {}, ana)).total).toBe(1);
		await Events.run("remove", { id: item.id }, ana);
		expect((await Events.run("list", {}, ana)).total).toBe(0);

		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
	}, 120_000);
});

test("SEC-120: relations names a key that holds an entity at any depth, in create and update", () => {
	const issuesOf = (key: string) =>
		validateSpec({
			version: 1,
			entities: {
				Post: { fields: { title: "text" }, plugins: ["ownable"] },
				Comment: {
					fields: {
						text: "text",
						metas: { fields: { post: "Post" }, list: true },
					},
					change: ["text", "metas"],
					plugins: ["ownable"],
				},
			},
			repositories: {
				Posts: { entity: "Post", actions: ["findById"] },
				Comments: {
					entity: "Comment",
					actions: ["findById", "create", "update"],
					relations: ["Posts"],
				},
			},
			useCases: Object.fromEntries(
				["create", "update"].map((generic) => [
					`${generic}Comment`.replace(/^./, (first) => first.toUpperCase()),
					{
						generic,
						repository: "Comments",
						options: {
							owner: { context: "userId" },
							relations: { [key]: { shared: true } },
						},
					},
				]),
			),
		} as unknown as Spec).map(({ code, path }) => [code, path[1]]);
	expect(issuesOf("metas")).toEqual([]);
	expect(issuesOf("text")).toEqual([
		["invalid_generic_option", "CreateComment"],
		["invalid_generic_option", "UpdateComment"],
	]);
});

describe('update with clear: "empty"', () => {
	const cleared = draft((c) => {
		c.entities.Post.fields.subtitle = "text?";
		c.entities.Post.change.push("subtitle");
		c.useCases.EditPost.options = { clear: "empty" };
	}) as Spec;

	test("is validated, generated and extracted back unchanged, and described (#357)", async () => {
		expect(codes(cleared)).toEqual([]);
		expect(Value.Check(specSchema, cleared)).toBe(true);
		expect(
			codes(
				draft((c) => {
					c.useCases.EditPost.options = { clear: "blank" };
				}),
			),
		).toEqual(["invalid_generic_option@useCases.EditPost.options.clear"]);
		expect(
			codes(
				draft((c) => {
					c.useCases.EditPost.options = { clear: "empty" };
				}),
			),
		).toEqual(["invalid_generic_option@useCases.EditPost.options.clear"]);
		const dir = await makeProject(generate(cleared));
		projects.push(dir);
		const domain = await import(join(dir, "src/domain/index.ts"));
		expect(domain.App.describe().useCases.EditPost.generic.options.clear).toBe(
			"empty",
		);
		expect(normalizeSpec(extractSpec(domain.App))).toEqual(
			normalizeSpec(cleared),
		);
	}, 120_000);
});
