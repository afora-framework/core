import { describe, expect, test } from "bun:test";
import {
	compileRoutes,
	type HttpOptions,
	type HttpRequest,
	httpOptionsIssue,
	jwtOf,
	sinkOf,
} from "../../adapters";
import { apiKeysOf, teamOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	StdUseCases,
	useCaseOf,
} from "../../index";

// #643: what a caller may do in a tenant is read from the members of its team
// on each request (`auth.team`), and a key ends with who made it (`keys`).

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_TEAM_AUTH_TEST_SECRET" } as const;
process.env[named.env] = secret;
const ctx = StdUseCases.context;

type Served = Parameters<typeof compileRoutes>;
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});

const scoped = { key: "workspaceId", context: "workspaceId" } as const;
const ROLES = {
	boss: ["entries:read", "entries:write", "keys:manage", "crew:manage"],
	writer: ["entries:read", "entries:write", "keys:manage"],
	reader: ["entries:read"],
} as const;

/** The declarations, of entities of their own: each entity of members has one team. */
function declare({ keys = true }: { readonly keys?: boolean } = {}) {
	class Workspace extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ name: "Workspace" },
	) {}
	class Person extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.email })),
		{
			name: "Person",
			unique: ["email"],
			plugins: (ctx) => [ctx.verifiable],
		},
	) {}
	class Member extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
	) {}
	class Key extends entityOf(
		blueprintOf((ctx) => ({
			workspaceId: ctx.string,
			label: ctx.optional.text,
		})),
		{ name: "Key", versioned: true, plugins: (ctx) => [ctx.apiKey] },
	) {}
	const Workspaces = repositoryOf({
		entity: Workspace,
		actions: ["findById", "create", "delete"],
	});
	const People = repositoryOf({
		entity: Person,
		actions: ["findById", "create"],
	});
	const Members = repositoryOf({
		entity: Member,
		actions: ["findMany", "count", "create", "update", "delete"],
	});
	const ScopedMembers = repositoryOf({
		entity: Member,
		actions: ["findMany"],
		scope: { key: "teamId", context: "workspaceId" },
	});
	const Keys = repositoryOf({
		entity: Key,
		actions: ["findById", "findMany", "create", "update"],
		scope: scoped,
	});
	const AllKeys = repositoryOf({
		entity: Key,
		actions: ["findById", "create"],
	});
	const settings = {
		name: "Crew",
		teams: Workspaces,
		members: Members,
		accounts: People,
		context: "workspaceId",
		roles: ROLES,
		owner: "boss",
		manage: "crew:manage",
	} as const;
	const team = () => teamOf({ ...settings, ...(keys ? { keys: Keys } : {}) });
	return {
		Workspace,
		Person,
		Member,
		Key,
		Workspaces,
		People,
		Members,
		ScopedMembers,
		Keys,
		AllKeys,
		settings,
		team,
	};
}

const caller = { userId: "subject" } as const;
const AUTH = {
	jwt: { secret: named },
	apiKey: { repository: "AllKeys", tenant: "workspaceId" },
	team: { repository: "Members" },
} as const;

function build(
	auth: HttpOptions["auth"] = AUTH,
	inner: ReturnType<typeof inMemoryProvider> = inMemoryProvider(),
) {
	const made = declare();
	const Crew = made.team();
	const { Workspaces, Keys } = made;
	const reads: unknown[] = [];
	const provider = new Proxy(inner, {
		get(target, key) {
			const value = Reflect.get(target, key, target);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				const { name } = args[0] as { name?: string };
				if (String(key).startsWith("find") && name === "MemberRepository") {
					reads.push(args[1]);
				}
				return value.apply(target, args);
			};
		},
	});
	const access = <const Scope extends string>(scope: Scope) =>
		({
			scopes: [scope],
			tenant: { context: "workspaceId" },
			context: caller,
		}) as const;
	class Read extends useCaseOf({
		name: "Read",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ workspaceId: ctx.string })),
		context: blueprintOf((ctx) => ({
			workspaceId: ctx.string,
			userId: ctx.string,
		})),
		route: { method: "get", path: "/read" },
		access: access("entries:read"),
	}) {
		override async execute() {
			return { workspaceId: this.context.workspaceId };
		}
	}
	class Home extends useCaseOf({
		name: "Home",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		route: { method: "get", path: "/home" },
		access: {},
	}) {
		override async execute() {
			return { ok: true };
		}
	}
	const Crews = commandOf({
		name: "Crews",
		transaction: true,
		useCases: (ctx) => ({
			create: ctx.teamCreate(Workspaces, {
				team: Crew,
				access: { context: caller },
			}),
			role: ctx.teamRole(Workspaces, {
				team: Crew,
				access: access("crew:manage"),
				route: { method: "post", path: "/role" },
			}),
			remove: ctx.teamRemove(Workspaces, {
				team: Crew,
				access: { context: caller },
				route: { method: "post", path: "/remove" },
			}),
			key: ctx.apiKeyCreate(Keys, {
				team: Crew,
				access: access("keys:manage"),
				scopes: ["entries:read", "entries:write", "crew:manage"],
				route: { method: "post", path: "/keys" },
			}),
		}),
	});
	const Reading = commandOf({
		name: "Reading",
		useCases: { read: Read, home: Home },
	});
	const { Workspace, Person, Member, Key } = made;
	const App = applicationOf({
		name: "crews",
		provider,
		entities: { Workspace, Person, Member, Key },
		repositories: {
			Workspaces,
			People: made.People,
			Members: made.Members,
			ScopedMembers: made.ScopedMembers,
			Keys,
			AllKeys: made.AllKeys,
		},
		commands: { Crews, Reading },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Crews, Reading],
				pipe: [capture({ auth })],
			}),
		},
	});
	const served = App.outputs.Api.build();
	const compile = (options: HttpOptions["auth"], settings: object = {}) =>
		compileRoutes(
			served.operations,
			{ auth: options, context: { headers: { workspaceId: "x-workspace" } } },
			served.context,
			{ source: "test", ...settings },
		);
	const callOf =
		(table: ReturnType<typeof compile>) =>
		async (path: string, token: string, workspace?: string, body = {}) => {
			const route = table.routes.find((entry) => entry.path === path);
			const headers: Record<string, string | undefined> = {
				authorization: `Bearer ${token}`,
				"x-workspace": workspace,
				"content-type": "application/json",
			};
			const request: HttpRequest = {
				param: () => undefined,
				query: () => ({}),
				header: (name) => headers[name],
				text: () => JSON.stringify(body),
			};
			const result = await route?.handle(request);
			return {
				status: result?.status,
				json: JSON.parse(result?.body ?? "null"),
			};
		};
	return { App, reads, compile, callOf, call: callOf(compile(auth)) };
}

const tokenOf = (subject: string) =>
	jwtOf({ secret }).sign({ subject, scopes: [] }, { expiresIn: 3600 });

/** A workspace with an owner, a writer and a reader, each with a token. */
async function crowd(
	auth?: HttpOptions["auth"],
	inner?: ReturnType<typeof inMemoryProvider>,
) {
	const app = build(auth, inner);
	const { People, Members } = app.App.repositories;
	const person = async (name: string) =>
		(await People.create({ email: `${name}@example.com` })).id;
	const ids = {
		boss: await person("boss"),
		writer: await person("writer"),
		reader: await person("reader"),
		stranger: await person("stranger"),
	};
	const open = async (userId: string) =>
		(
			await app.App.commands.Crews.run(
				"create",
				{ title: "One" },
				{ context: { userId } },
			)
		).item.id;
	const workspaceId = await open(ids.boss);
	const other = await open(ids.stranger);
	for (const role of ["writer", "reader"] as const) {
		await Members.create({ teamId: workspaceId, memberId: ids[role], role });
	}
	const tokens = {
		boss: await tokenOf(ids.boss),
		writer: await tokenOf(ids.writer),
		reader: await tokenOf(ids.reader),
		stranger: await tokenOf(ids.stranger),
	};
	app.reads.length = 0;
	const key = async (
		who: keyof typeof ids,
		scopes: string[],
		at = workspaceId,
	) => app.call("/keys", tokens[who], at, { scopes });
	return { ...app, ids, workspaceId, other, tokens, key };
}

const why = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		const { details } = error as { details?: { reason?: string } };
		return details?.reason ?? String(error);
	}
	return "nothing thrown";
};

describe("auth.team (#643)", () => {
	test("a member holds the scopes of their role, in the tenant of the call only (#643)", async () => {
		const { call, tokens, workspaceId, other } = await crowd();
		for (const who of ["boss", "writer", "reader"] as const) {
			expect((await call("/read", tokens[who], workspaceId)).status).toBe(200);
			expect((await call("/read", tokens[who], other)).status).toBe(403);
		}
		expect((await call("/read", tokens.stranger, workspaceId)).status).toBe(
			403,
		);
		expect((await call("/read", tokens.boss)).status).toBe(403);
		expect((await call("/read", tokens.boss, "nowhere")).status).toBe(403);
	});

	test("it needs no other option that names a repository (#643)", async () => {
		const { call, tokens, workspaceId } = await crowd({
			jwt: AUTH.jwt,
			team: AUTH.team,
		});
		expect((await call("/read", tokens.reader, workspaceId)).status).toBe(200);
		expect((await call("/read", tokens.stranger, workspaceId)).status).toBe(
			403,
		);
	});

	test("a team that was deleted gives nobody a scope (#643)", async () => {
		const { App, call, tokens, workspaceId } = await crowd();
		expect((await call("/read", tokens.boss, workspaceId)).status).toBe(200);
		await App.repositories.Workspaces.delete(workspaceId);
		expect(await App.repositories.Members.count({})).toBeGreaterThan(0);
		expect((await call("/read", tokens.boss, workspaceId)).status).toBe(403);
	});

	test("each option of auth finds the repository it names, with no other beside (#643)", () => {
		type Auth = NonNullable<HttpOptions["auth"]>;
		// An option added to `auth` has to say here which repository it names.
		const alone: Required<Omit<Auth, "jwt">> = {
			check: { repository: "People", versionFrom: "version" },
			apiKey: AUTH.apiKey,
			team: AUTH.team,
			verified: { repository: "People" },
		};
		for (const [option, value] of Object.entries(alone)) {
			const { App } = build({ jwt: AUTH.jwt, [option]: value });
			const { repositories } = App.outputs.Api.build().context;
			expect(Object.keys(repositories ?? {})).toContain(value.repository);
		}
	});

	test("a role taken away stops at the next request, with the same token (#643)", async () => {
		const { call, tokens, ids, workspaceId } = await crowd();
		const role = { memberId: ids.writer, role: "boss" };
		const give = (who: "boss" | "writer", body: object) =>
			call("/role", tokens[who], workspaceId, body);
		expect((await give("writer", role)).status).toBe(403);
		expect((await give("boss", role)).status).toBe(200);
		expect(
			(await give("writer", { memberId: ids.reader, role: "writer" })).status,
		).toBe(200);
		const gone = { memberId: ids.reader };
		expect((await call("/remove", tokens.boss, workspaceId, gone)).status).toBe(
			200,
		);
		expect((await call("/read", tokens.reader, workspaceId)).status).toBe(403);
	});

	test("it reads one row, and none where there is no tenant (#643)", async () => {
		const { call, tokens, reads, workspaceId } = await crowd();
		await call("/read", tokens.reader, workspaceId);
		expect(reads).toHaveLength(1);
		expect(reads[0]).toMatchObject({ limit: 1 });
		await call("/home", tokens.reader, workspaceId);
		await call("/read", tokens.reader);
		expect(reads).toHaveLength(1);
	});

	test("what a token says of its tenants is not read (#643)", async () => {
		const { compile, callOf, tokens, ids, workspaceId } = await crowd();
		const auth = { team: { repository: "Members" } };
		const call = callOf(
			compile(auth, {
				authenticator: () => ({
					subject: ids.stranger,
					scopes: [],
					tenants: { [workspaceId]: ["entries:read"] },
				}),
			}),
		);
		expect((await call("/read", tokens.stranger, workspaceId)).status).toBe(
			403,
		);
	});

	test("a wrapper that loses the reader leaves no scope in any tenant (#643)", async () => {
		const { App, ids, workspaceId } = await crowd();
		const { operations, context } = App.outputs.Api.build();
		const wrapped = operations.map((operation) => ({
			...operation,
			invoke: (input: unknown, options?: object) => {
				const { context, principal } = options as Record<string, unknown>;
				return operation.invoke(input, { context, principal } as never);
			},
		}));
		const table = compileRoutes(
			wrapped,
			{
				auth: { team: { repository: "Members" } },
				context: { headers: { workspaceId: "x-workspace" } },
			},
			context,
			{
				source: "test",
				authenticator: () => ({
					subject: ids.boss,
					scopes: [],
					tenants: { [workspaceId]: ["entries:read"] },
				}),
			},
		);
		const route = table.routes.find(({ path }) => path === "/read");
		const result = await route?.handle({
			param: () => undefined,
			query: () => ({}),
			header: (name) => (name === "x-workspace" ? workspaceId : undefined),
			text: () => "",
		});
		expect(result?.status).toBe(403);
	});

	test("a key keeps its own scopes, and is no member (#643)", async () => {
		const { call, key, reads, workspaceId, other, ids } = await crowd();
		const made = await key("writer", ["entries:read", "entries:write"]);
		expect(made.status).toBe(200);
		reads.length = 0;
		expect((await call("/read", made.json.key, workspaceId)).status).toBe(200);
		expect(reads).toHaveLength(0);
		expect((await call("/read", made.json.key, other)).status).toBe(403);
		const gone = { memberId: ids.reader };
		expect(
			(await call("/remove", made.json.key, workspaceId, gone)).status,
		).toBe(403);
	});

	test("options that contradict it are refused (#643)", async () => {
		const { compile } = await crowd();
		const jwt = AUTH.jwt;
		const issue = (auth: object) =>
			httpOptionsIssue({ auth } as HttpOptions, "x") ?? "none";
		expect(
			issue({ jwt: { ...jwt, tenants: "teams" }, team: AUTH.team }),
		).toContain("give one of them");
		for (const team of [
			{},
			{ repository: "" },
			{ repository: "A", x: 1 },
			null,
		]) {
			expect(issue({ jwt, team })).toContain("auth.team to be");
		}
		const team = (repository: string) => ({ jwt, team: { repository } });
		expect(why(() => compile({ team: AUTH.team }))).toContain("who calls");
		expect(why(() => compile(team("Nothing")))).toContain(
			"names no repository",
		);
		expect(why(() => compile(team("People")))).toContain("of no team");
		expect(why(() => compile(team("ScopedMembers")))).toContain("no scope");
	});

	test("an operation of another tenant is refused when it is served (#643)", async () => {
		const { compile, App } = await crowd();
		const { operations, context } = App.outputs.Api.build();
		expect(why(() => compile(AUTH))).toBe("nothing thrown");
		const elsewhere = operations.map((operation) =>
			operation.name === "read"
				? {
						...operation,
						access: {
							scopes: ["entries:read"],
							tenant: { context: "regionId" },
						},
					}
				: operation,
		);
		expect(
			why(() =>
				compileRoutes(elsewhere, { auth: AUTH }, context, { source: "test" }),
			),
		).toContain('in "regionId"');
	});
});

describe("the keys of a team (#643)", () => {
	test("a key gets scopes of the role its maker has now (#643)", async () => {
		const { key, App, ids, workspaceId, other } = await crowd();
		expect((await key("writer", ["crew:manage"])).status).toBe(403);
		expect((await key("reader", ["entries:read"])).status).toBe(403);
		expect((await key("writer", ["entries:read"], other)).status).toBe(403);
		const made = await key("writer", ["entries:read"]);
		expect(made.json.item).toMatchObject({
			createdBy: ids.writer,
			workspaceId,
		});
		expect(App.describe().teams?.Crew?.keys).toBe("Keys");
	});

	test("who is removed loses the keys they made there, and nobody else does (#643)", async () => {
		const { call, key, tokens, ids, workspaceId } = await crowd();
		const theirs = [];
		for (let made = 0; made < 3; made++) {
			theirs.push((await key("writer", ["entries:read"])).json.key);
		}
		const mine = (await key("boss", ["entries:read"])).json.key;
		const gone = { memberId: ids.writer };
		expect((await call("/remove", tokens.boss, workspaceId, gone)).status).toBe(
			200,
		);
		for (const lost of theirs) {
			expect((await call("/read", lost, workspaceId)).status).toBe(401);
		}
		expect((await call("/read", mine, workspaceId)).status).toBe(200);
	});

	test("a lower role ends the keys it could not make (#643)", async () => {
		const { call, key, tokens, ids, workspaceId } = await crowd();
		const reads = (await key("writer", ["entries:read"])).json.key;
		const writes = (await key("writer", ["entries:read", "entries:write"])).json
			.key;
		const lower = { memberId: ids.writer, role: "reader" };
		expect((await call("/role", tokens.boss, workspaceId, lower)).status).toBe(
			200,
		);
		expect((await call("/read", reads, workspaceId)).status).toBe(200);
		expect((await call("/read", writes, workspaceId)).status).toBe(401);
	});

	test("a key made while its maker is removed does not stay (#643)", async () => {
		const { call, key, tokens, ids, workspaceId, App } = await crowd();
		const gone = { memberId: ids.writer };
		const [removed, ...made] = await Promise.all([
			call("/remove", tokens.boss, workspaceId, gone),
			key("writer", ["entries:read"]),
			key("writer", ["entries:read"]),
		]);
		expect(removed.status).toBe(200);
		for (const { status, json } of made) {
			if (status === 200) {
				expect((await call("/read", json.key, workspaceId)).status).toBe(401);
			} else expect(status).toBe(403);
		}
		expect(await App.repositories.Members.count()).toBe(3);
	});

	test("a key that is being written when its maker is removed ends too (#643)", async () => {
		const inner = inMemoryProvider();
		const locks: boolean[] = [];
		let writing = false;
		type Transaction = NonNullable<typeof inner.transaction>;
		const watched = {
			...inner,
			transaction: ((run) =>
				(inner.transaction as Transaction)((held) =>
					run({
						...held,
						// Another write comes between the read of the key and its revocation.
						findMany: async (context, query) => {
							const rows = await held.findMany(context, query);
							const [row] = rows;
							if (context.name === "KeyRepository" && writing && row) {
								writing = false;
								const version = Number(row.version) + 1;
								await held.update(context, { ...row, label: "used", version });
							}
							return rows;
						},
						findOne: async (context, query) => {
							if (context.name === "KeyRepository") {
								locks.push(query?.lock === true);
							}
							return held.findOne(context, query);
						},
					}),
				)) as Transaction,
		};
		const { App, call, key, ids, tokens, workspaceId } = await crowd(
			undefined,
			watched,
		);
		const made = await key("writer", ["entries:read"]);
		writing = true;
		const removal = { memberId: ids.writer };
		expect(
			(await call("/remove", tokens.boss, workspaceId, removal)).status,
		).toBe(200);
		// The row is read again held, so no third write comes first.
		expect(locks).toEqual([true]);
		const kept = await App.repositories.AllKeys.findById(made.json.item.id);
		expect(kept?.isRevoked).toBe(true);
		expect(kept?.label).toBe("used");
	});

	test("a use case that names no team is refused, whichever comes first (#643)", () => {
		const access = { scopes: ["keys:manage"] } as const;
		const scopes = ["entries:read"] as const;
		const first = declare();
		first.team();
		expect(
			why(() => ctx.apiKeyCreate(first.Keys, { access, scopes })),
		).toContain("needs the option team");
		class Special extends first.Key {}
		const Specials = repositoryOf({ entity: Special, actions: ["create"] });
		expect(why(() => ctx.apiKeyCreate(Specials, { access, scopes }))).toContain(
			"needs the option team",
		);
		const second = declare();
		ctx.apiKeyCreate(second.Keys, { access, scopes });
		expect(why(second.team)).toContain("names no team");
	});

	test("a team and its keys agree on where a key belongs (#643)", () => {
		const made = declare({ keys: false });
		const { settings, Key, AllKeys, Members } = made;
		const keys = (repository: unknown) =>
			why(() => teamOf({ ...settings, keys: repository } as never));
		expect(keys(Members)).toContain("apiKey plugin");
		expect(keys(AllKeys)).toContain('scope with the context "workspaceId"');
		expect(
			keys(repositoryOf({ entity: Key, actions: ["create"], scope: scoped })),
		).toContain('"findMany", "update"');
		const Crew = made.team();
		const options = {
			team: Crew,
			access: { context: caller },
			scopes: ["entries:read"],
		} as const;
		expect(why(() => ctx.apiKeyCreate(made.Keys, options))).toContain(
			"has this repository as keys",
		);
		const other = declare();
		const open = { ...options, team: other.team(), access: { scopes: ["a"] } };
		expect(why(() => ctx.apiKeyCreate(other.Keys, open as never))).toContain(
			"who calls",
		);
	});

	test("a key is of one team, by the key and the type of its id (#643)", () => {
		const first = declare();
		first.team();
		const second = declare({ keys: false });
		const team = (repository: unknown) =>
			why(() => teamOf({ ...second.settings, keys: repository } as never));
		expect(team(first.Keys)).toContain('team "Crew" ends the keys');
		class Numbered extends entityOf(
			blueprintOf((ctx) => ({ workspaceId: ctx.integer })),
			{ name: "Numbered", versioned: true, plugins: (ctx) => [ctx.apiKey] },
		) {}
		const Numbers = repositoryOf({
			entity: Numbered,
			actions: ["findMany", "update"],
			scope: scoped,
		});
		expect(team(Numbers)).toContain("type number");
		class Placed extends entityOf(
			blueprintOf((ctx) => ({ workspaceId: ctx.string, placeId: ctx.string })),
			{ name: "Placed", versioned: true, plugins: (ctx) => [ctx.apiKey] },
		) {}
		const placed = (key: "workspaceId" | "placeId") =>
			repositoryOf({
				entity: Placed,
				actions: ["create", "findMany", "update"],
				scope: { key, context: "workspaceId" },
			});
		const Crew = teamOf({ ...second.settings, keys: placed("workspaceId") });
		expect(
			why(() =>
				ctx.apiKeyCreate(placed("placeId"), {
					team: Crew,
					access: { context: caller },
					scopes: ["entries:read"],
				} as never),
			),
		).toContain('in "placeId"');
	});

	test("a member that a hook deletes loses their keys too (#643)", async () => {
		const made = declare();
		const { Workspaces, People, Members, Keys, AllKeys } = made;
		const Crew = made.team();
		const Crews = commandOf({
			name: "Crews",
			transaction: true,
			useCases: (ctx) => ({
				create: ctx.teamCreate(Workspaces, {
					team: Crew,
					access: { context: caller },
				}),
				remove: ctx.teamRemove(Workspaces, {
					team: Crew,
					access: { context: caller },
					dependencies: { rows: Members },
					before: ({ entity, dependencies }) =>
						dependencies.rows.delete(entity),
				}),
			}),
		});
		const { Workspace, Person, Member, Key } = made;
		const { repositories, commands } = applicationOf({
			name: "hooked",
			provider: inMemoryProvider(),
			entities: { Workspace, Person, Member, Key },
			repositories: { Workspaces, People, Members, Keys, AllKeys },
			commands: { Crews },
		});
		const boss = await repositories.People.create({ email: "a@example.com" });
		const gone = await repositories.People.create({ email: "b@example.com" });
		const context = { userId: boss.id };
		const { item } = await commands.Crews.run(
			"create",
			{ title: "One" },
			{ context },
		);
		await repositories.Members.create({
			teamId: item.id,
			memberId: gone.id,
			role: "writer",
		});
		const { id } = await repositories.AllKeys.create({
			workspaceId: item.id,
			digest: "d",
			prefix: "p",
			scopes: ["entries:read"],
			createdBy: gone.id,
		});
		await commands.Crews.run(
			"remove",
			{ memberId: gone.id },
			{ context: { ...context, workspaceId: item.id } },
		);
		expect((await repositories.AllKeys.findById(id))?.isRevoked).toBe(true);
	});

	test("apiKeysOf reads the keys of a team as any other (#643)", async () => {
		const { key, App, workspaceId } = await crowd();
		const made = await key("boss", ["entries:write"]);
		const keys = apiKeysOf({
			repository: App.repositories.AllKeys,
			tenant: "workspaceId",
		});
		expect(await keys.verify(made.json.key)).toMatchObject({
			tenants: { [workspaceId]: ["entries:write"] },
		});
	});
});
