import { describe, expect, test } from "bun:test";
import {
	compileRoutes,
	type HttpRequest,
	httpOptionsIssue,
	type RouteTable,
	sinkOf,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "../../index";

// #193/#215: `auth.check` on the HTTP sinks, a per-request check of the version
// the access token carries against the entity: `auth: { jwt, check: {
// repository: "Members", versionFrom } }` (JSON, so the repository is named
// and handed over as `settings.repositories`). Written before the implementation.

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_AUTH_CHECK_TEST_SECRET" } as const;
process.env[named.env] = secret;

class Member extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string, sessionVersion: ctx.integer })),
	{
		change: ["sessionVersion"],
		sensitive: ["sessionVersion"],
		plugins: (ctx) => [ctx.authenticatable],
	},
) {}

const ana = { name: "Ana", email: "ana@x.dev", password: "S3nha!forte" };
const token = {
	secret: named,
	issuer: "blog",
	expiresIn: 60,
	refresh: { expiresIn: 3600 },
	scopes: ["self"],
	versionFrom: "sessionVersion",
} as const;

function build(
	check: "off" | "on" = "on",
	repository?: unknown,
	provider = inMemoryProvider(),
) {
	const Members = repositoryOf({
		entity: Member,
		provider,
		actions: ["findById", "findByEmail", "create", "increment", "delete"],
	});
	class Me extends useCaseOf({
		name: "Me",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ id: ctx.string })),
		context: blueprintOf((ctx) => ({ id: ctx.string })),
		route: { method: "get", path: "/me" },
		access: { scopes: ["self"], context: { id: "subject" } },
	}) {
		override async execute() {
			return { ...this.context };
		}
	}
	const Auth = commandOf({
		name: "Auth",
		useCases: (ctx) => ({
			register: ctx.register(Members, {
				as: "member",
				values: { sessionVersion: 0 },
				route: { method: "post", path: "/users", status: 201 },
			}),
			login: ctx.login(Members, {
				as: "member",
				token,
				route: { method: "post", path: "/login" },
			}),
			me: Me,
		}),
	});
	const Api = outputOf({ name: "Api", commands: [Auth] });
	const options = {
		auth: {
			jwt: { secret: named, issuer: "blog" },
			...(check === "on"
				? {
						check: {
							repository: "Members",
							versionFrom: "sessionVersion",
						},
					}
				: {}),
		},
	};
	const table = compileRoutes(
		Api.operations,
		options as never,
		{ output: { name: "Api", statuses: Api.statuses } },
		// Sink options are JSON: `check.repository` is a name, and the repository
		// it names is given next to the options, as `settings.repositories`
		// (a name picked by these tests).
		{
			source: "test",
			repositories: { Members: repository ?? Members },
		} as never,
	);
	const call = async (
		path: string,
		given: { body?: unknown; headers?: Record<string, string> } = {},
	) => {
		const route = table.routes.find((entry) => entry.path === path);
		if (!route) throw new Error(path);
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				given.headers?.[name] ??
				(name === "content-type" ? "application/json" : undefined),
			text: () => JSON.stringify(given.body ?? {}),
		};
		const result = await route.handle(request);
		return {
			...result,
			json: result.body ? JSON.parse(result.body) : undefined,
		};
	};
	return { Members, call };
}

async function signedIn(
	check: "off" | "on" = "on",
	repository?: unknown,
	provider?: ReturnType<typeof inMemoryProvider>,
) {
	const built = build(check, repository, provider);
	await built.call("/users", { body: ana });
	const login = await built.call("/login", {
		body: { email: ana.email, password: ana.password },
	});
	const bearer = { authorization: `Bearer ${login.json.token}` };
	return { ...built, bearer, id: login.json.member.id as string };
}

describe("auth.check: the access token against the entity, on each request", () => {
	test("a token whose version changed after issue is refused with 401 on the next request (#193)", async () => {
		const { call, bearer, Members, id } = await signedIn();
		expect((await call("/me", { headers: bearer })).status).toBe(200);
		await Members.increment(id, { sessionVersion: 1 });
		const refused = await call("/me", { headers: bearer });
		expect(refused.status).toBe(401);
		expect(refused.json.title).toBe("Unauthenticated");
	});

	test("a token issued after the change is accepted (#193)", async () => {
		const { call, Members, id } = await signedIn();
		await Members.increment(id, { sessionVersion: 1 });
		const again = await call("/login", {
			body: { email: ana.email, password: ana.password },
		});
		expect(
			(
				await call("/me", {
					headers: { authorization: `Bearer ${again.json.token}` },
				})
			).status,
		).toBe(200);
	});

	test("a token whose entity no longer exists is refused with 401 (#193)", async () => {
		const { call, bearer, Members, id } = await signedIn();
		await Members.delete(id);
		expect((await call("/me", { headers: bearer })).status).toBe(401);
	});

	test("SEC-89: a token whose entity was deleted softly is refused, whichever repository reads it", async () => {
		const provider = inMemoryProvider();
		const { call, bearer, id } = await signedIn("on", undefined, provider);
		expect((await call("/me", { headers: bearer })).status).toBe(200);
		// The repository of the check does not say its entities are deleted softly.
		const Removing = repositoryOf({
			entity: Member,
			provider,
			actions: ["delete"],
			deletion: "soft",
		});
		await Removing.delete(id);
		expect((await call("/me", { headers: bearer })).status).toBe(401);
	});

	test("an error of the check answers 401, not 500, and says nothing of the cause (#193)", async () => {
		const failing = {
			findById: async () => {
				throw new Error("connection to db-7.internal refused");
			},
		};
		const { call, bearer } = await signedIn("on", failing);
		const refused = await call("/me", { headers: bearer });
		expect(refused.status).toBe(401);
		expect(refused.body).not.toContain("db-7.internal");
	});

	test("without auth.check a token whose version changed is still accepted (guard) (#193)", async () => {
		const { call, bearer, Members, id } = await signedIn("off");
		await Members.increment(id, { sessionVersion: 1 });
		expect((await call("/me", { headers: bearer })).status).toBe(200);
	});

	test("the check runs on each request, not once per token (#193)", async () => {
		const { call, bearer, Members, id } = await signedIn();
		for (let i = 0; i < 3; i++) {
			expect((await call("/me", { headers: bearer })).status).toBe(200);
		}
		await Members.increment(id, { sessionVersion: 1 });
		for (let i = 0; i < 2; i++) {
			expect((await call("/me", { headers: bearer })).status).toBe(401);
		}
	});

	test("a request with no token never reaches the repository (#193)", async () => {
		let reads = 0;
		const counting = {
			findById: async () => {
				reads += 1;
				return undefined;
			},
		};
		const { call } = await signedIn("on", counting);
		reads = 0;
		expect((await call("/me")).status).toBe(401);
		expect(reads).toBe(0);
	});
});

// A sink that only compiles the routes, as the HTTP sinks do, with no hooks:
// `auth.check` then reads the repository the application registers.
const routesSink = sinkOf<RouteTable, Record<string, unknown>>({
	name: "routes",
	build: (operations, options, context) =>
		compileRoutes(operations, options as never, context, { source: "routes" }),
});

const requestOf = (
	given: { body?: unknown; headers?: Record<string, string> } = {},
): HttpRequest => ({
	param: () => undefined,
	query: () => ({}),
	header: (name) =>
		given.headers?.[name] ??
		(name === "content-type" ? "application/json" : undefined),
	text: () => JSON.stringify(given.body ?? {}),
});

describe("auth.check: the repository the application registers", () => {
	function served() {
		const Members = repositoryOf({
			entity: Member,
			provider: inMemoryProvider(),
			actions: ["findById", "findByEmail", "create", "increment"],
		});
		class Me extends useCaseOf({
			name: "Me",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ id: ctx.string })),
			context: blueprintOf((ctx) => ({ id: ctx.string })),
			route: { method: "get", path: "/me" },
			access: { scopes: ["self"], context: { id: "subject" } },
		}) {
			override async execute() {
				return { ...this.context };
			}
		}
		const Auth = commandOf({
			name: "Auth",
			useCases: (ctx) => ({
				register: ctx.register(Members, {
					as: "member",
					values: { sessionVersion: 0 },
					route: { method: "post", path: "/users", status: 201 },
				}),
				login: ctx.login(Members, {
					as: "member",
					token,
					route: { method: "post", path: "/login" },
				}),
				me: Me,
			}),
		});
		const Api = outputOf({
			name: "Api",
			commands: [Auth],
			pipe: [
				routesSink({
					auth: {
						jwt: { secret: named, issuer: "blog" },
						check: { repository: "Members", versionFrom: "sessionVersion" },
					},
				}),
			],
		});
		return { Members, Auth, Api };
	}

	test("an output served by an application reads the repository registered under the name (#193)", async () => {
		const { Members, Auth, Api } = served();
		const app = applicationOf({
			name: "blog",
			entities: { Member },
			repositories: { Members },
			commands: { Auth },
			outputs: { Api },
		});
		const table = app.outputs.Api.build() as RouteTable;
		const call = async (
			path: string,
			given: { body?: unknown; headers?: Record<string, string> } = {},
		) => {
			const route = table.routes.find((entry) => entry.path === path);
			if (!route) throw new Error(path);
			const result = await route.handle(requestOf(given));
			return {
				status: result.status,
				json: result.body ? JSON.parse(result.body) : undefined,
			};
		};
		await call("/users", { body: ana });
		const login = await call("/login", {
			body: { email: ana.email, password: ana.password },
		});
		const headers = { authorization: `Bearer ${login.json.token}` };
		expect((await call("/me", { headers })).status).toBe(200);
		await Members.increment(login.json.member.id, { sessionVersion: 1 });
		expect((await call("/me", { headers })).status).toBe(401);
	});

	test("an output built outside an application, with no repositories given, is refused when built (#193)", () => {
		const { Api } = served();
		expect(() => Api.build()).toThrow(/auth\.check\.repository "Members"/);
	});

	test("auth.check takes only a repository and a versionFrom, both names (#193)", () => {
		const jwt = { secret: named };
		for (const check of [
			{},
			{ repository: "Members" },
			{ repository: "", versionFrom: "v" },
			{ repository: "Members", versionFrom: "v", cache: true },
			"Members",
		]) {
			expect(
				httpOptionsIssue({ auth: { jwt, check } } as never, "http"),
			).toContain("http.auth.check");
		}
		expect(
			httpOptionsIssue(
				{
					auth: { jwt, check: { repository: "Members", versionFrom: "v" } },
				} as never,
				"http",
			),
		).toBeUndefined();
	});
});
