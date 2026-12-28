import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function setup(
	files: Record<string, string> = {},
	options: { app?: string } = {},
) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir, ...options });
	clients.push(client);
	return { dir, client };
}

// A project written by hand: no afora.json, a hand-written execute, decorators.
const APP_TS = `import {
	Access,
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	openapi,
	outputOf,
	Route,
	repositoryOf,
	useCaseOf,
} from "@afora/core";

export class Post extends entityOf(
	blueprintOf((ctx) => ({ slug: ctx.slug, title: ctx.text })),
	{ unique: ["slug"] },
) {}
export const Posts = repositoryOf({
	entity: Post,
	actions: ["findBySlug", "create"],
});

@Route("GET", "/posts/{slug}")
export class GetPost extends useCaseOf({
	name: "GetPost",
	description: "One post, by slug.",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.slug })),
	response: blueprintOf(() => ({ post: Post })),
	dependencies: { posts: Posts },
}) {
	override async execute() {
		const post = await this.dependencies.posts.findBySlug(this.input.slug);
		if (!post) throw new Error("missing");
		return { post };
	}
}

@Route("POST", "/posts", { status: 201 })
@Access({ scopes: ["posts:write"], context: { userId: "subject" } })
export class WritePost extends useCaseOf({
	name: "WritePost",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.slug, title: ctx.text })),
	response: blueprintOf(() => ({ post: Post })),
	context: blueprintOf((ctx) => ({ userId: ctx.string })),
	limits: [{ max: 5, per: "subject", window: { minutes: 1 } }],
	dependencies: { posts: Posts },
}) {
	override async execute() {
		return { post: await this.dependencies.posts.create(new Post(this.input)) };
	}
}

export class Ping extends useCaseOf({
	name: "Ping",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
}) {
	override async execute() {
		return { ok: true };
	}
}

export const Blog = commandOf({
	name: "Blog",
	useCases: { getPost: GetPost, writePost: WritePost },
});
export const Health = commandOf({ name: "Health", useCases: { ping: Ping } });
export const Docs = outputOf({
	name: "Docs",
	commands: [Blog],
	pipe: [
		openapi({
			info: { title: "Blog", version: "1.0.0" },
			basePath: "/api",
			route: { "Blog.getPost": { path: "/articles/{slug}" } },
		}),
	],
});

export const App = applicationOf({
	name: "blog",
	entities: { Post },
	repositories: { Posts },
	useCases: { GetPost, WritePost, Ping },
	commands: { Blog, Health },
	outputs: { Docs },
	provider: inMemoryProvider(),
});
`;

describe("the instructions of the server", () => {
	const CODE =
		"This project is written in code (--app): to add to it, write TypeScript, in its style, not a spec, and do not create an afora.json";

	test("a project started with --app is told to stay in code", async () => {
		const { client } = await setup(
			{ "src/app.ts": APP_TS },
			{ app: "src/app.ts#App" },
		);
		expect(client.client.getInstructions()).toContain(CODE);
	});

	test("a project without --app is not", async () => {
		const { client } = await setup();
		expect(client.client.getInstructions()).not.toContain(CODE);
	});
});

describe("afora_project", () => {
	test("maps a project written in code, with no afora.json", async () => {
		const { client } = await setup(
			{ "src/app.ts": APP_TS },
			{ app: "src/app.ts#App" },
		);
		const { isError, data } = await client.call("afora_project");
		expect(isError, JSON.stringify(data)).toBe(false);
		expect(data.source).toBe("app");
		expect(data.name).toBe("blog");
		expect(data.entities).toEqual([
			{
				name: "Post",
				fields: ["slug", "title"],
				plugins: [],
				id: { strategy: "uuid7", wire: "string" },
			},
		]);
		expect(data.repositories).toEqual([
			{ name: "Posts", entity: "Post", actions: ["findBySlug", "create"] },
		]);
		expect(
			data.operations.map((operation: Record<string, unknown>) => [
				operation.id,
				operation.implementation,
				operation.route,
				operation.access,
			]),
		).toEqual([
			[
				"Blog.getPost",
				"code",
				{ method: "get", path: "/posts/{slug}" },
				undefined,
			],
			[
				"Blog.writePost",
				"code",
				{ method: "post", path: "/posts", status: 201 },
				{ scopes: ["posts:write"], context: { userId: "subject" } },
			],
			["Health.ping", "code", undefined, undefined],
		]);
		expect(data.operations[0].description).toBe("One post, by slug.");
		expect(data.operations[0].input).toEqual(["slug"]);
		// The limits of an operation (#276).
		expect(data.operations[1].limits).toEqual([
			{ max: 5, per: "subject", window: { minutes: 1 } },
		]);
		expect(data.outputs).toEqual([
			{
				name: "Docs",
				sink: "openapi",
				basePath: "/api",
				authentication:
					"not in the sink options (an authenticator hook is code)",
				routes: [
					{
						operation: "Blog.getPost",
						useCase: "GetPost",
						method: "get",
						path: "/api/articles/{slug}",
						status: 200,
						routedBy: "sink",
						access: "open",
					},
					{
						operation: "Blog.writePost",
						useCase: "WritePost",
						method: "post",
						path: "/api/posts",
						status: 201,
						routedBy: "use case",
						access: "scopes: posts:write",
					},
				],
			},
		]);
		expect(data.notes).toEqual([
			'Output "Docs": Blog.getPost declare no access beside operations that do; say { "public": true } where anyone may call.',
			"No output serves the command(s) Health: their operations run only in process.",
		]);
	});

	test("shows that a sink was given hooks in code", async () => {
		const hono = JSON.stringify(
			resolve(import.meta.dir, "../../hono/src/index.ts"),
		);
		const app = APP_TS.replace(
			"export const App",
			`import { hono } from ${hono};
export const Api = outputOf({
	name: "Api",
	commands: [Blog],
	pipe: [hono({ basePath: "/v1" }, { authenticator: () => null })],
});
export const Open = outputOf({
	name: "Open",
	commands: [Blog],
	pipe: [hono({ basePath: "/open" })],
});

export const App`,
		).replace("outputs: { Docs }", "outputs: { Docs, Api, Open }");
		const { client } = await setup(
			{ "src/app.ts": app },
			{ app: "src/app.ts#App" },
		);
		const { isError, data } = await client.call("afora_project");
		expect(isError, JSON.stringify(data)).toBe(false);
		const outputs = Object.fromEntries(
			data.outputs.map((output: Record<string, unknown>) => [
				output.name,
				output,
			]),
		);
		expect(outputs.Api.hooks).toBe(true);
		expect(outputs.Api.authentication).toBe(
			"not in the sink options; the sink is given hooks in code, which may hold an authenticator",
		);
		expect(outputs.Open.hooks).toBeUndefined();
		expect(data.notes).toContain(
			'Output "Api": 1 operation(s) declare an access and its sink options have no "auth"; the stage is given hooks in code, which must hold an authenticator, or they answer 401.',
		);
		expect(data.notes).toContain(
			'Output "Open": 1 operation(s) declare an access and its sink options have no "auth". Unless the stage is given an authenticator in code (its hooks), they answer 401.',
		);
		// Extraction does not drop the hooks: it asks where the stage is exported from.
		const code = {
			"useCases.GetPost": "../app#GetPost",
			"useCases.WritePost": "../app#WritePost",
			"useCases.Ping": "../app#Ping",
		};
		const unmapped = await client.call("afora_extract", {
			app: "src/app.ts#App",
			imports: code,
		});
		expect(unmapped.isError).toBe(true);
		expect(JSON.stringify(unmapped.data)).toContain("outputs.Api.pipe.0");
		const mapped = await client.call("afora_extract", {
			app: "src/app.ts#App",
			imports: { ...code, "outputs.Api.pipe.0": "../api#apiSink" },
		});
		expect(mapped.isError, JSON.stringify(mapped.data)).toBe(false);
		expect(mapped.data.spec.outputs.Api.pipe).toEqual([
			{ import: "../api#apiSink" },
		]);
		expect(mapped.data.spec.outputs.Open.pipe).toEqual([
			{ sink: "hono", options: { basePath: "/open" } },
		]);
	});

	test("reads a stage named by an import from the application, with its base path on the routes (#217)", async () => {
		const hono = JSON.stringify(
			resolve(import.meta.dir, "../../hono/src/index.ts"),
		);
		const app = APP_TS.replace(
			"export const App",
			`import { hono } from ${hono};
export const Api = outputOf({
	name: "Api",
	commands: [Blog],
	pipe: [hono({ basePath: "/v1" }, { authenticator: () => null })],
});

export const App`,
		).replace("outputs: { Docs }", "outputs: { Api }");
		const { dir, client } = await setup(
			{ "src/app.ts": app },
			{ app: "src/app.ts#App" },
		);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "blog",
				entities: { Item: { fields: { name: "text" } } },
				repositories: { Items: { entity: "Item", actions: ["create"] } },
				useCases: {
					AddItem: {
						generic: "create",
						repository: "Items",
						route: { method: "post", path: "/items", status: 201 },
					},
				},
				commands: { Blog: { useCases: { addItem: "AddItem" } } },
				outputs: {
					Api: { commands: ["Blog"], pipe: [{ import: "../stages#api" }] },
				},
			}),
		);
		const view = await client.call("afora_project", { source: "file" });
		expect(view.isError, JSON.stringify(view.data)).toBe(false);
		const api = view.data.outputs.find(
			(output: Record<string, unknown>) => output.name === "Api",
		);
		expect(api.sink).toBe("hono");
		expect(api.basePath).toBe("/v1");
		expect(api.hooks).toBe(true);
		expect(api.authentication).toContain("hooks in code");
		// The routes shown are the ones of the stage, under its base path.
		expect(
			api.routes.map((route: Record<string, unknown>) => [
				route.operation,
				route.method,
				route.path,
			]),
		).toEqual([["Blog.addItem", "post", "/v1/items"]]);
		// Without the application there is nothing to read the stage from.
		const skipped = await client.call("afora_project", {
			source: "file",
			compare: false,
		});
		const opaque = skipped.data.outputs.find(
			(output: Record<string, unknown>) => output.name === "Api",
		);
		expect(opaque.sink).toBeUndefined();
	});

	test("reads an application given to the tool, and refuses one outside the project", async () => {
		const { client } = await setup({ "src/app.ts": APP_TS });
		const given = await client.call("afora_project", {
			app: "src/app.ts#App",
		});
		expect(given.data.operations).toHaveLength(3);
		const outside = await client.call("afora_project", {
			app: "../outside.ts#App",
		});
		expect(outside.isError).toBe(true);
		expect(outside.data).toContain("outside the project");
		const none = await client.call("afora_project");
		expect(none.isError).toBe(true);
		expect(none.data).toContain("no afora.json");
	});

	test("shows the topics of a live query (#369)", async () => {
		const { dir, client } = await setup();
		const live = { topics: ["items"] };
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "shop",
				entities: { Item: { fields: { name: "text" } } },
				repositories: {
					Items: { entity: "Item", actions: ["findPage"], scans: "allow" },
				},
				useCases: {
					ListItems: { generic: "list", repository: "Items", live },
				},
				commands: { Catalog: { useCases: { list: "ListItems" } } },
			}),
		);
		const { isError, data } = await client.call("afora_project");
		expect(isError, JSON.stringify(data)).toBe(false);
		expect(data.operations[0].live).toEqual(live);
	});

	test("shows the streams of an output (#674)", async () => {
		const { dir, client } = await setup();
		const options = {
			path: "/events",
			topics: ["items/*"],
			publisher: "live",
		};
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "shop",
				publishers: { live: { import: "./live.ts#live" } },
				entities: { Item: { fields: { name: "text" } } },
				repositories: { Items: { entity: "Item", actions: ["create"] } },
				useCases: { AddItem: { generic: "create", repository: "Items" } },
				commands: { Catalog: { useCases: { addItem: "AddItem" } } },
				outputs: {
					Api: {
						commands: ["Catalog"],
						pipe: [{ transform: "sse", options }, { sink: "hono" }],
					},
				},
			}),
		);
		const { isError, data } = await client.call("afora_project");
		expect(isError, JSON.stringify(data)).toBe(false);
		expect(data.outputs[0].streams).toEqual([
			{ ...options, access: "any authenticated caller" },
		]);
	});

	test("maps an afora.json, with default routes and the notes on access", async () => {
		const { dir, client } = await setup();
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "shop",
				entities: { Item: { fields: { name: "text" } } },
				repositories: {
					Items: { entity: "Item", actions: ["findById", "create", "delete"] },
				},
				useCases: {
					AddItem: {
						generic: "create",
						repository: "Items",
						access: { scopes: ["items:write"] },
					},
					RemoveItem: {
						generic: "delete",
						repository: "Items",
						route: { method: "delete", path: "/items/{id}", status: 204 },
						access: { public: true },
					},
				},
				commands: {
					Catalog: { useCases: { addItem: "AddItem", remove: "RemoveItem" } },
				},
				outputs: {
					Api: {
						commands: ["Catalog"],
						pipe: [
							{
								sink: "openapi",
								options: { info: { title: "Shop", version: "1" } },
							},
						],
					},
				},
			}),
		);
		const { data } = await client.call("afora_project");
		expect(data.source).toBe("file");
		expect(
			data.operations.map((o: { implementation: string }) => o.implementation),
		).toEqual(["standard:create", "standard:delete"]);
		expect(
			data.outputs[0].routes.map((route: Record<string, unknown>) => [
				route.method,
				route.path,
				route.status,
				route.routedBy,
				route.access,
			]),
		).toEqual([
			["post", "/catalog/add-item", 200, "default", "scopes: items:write"],
			["delete", "/items/{id}", 204, "use case", "public"],
		]);
		expect(data.notes).toEqual([]);
	});

	test("warns about operations with no access even when none declares one, and is quiet for public (#270)", async () => {
		const shop = (access?: object, outputAccess?: object) => ({
			version: 1,
			name: "shop",
			entities: { Item: { fields: { name: "text" } } },
			repositories: {
				Items: { entity: "Item", actions: ["findById", "create"] },
			},
			useCases: {
				AddItem: {
					generic: "create",
					repository: "Items",
					...(access === undefined ? {} : { access }),
				},
			},
			commands: { Catalog: { useCases: { addItem: "AddItem" } } },
			outputs: {
				Api: {
					commands: ["Catalog"],
					...(outputAccess === undefined ? {} : { access: outputAccess }),
					pipe: [
						{
							sink: "openapi",
							options: { info: { title: "Shop", version: "1" } },
						},
					],
				},
			},
		});
		const { dir, client } = await setup();
		await writeFile(join(dir, "afora.json"), JSON.stringify(shop()));
		const open = await client.call("afora_project");
		expect(open.data.notes).toEqual([
			'Output "Api": Catalog.addItem declare no access, so anyone may call them; say { "public": true } where that is meant, or set access: { "required": true } on the output to refuse them.',
		]);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify(shop({ public: true })),
		);
		const quiet = await client.call("afora_project");
		expect(quiet.data.notes).toEqual([]);
		// A select that removes the open operation, or an output that requires access, is not advised.
		const removed = shop();
		removed.outputs.Api.pipe.unshift({
			transform: "select",
			options: { exclude: ["Catalog.addItem"] },
		} as never);
		await writeFile(join(dir, "afora.json"), JSON.stringify(removed));
		expect((await client.call("afora_project")).data.notes).toEqual([]);
		const required = shop(undefined, { required: true });
		await writeFile(join(dir, "afora.json"), JSON.stringify(required));
		expect(
			(await client.call("afora_project")).data.notes.filter((note: string) =>
				note.includes('"required": true'),
			),
		).toEqual([]);
	});

	test("source chooses between the application and afora.json", async () => {
		const { dir, client } = await setup(
			{ "src/app.ts": APP_TS },
			{ app: "src/app.ts#App" },
		);
		const missing = await client.call("afora_project", { source: "file" });
		expect(missing.isError).toBe(true);
		expect(missing.data).toContain("no afora.json");
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "from-file",
				blueprints: { A: { fields: { x: "text" } } },
			}),
		);
		// The application is the default when the server knows one.
		expect((await client.call("afora_project")).data.name).toBe("blog");
		const file = await client.call("afora_project", { source: "file" });
		expect(file.data.source).toBe("file");
		expect(file.data.name).toBe("from-file");
		expect(
			(await client.call("afora_project", { source: "app" })).data.source,
		).toBe("app");
		const both = await client.call("afora_project", {
			source: "file",
			app: "src/app.ts#App",
		});
		expect(both.isError).toBe(true);
		const other = await client.call("afora_project", { source: "nope" });
		expect(other.isError).toBe(true);
	});

	test("with both, drift says where the application and afora.json differ", async () => {
		const { dir, client } = await setup(
			{ "src/app.ts": APP_TS },
			{ app: "src/app.ts#App" },
		);
		const spec = {
			version: 1,
			name: "blog",
			entities: {
				Post: { fields: { slug: "slug", title: "text" }, unique: ["slug"] },
			},
			repositories: {
				Posts: { entity: "Post", actions: ["create", "findBySlug"] },
			},
			useCases: {
				GetPost: {
					route: { method: "GET", path: "/posts/{slug}" },
					input: { fields: { slug: "slug" } },
					response: { fields: { post: "Post" } },
					dependencies: { posts: "Posts" },
					implementation: { import: "../app#GetPost" },
				},
				WritePost: {
					route: { method: "post", path: "/posts", status: 201 },
					access: { context: { userId: "subject" }, scopes: ["posts:write"] },
					limits: [{ max: 5, per: "subject", window: { minutes: 1 } }],
					input: { fields: { slug: "slug", title: "text" } },
					response: { fields: { post: "Post" } },
					context: { fields: { userId: "string" } },
					dependencies: { posts: "Posts" },
					implementation: { import: "../app#WritePost" },
				},
				Ping: {
					input: { fields: {} },
					response: { fields: { ok: "boolean" } },
					implementation: { import: "../app#Ping" },
				},
			},
			commands: {
				Blog: { useCases: { getPost: "GetPost", writePost: "WritePost" } },
				Health: { useCases: { ping: "Ping" } },
			},
			outputs: {
				Docs: {
					commands: ["Blog"],
					pipe: [
						{
							sink: "openapi",
							options: {
								info: { title: "Blog", version: "1.0.0" },
								basePath: "/api",
								route: { "Blog.getPost": { path: "/articles/{slug}" } },
							},
						},
					],
				},
			},
		};
		const write = (value: unknown) =>
			writeFile(join(dir, "afora.json"), JSON.stringify(value));

		await write(spec);
		const same = await client.call("afora_project");
		expect(same.data.source).toBe("app");
		expect(same.data.drift).toEqual({
			between: ["src/app.ts#App", "afora.json"],
			inSync: true,
			differences: [],
		});

		// The spec, fallen behind the code in six ways.
		const behind = JSON.parse(JSON.stringify(spec));
		behind.useCases.WritePost.access = { scopes: ["posts:admin"] };
		behind.useCases.GetPost.route = { method: "get", path: "/p/{slug}" };
		behind.useCases.Ping.implementation = {
			steps: [{ return: { ok: true } }],
		};
		behind.repositories.Posts.actions = ["create"];
		behind.entities.Tag = { fields: { name: "text" } };
		delete behind.commands.Health;
		behind.outputs.Docs.pipe[0].options.route = {};
		await write(behind);
		const { data } = await client.call("afora_project", { source: "file" });
		expect(data.source).toBe("file");
		expect(data.drift.inSync).toBe(false);
		expect(data.drift.differences).toEqual([
			'The entity "Tag" is in afora.json and not in the application.',
			'The repository "Posts" has the actions [create, findBySlug] in the application and [create] in afora.json.',
			'The operation "Health.ping" is in the application and not in afora.json.',
			'The route of "Blog.getPost" is {"method":"get","path":"/posts/{slug}"} in the application and {"method":"get","path":"/p/{slug}"} in afora.json.',
			'The access of "Blog.writePost" is {"scopes":["posts:write"],"context":{"userId":"subject"}} in the application and {"scopes":["posts:admin"]} in afora.json.',
			'The output "Docs" serves "Blog.getPost" at GET /api/articles/{slug} (200) in the application and at GET /api/p/{slug} (200) in afora.json.',
		]);

		const skipped = await client.call("afora_project", { compare: false });
		expect(skipped.data).not.toHaveProperty("drift");
	});

	test("the scope of a repository is shown, and compared in drift (#352)", async () => {
		const { dir, client } = await setup(
			{
				"src/app.ts": `import { applicationOf, blueprintOf, entityOf, repositoryOf } from "@afora/core";
class Page extends entityOf(blueprintOf((ctx) => ({ siteId: ctx.string }))) {}
const Pages = repositoryOf({
	entity: Page,
	actions: ["create"],
	scope: { key: "siteId", context: "site" },
});
export const App = applicationOf({ name: "sites", entities: { Page }, repositories: { Pages } });
`,
			},
			{ app: "src/app.ts#App" },
		);
		const scope = { key: "siteId", context: "site" };
		const spec = {
			version: 1,
			name: "sites",
			entities: { Page: { fields: { siteId: "string" } } },
			repositories: { Pages: { entity: "Page", actions: ["create"], scope } },
		};
		const write = (value: unknown) =>
			writeFile(join(dir, "afora.json"), JSON.stringify(value));
		await write(spec);
		for (const source of ["app", "file"]) {
			const { data } = await client.call("afora_project", { source });
			expect(data.repositories).toEqual([
				{ name: "Pages", entity: "Page", actions: ["create"], scope },
			]);
			expect(data.drift.inSync).toBe(true);
		}
		const { scope: _scope, ...plain } = spec.repositories.Pages;
		await write({ ...spec, repositories: { Pages: plain } });
		const { data } = await client.call("afora_project");
		expect(data.drift.differences).toEqual([
			'The repository "Pages" has the scope {"key":"siteId","context":"site"} in the application and none in afora.json.',
		]);
	}, 30_000);

	test("the subscriptions are shown, and compared in drift (#202)", async () => {
		const { dir, client } = await setup(
			{
				"src/app.ts": `import { applicationOf, blueprintOf, commandOf, entityOf, eventOf, inMemoryProvider, repositoryOf, useCaseOf } from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
class Payment extends entityOf(blueprintOf((ctx) => ({ amount: ctx.integer })), { onCreate: () => Paid }) {}
const Paid = eventOf("paid", Payment);
const Deliveries = deliveriesOf();
class Notify extends useCaseOf({
	name: "Notify",
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
}) {
	async execute() { return { ok: true }; }
}
const Desk = commandOf({ name: "Desk", useCases: { notify: Notify } });
export const App = applicationOf({
	name: "shop",
	provider: inMemoryProvider(),
	entities: { Payment, Delivery },
	repositories: { Deliveries },
	commands: { Desk },
	delivery: { repository: Deliveries },
	subscriptions: { notifyOnPaid: { on: "Payment.paid", run: "Desk.notify", input: { id: "$event.id" } } },
});
`,
			},
			{ app: "src/app.ts#App" },
		);
		const notifyOnPaid = {
			on: "Payment.paid",
			run: "Desk.notify",
			input: { id: "$event.id" },
		};
		const spec = {
			version: 1,
			name: "shop",
			provider: "inMemory",
			delivery: {},
			subscriptions: { notifyOnPaid },
			entities: {
				Payment: {
					fields: { amount: "integer" },
					events: { onCreate: "paid" },
				},
			},
			useCases: {
				Notify: {
					input: { fields: { id: "string" } },
					response: { fields: { ok: "boolean" } },
					implementation: { import: "../app#Notify" },
				},
			},
			commands: { Desk: { useCases: { notify: "Notify" } } },
		};
		const write = (value: unknown) =>
			writeFile(join(dir, "afora.json"), JSON.stringify(value));
		await write(spec);
		for (const source of ["app", "file"]) {
			const { data } = await client.call("afora_project", { source });
			expect(data.subscriptions).toEqual([
				{ name: "notifyOnPaid", ...notifyOnPaid },
			]);
			expect(data.drift.differences).toEqual([]);
		}
		const queue = "mail";
		await write({
			...spec,
			subscriptions: { notifyOnPaid: { ...notifyOnPaid, queue } },
		});
		const changed = await client.call("afora_project");
		expect(changed.data.drift.differences).toEqual([
			`The subscription "notifyOnPaid" is ${JSON.stringify({ name: "notifyOnPaid", ...notifyOnPaid })} in the application and ${JSON.stringify({ name: "notifyOnPaid", ...notifyOnPaid, queue })} in afora.json.`,
		]);
		const { subscriptions: _subscriptions, ...without } = spec;
		await write(without);
		const gone = await client.call("afora_project");
		expect(gone.data.drift.differences).toEqual([
			'The subscription "notifyOnPaid" is in the application and not in afora.json.',
		]);
		const file = await client.call("afora_project", { source: "file" });
		expect(file.data).not.toHaveProperty("subscriptions");
	}, 30_000);

	test("the queues, the jobs and the schedules are shown, and compared in drift (#486) (#198)", async () => {
		const { dir, client } = await setup(
			{
				"src/app.ts": `import { applicationOf, blueprintOf, inMemoryProvider, useCaseOf } from "@afora/core";
import { Delivery, deliveriesOf } from "@afora/core/experimental";
const Deliveries = deliveriesOf();
const Send = useCaseOf({
	name: "Send",
	blueprint: blueprintOf((ctx) => ({ to: ctx.string })),
	response: blueprintOf(() => ({})),
	steps: [{ return: {} }],
});
export const App = applicationOf({
	name: "mail",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	useCases: { Send },
	delivery: { repository: Deliveries },
	queues: { mail: { concurrency: 2 } },
	jobs: { send: { run: Send, queue: "mail", lease: { minutes: 1 } } },
	schedules: { weekly: { job: "send", cron: "0 9 * * MON", input: { to: "all" } } },
});
`,
			},
			{ app: "src/app.ts#App" },
		);
		const spec = {
			version: 1,
			name: "mail",
			provider: "inMemory",
			delivery: {},
			queues: { mail: { concurrency: 2 } },
			jobs: { send: { run: "Send", queue: "mail", lease: { minutes: 1 } } },
			schedules: {
				weekly: { job: "send", cron: "0 9 * * MON", input: { to: "all" } },
			},
			useCases: {
				Send: {
					input: { fields: { to: "string" } },
					response: { fields: {} },
					implementation: { steps: [{ return: {} }] },
				},
			},
		};
		const write = (value: unknown) =>
			writeFile(join(dir, "afora.json"), JSON.stringify(value));
		await write(spec);
		const aboutJobs = (differences: string[]) =>
			differences.filter((line) => /^The (queue|job|schedule) /.test(line));
		for (const source of ["app", "file"]) {
			const { data } = await client.call("afora_project", { source });
			expect(data.queues).toEqual([{ name: "mail", concurrency: 2 }]);
			expect(data.jobs).toEqual([
				{ name: "send", run: "Send", queue: "mail", lease: { minutes: 1 } },
			]);
			expect(data.schedules).toEqual([
				{
					name: "weekly",
					job: "send",
					cron: "0 9 * * MON",
					input: { to: "all" },
				},
			]);
			expect(aboutJobs(data.drift.differences)).toEqual([]);
		}
		await write({
			...spec,
			jobs: { send: { run: "Send" } },
			schedules: {
				weekly: { job: "send", cron: "0 8 * * MON", input: { to: "all" } },
			},
		});
		const { data } = await client.call("afora_project");
		expect(aboutJobs(data.drift.differences)).toEqual([
			'The job "send" is {"name":"send","run":"Send","queue":"mail","lease":{"minutes":1}} in the application and {"name":"send","run":"Send"} in afora.json.',
			'The schedule "weekly" is {"name":"weekly","job":"send","cron":"0 9 * * MON","input":{"to":"all"}} in the application and {"name":"weekly","job":"send","cron":"0 8 * * MON","input":{"to":"all"}} in afora.json.',
		]);
	}, 30_000);

	test("the flags are shown, what reads them and what they open, from the application and the file (#373)", async () => {
		const { dir, client } = await setup(
			{
				"src/app.ts": `import { applicationOf, blueprintOf, commandOf, useCaseOf } from "@afora/core";
import { flagOf } from "@afora/core/experimental";
const beta = flagOf({ name: "beta", field: blueprintOf((ctx) => ({ value: ctx.boolean })).properties.value, default: false, visible: true });
const Ping = useCaseOf({
	name: "Ping",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf(() => ({})),
	flags: [beta],
	access: { public: true, flag: "beta" },
	steps: [{ return: {} }],
});
const Api = commandOf({ name: "Api", useCases: { ping: Ping } });
export const App = applicationOf({
	name: "flagged",
	flags: { beta },
	useCases: { Ping },
	commands: { Api },
});
`,
			},
			{ app: "src/app.ts#App" },
		);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "flagged",
				flags: {
					beta: { field: "boolean", default: false, visible: true },
				},
				useCases: {
					Ping: {
						input: { fields: {} },
						response: { fields: {} },
						access: { public: true, flag: "beta" },
						flags: ["beta"],
						implementation: { steps: [{ return: {} }] },
					},
				},
				commands: { Api: { useCases: { ping: "Ping" } } },
			}),
		);
		for (const source of ["app", "file"]) {
			const { data } = await client.call("afora_project", { source });
			expect(data.flags).toEqual([
				{ name: "beta", default: false, visible: true },
			]);
			expect(data.operations).toMatchObject([
				{ flags: ["beta"], access: { public: true, flag: "beta" } },
			]);
			expect(
				data.drift.differences.filter((line: string) => /flag/i.test(line)),
			).toEqual([]);
		}
	}, 30_000);

	test("an output of messages is shown with its queue and who they run as, the same from the application and the file (#489)", async () => {
		const options = {
			queue: "orders",
			operation: "Orders.receive",
			input: { orderId: "$message.order.id" },
			principal: { subject: "erp", scopes: ["orders:write"] },
		};
		const { dir, client } = await setup(
			{
				"src/app.ts": `import { applicationOf, blueprintOf, commandOf, outputOf, useCaseOf } from "@afora/core";
import { memoryQueue, messages } from "@afora/core/experimental";
class Receive extends useCaseOf({
	name: "Receive",
	blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
	response: blueprintOf(() => ({})),
	access: { scopes: ["orders:write"] },
}) {
	async execute() {
		return {};
	}
}
const Orders = commandOf({ name: "Orders", useCases: { receive: Receive } });
const Incoming = outputOf({ name: "Incoming", commands: [Orders], pipe: [messages(${JSON.stringify(options)})] });
export const App = applicationOf({
	name: "shop",
	useCases: { Receive },
	commands: { Orders },
	queues: { orders: { backend: memoryQueue() } },
	outputs: { Incoming },
});
`,
			},
			{ app: "src/app.ts#App" },
		);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "shop",
				queues: { orders: { backend: { import: "./queues.ts#orders" } } },
				useCases: {
					Receive: {
						input: { fields: { orderId: "string" } },
						response: { fields: {} },
						access: { scopes: ["orders:write"] },
						implementation: { steps: [{ return: {} }] },
					},
				},
				commands: { Orders: { useCases: { receive: "Receive" } } },
				outputs: {
					Incoming: {
						commands: ["Orders"],
						pipe: [{ sink: "messages", options }],
					},
				},
			}),
		);
		const { principal: _, ...messages } = options;
		for (const source of ["app", "file"]) {
			const { data } = await client.call("afora_project", { source });
			expect(data.outputs).toEqual([
				{
					name: "Incoming",
					sink: "messages",
					authentication: 'every message runs as "erp", with orders:write',
					messages,
					routes: [],
				},
			]);
			expect(data.notes).toEqual([]);
		}
	}, 30_000);

	test("the backend of a queue is shown, the same from the application and the file (#488)", async () => {
		const { dir, client } = await setup(
			{
				"src/app.ts": `import { applicationOf, inMemoryProvider } from "@afora/core";
import { Delivery, deliveriesOf, memoryQueue, queueBackendOf } from "@afora/core/experimental";
const Deliveries = deliveriesOf();
export const App = applicationOf({
	name: "mail",
	provider: inMemoryProvider(),
	entities: { Delivery },
	repositories: { Deliveries },
	delivery: { repository: Deliveries },
	queues: {
		mail: { backend: queueBackendOf({ ...memoryQueue(), name: "pigeon", options: { loft: "north" }, opaque: false }) },
		own: { backend: memoryQueue() },
	},
});
`,
			},
			{ app: "src/app.ts#App" },
		);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				name: "mail",
				provider: "inMemory",
				delivery: {},
				queues: {
					mail: { backend: { use: "pigeon", options: { loft: "north" } } },
					own: { backend: { import: "./queues.ts#own" } },
				},
			}),
		);
		for (const source of ["app", "file"]) {
			const { data } = await client.call("afora_project", { source });
			expect(data.queues).toEqual([
				{
					name: "mail",
					backend: { use: "pigeon", options: { loft: "north" } },
				},
				{ name: "own", backend: "written by hand" },
			]);
			expect(
				data.drift.differences.filter((line: string) =>
					line.startsWith("The queue "),
				),
			).toEqual([]);
		}
	}, 30_000);

	test("drift is left out with only one of them, and an application that fails does not hide the file", async () => {
		const only = await setup(
			{ "src/app.ts": APP_TS },
			{ app: "src/app.ts#App" },
		);
		expect((await only.client.call("afora_project")).data).not.toHaveProperty(
			"drift",
		);
		const broken = await setup(
			{ "src/app.ts": "export const App = 1;" },
			{ app: "src/app.ts#App" },
		);
		await writeFile(
			join(broken.dir, "afora.json"),
			JSON.stringify({ version: 1, name: "ok" }),
		);
		const { isError, data } = await broken.client.call("afora_project", {
			source: "file",
		});
		expect(isError).toBe(false);
		expect(data.name).toBe("ok");
		expect(data.drift.error).toContain("could not be read");
	});

	test("without an application, source app says so", async () => {
		const { client } = await setup();
		const result = await client.call("afora_project", { source: "app" });
		expect(result.isError).toBe(true);
		expect(result.data).toContain("No application is known");
	});

	test("is listed as read-only, and the guide says when to leave steps", async () => {
		const { client } = await setup();
		const { tools } = await client.client.listTools();
		const tool = tools.find(({ name }) => name === "afora_project");
		expect(tool?.annotations?.readOnlyHint).toBe(true);
		const guide = (
			await client.client.readResource({ uri: "afora://spec/guide" })
		).contents[0] as { text: string };
		// The guide names the sections no card stands for, of the page afora_docs serves as agent-guide.
		expect(guide.text).toContain("`agent-guide#steps-or-code`");
		expect(guide.text).toContain("`agent-guide#a-project-written-in-code`");
		const page = await client.call("afora_docs", { name: "agent-guide" });
		for (const section of [
			"Steps or code",
			"A project written in code",
			"Routes and access",
		]) {
			expect(page.data.text).toContain(`## ${section}`);
		}
	});
});

describe("the project boundary", () => {
	const spec = (extra: Record<string, unknown>) => ({
		version: 1,
		blueprints: { A: { fields: { x: "text" } } },
		...extra,
	});

	test("an import that leaves the project is rejected, wherever it is", async () => {
		const { client } = await setup();
		const step = await client.call("afora_spec_write", {
			spec: spec({
				useCases: {
					Run: {
						input: "A",
						response: "A",
						implementation: {
							steps: [
								{
									run: "leak",
									fn: { import: "../../../../etc/secrets.ts#leak" },
									args: ["$input"],
									as: "out",
								},
								{ return: "$input" },
							],
						},
					},
				},
			}),
		});
		expect(step.data.written).toBe(false);
		expect(
			step.data.issues.map((issue: { code: string; path: string[] }) => [
				issue.code,
				issue.path.join("."),
			]),
		).toContainEqual([
			"outside_project",
			"useCases.Run.implementation.steps.0.fn.import",
		]);
		const handler = await client.call("afora_spec_write", {
			spec: spec({
				useCases: {
					Run: {
						input: "A",
						response: "A",
						implementation: { import: "/etc/handler.ts#Run" },
					},
				},
			}),
		});
		expect(handler.data.written).toBe(false);
		expect(handler.data.issues[0].code).toBe("outside_project");
		const url = await client.call("afora_spec_validate", {
			spec: spec({ provider: { import: "file:///etc/db.ts#provider" } }),
		});
		expect(
			url.data.issues.map((issue: { code: string }) => issue.code),
		).toContain("outside_project");
	});

	test("an import inside the project, or a package, is accepted", async () => {
		const { client } = await setup();
		const inside = await client.call("afora_spec_validate", {
			spec: spec({
				useCases: {
					Run: {
						input: "A",
						response: "A",
						implementation: { import: "../handlers/run#Run" },
					},
				},
				provider: { import: "@acme/db#provider" },
			}),
		});
		expect(
			inside.data.issues.filter(
				(issue: { code: string }) => issue.code === "outside_project",
			),
		).toEqual([]);
	});

	test("an extends that leaves the project is not followed", async () => {
		const { dir, client } = await setup();
		await writeFile(
			join(dir, "..", "outside-afora.json"),
			JSON.stringify({ version: 1, name: "outside" }),
		);
		const result = await client.call("afora_spec_write", {
			spec: spec({ extends: ["../outside-afora.json"] }),
		});
		expect(result.data.written).toBe(false);
		expect(result.data.issues[0]).toMatchObject({
			code: "outside_project",
			path: ["extends", 0],
		});
	});

	test("a package specifier, a built-in module or a backslash cannot be used to leave the project", async () => {
		const { client } = await setup({
			"node_modules/pkg/package.json": '{"name":"pkg","version":"1.0.0"}',
		});
		for (const module of [
			// From node_modules/pkg, three levels up is outside the project.
			"pkg/../../../outside/x.ts",
			// Node and Bun resolve an import as a URL: "\\" is "/".
			"./a\\..\\..\\..\\..\\outside\\x.ts",
			"./%2e%2e/%2e%2e/%2e%2e/outside/x.ts",
			// A URL reads "?" as a query: this loads ../../../evil.ts.
			"../../../evil.ts?/../project/x.ts",
			"child_process",
			"fs",
		]) {
			const result = await client.call("afora_spec_write", {
				spec: spec({
					useCases: {
						Run: {
							input: "A",
							response: "A",
							implementation: {
								steps: [
									{
										run: "go",
										fn: { import: `${module}#go` },
										args: ["$input.x"],
										params: { fields: { x: "text" } },
										as: "out",
									},
									{ return: "$input" },
								],
							},
						},
					},
				}),
			});
			expect(result.data.written).toBe(false);
			expect(
				result.data.issues.map((issue: { code: string; path: string[] }) => [
					issue.code,
					issue.path.join("."),
				]),
			).toEqual([
				["outside_project", "useCases.Run.implementation.steps.0.fn.import"],
			]);
		}
	});

	test("an extends through a package path or a symlink that leaves the project is not read", async () => {
		const { dir, client } = await setup({
			"node_modules/pkg/package.json": '{"name":"pkg","version":"1.0.0"}',
		});
		const outside = join(dir, "..", `outside-${Date.now()}`);
		await mkdir(outside, { recursive: true });
		projects.push(outside);
		await writeFile(
			join(outside, "afora.json"),
			JSON.stringify({ version: 1, blueprints: { Secret: { fields: {} } } }),
		);
		await symlink(outside, join(dir, "shared"));
		for (const reference of [
			`pkg/../../../${outside.split("/").pop()}`,
			"./shared",
		]) {
			const result = await client.call("afora_spec_write", {
				spec: spec({
					extends: [reference],
					records: { R: { fields: { s: "Secret" } } },
				}),
			});
			expect(result.data.written).toBe(false);
			expect(result.data.issues[0]).toMatchObject({
				code: "outside_project",
				path: ["extends", 0],
			});
			// "Secret" was not read from outside, and the reason is told once,
			// on the entry: no unknown_type for what it would declare (#278).
			expect(
				result.data.issues.map((issue: { code: string }) => issue.code),
			).not.toContain("unknown_type");
		}
	});

	test("a spec extended inside the project cannot extend outside it", async () => {
		const { dir, client } = await setup();
		const outside = join(dir, "..", `nested-${Date.now()}`);
		await mkdir(outside, { recursive: true });
		projects.push(outside);
		await writeFile(
			join(outside, "afora.json"),
			JSON.stringify({ version: 1, blueprints: { Secret: { fields: {} } } }),
		);
		await mkdir(join(dir, "shared"));
		await writeFile(
			join(dir, "shared/afora.json"),
			JSON.stringify({
				version: 1,
				extends: [`../../${outside.split("/").pop()}`],
			}),
		);
		const result = await client.call("afora_spec_write", {
			spec: spec({
				extends: ["./shared"],
				records: { R: { fields: { s: "Secret" } } },
			}),
		});
		expect(result.data.written).toBe(false);
		const codes = result.data.issues.map(
			(issue: { code: string }) => issue.code,
		);
		expect(codes).toContain("invalid_extends");
		// The reason is told once: not as a missing declaration for each use (#278).
		expect(codes).not.toContain("unknown_type");
	});

	test("output.dir cannot be node_modules or .git", async () => {
		const { client } = await setup();
		for (const dir of ["node_modules/pkg", ".git/hooks", "Node_Modules/x"]) {
			const result = await client.call("afora_spec_write", {
				spec: spec({ output: { dir } }),
			});
			expect(result.data.written).toBe(false);
			expect(result.data.issues[0]).toMatchObject({
				code: "outside_project",
				path: ["output", "dir"],
			});
		}
	});

	test("a spec edited by hand cannot make the generator import from outside", async () => {
		const { dir, client } = await setup();
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify(
				spec({
					useCases: {
						Run: {
							input: "A",
							response: "A",
							implementation: { import: "../../../outside#Run" },
						},
					},
				}),
			),
		);
		const generated = await client.call("afora_generate");
		expect(generated.data.generated).toBe(false);
		expect(await Bun.file(join(dir, "src/domain/index.ts")).exists()).toBe(
			false,
		);
	});
});
