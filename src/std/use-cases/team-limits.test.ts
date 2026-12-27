import { describe, expect, test } from "bun:test";
import { compileRoutes, jwtOf, sinkOf } from "../../adapters";
import { tenantScopesOf } from "../../core/team/limits";
import { Delivery, deliveriesOf, limitsTeam, teamOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	outputOf,
	recordOf,
	recordPluginOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
	useCaseOf,
} from "../../index";

// #658: what the row of a team decides of it, whatever a role or a token says.

const secret = "a-secret-of-at-least-thirty-two-characters";
const named = { env: "AFORA_TEAM_LIMITS_TEST_SECRET" } as const;
process.env[named.env] = secret;
const HOUR = 3_600_000;
const caller = { context: { userId: "subject" } } as const;

type Served = Parameters<typeof compileRoutes>;
const capture = sinkOf<
	{ readonly operations: Served[0]; readonly context: Served[2] },
	{ readonly auth?: unknown }
>({
	name: "capture",
	build: (operations, _options, context) => ({ operations, context }),
});

class SizedRecord extends recordOf(
	blueprintOf((ctx) => ({ seats: ctx.integer, features: ctx.list.string })),
	{ change: ["seats", "features"] },
) {}
const Sized = limitsTeam(recordPluginOf("sized", SizedRecord), {
	seats: ({ seats }) => seats,
	scopes: {
		prefix: "plan:",
		of: ({ features }) => [
			...features.map((name) => `plan:${name}`),
			"entries:write",
		],
	},
});

const AUTH = {
	jwt: { secret: named },
	apiKey: { repository: "AllKeys", tenant: "workspaceId" },
	team: { repository: "Members" },
} as const;
const tokenOf = (subject: string, ...scopes: string[]) =>
	jwtOf({ secret }).sign({ subject, scopes }, { expiresIn: 3600 });

function declare(roles: Record<string, readonly string[]> = {}) {
	class Workspace extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Workspace", plugins: [Sized] },
	) {}
	class Person extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.email })),
		{ name: "Person", unique: ["email"] },
	) {}
	class Member extends entityOf(
		blueprintOf(() => ({})),
		{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
	) {}
	class Invitation extends entityOf(
		blueprintOf(() => ({})),
		{
			name: "Invitation",
			versioned: true,
			plugins: (ctx) => [ctx.teamInvitation],
		},
	) {}
	const Workspaces = repositoryOf({
		entity: Workspace,
		actions: ["findById", "create", "update", "delete"],
	});
	const People = repositoryOf({
		entity: Person,
		actions: ["findById", "create"],
	});
	const Members = repositoryOf({
		entity: Member,
		actions: ["findMany", "count", "create", "update", "delete"],
	});
	const Invitations = repositoryOf({
		entity: Invitation,
		actions: ["findById", "findMany", "create", "update", "delete"],
	});
	class Key extends entityOf(
		blueprintOf((ctx) => ({ workspaceId: ctx.string })),
		{ name: "Key", versioned: true, plugins: (ctx) => [ctx.apiKey] },
	) {}
	const Keys = repositoryOf({
		entity: Key,
		actions: ["findById", "findMany", "create", "update"],
		scope: { key: "workspaceId", context: "workspaceId" },
	});
	const AllKeys = repositoryOf({ entity: Key, actions: ["findById"] });
	const Crew = teamOf({
		name: "Crew",
		teams: Workspaces,
		members: Members,
		accounts: People,
		invitations: Invitations,
		keys: Keys,
		context: "workspaceId",
		roles: { owner: ["crew:manage"], reader: [], ...roles },
		owner: "owner",
		manage: "crew:manage",
	});
	return {
		Key,
		Keys,
		AllKeys,
		Workspace,
		Person,
		Member,
		Invitation,
		Workspaces,
		People,
		Members,
		Invitations,
		Crew,
	};
}

async function crowd(seats: number, features: string[] = []) {
	const made = declare();
	const { Crew, Workspaces } = made;
	const options = { team: Crew, access: caller } as const;
	const outbox: string[] = [];
	const Send = StdUseCases.context.teamInviteSend(Workspaces, {
		name: "SendInvite",
		team: Crew,
		mail: serviceOf<{ send(message: { text: string }): Promise<unknown> }>(
			"mail",
		),
		url: "https://app.example/join",
	});
	class Export extends useCaseOf({
		name: "Export",
		blueprint: blueprintOf(() => ({})),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		context: blueprintOf((ctx) => ({ workspaceId: ctx.string })),
		route: { method: "get", path: "/export" },
		access: { scopes: ["plan:export"], tenant: { context: "workspaceId" } },
	}) {
		override async execute() {
			return { ok: true };
		}
	}
	const Crews = commandOf({
		name: "Crews",
		transaction: true,
		useCases: (ctx) => ({
			create: ctx.teamCreate(Workspaces, options),
			invite: ctx.teamInvite(Workspaces, { ...options, job: "sendInvite" }),
			join: ctx.teamJoin(Workspaces, options),
			remove: ctx.teamRemove(Workspaces, options),
			export: Export,
			key: ctx.apiKeyCreate(made.Keys, {
				team: Crew,
				scopes: ["crew:manage"],
				access: {
					...caller,
					scopes: ["crew:manage"],
					tenant: { context: "workspaceId" },
				},
				route: { method: "post", path: "/keys" },
			}),
		}),
	});
	const Deliveries = deliveriesOf();
	const time = { now: Date.UTC(2026, 11, 22) };
	const {
		Workspace,
		Person,
		Member,
		Invitation,
		People,
		Members,
		Invitations,
	} = made;
	const App = applicationOf({
		name: "limits",
		provider: inMemoryProvider(),
		entities: {
			Workspace,
			Person,
			Member,
			Invitation,
			Key: made.Key,
			Delivery,
		},
		repositories: {
			Workspaces,
			People,
			Members,
			Invitations,
			Keys: made.Keys,
			AllKeys: made.AllKeys,
			Deliveries,
		},
		useCases: { SendInvite: Send },
		commands: { Crews },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Crews],
				pipe: [capture({ auth: AUTH })],
			}),
		},
		services: {
			mail: () => ({
				send: async ({ text }: { text: string }) => {
					outbox.push(/#token=(\S+)/.exec(text)?.[1] as string);
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendInvite: { run: Send } },
		runtime: { clock: () => time.now },
	});
	const rows = App.repositories;
	const run = App.commands.Crews.run;
	const person = async (name: string) =>
		(await rows.People.create({ email: `${name}@example.com` })).id;
	const owner = await person("owner");
	const { item } = await run(
		"create",
		{ seats, features },
		{ context: { userId: owner } },
	);
	const context = { userId: owner, workspaceId: item.id };
	const invite = async (name: string) => {
		const { item } = await run(
			"invite",
			{ email: `${name}@example.com`, role: "reader" },
			{ context },
		);
		await App.deliveries.drain();
		return { invitation: item, token: outbox.at(-1) as string };
	};
	const join = async (userId: string, token: string) =>
		run("join", { token }, { context: { userId } });
	const { operations, context: stage } = App.outputs.Api.build();
	const { routes } = compileRoutes(
		operations,
		{ auth: AUTH, context: { headers: { workspaceId: "x-workspace" } } },
		stage,
		{ source: "test" },
	);
	const call = (at: string, token: string, workspace: string, body = "") =>
		routes
			.find(({ path }) => path === at)
			?.handle({
				param: () => undefined,
				query: () => ({}),
				header: (name) =>
					({
						authorization: `Bearer ${token}`,
						"x-workspace": workspace,
						"content-type": "application/json",
					})[name],
				text: () => body,
			});
	/** The status of the operation that needs `plan:export`, for a token or a key. */
	const exported = async (token: string, workspace = item.id) =>
		(await call("/export", token, workspace))?.status;
	/** A key the owner makes. */
	const keyOf = async (): Promise<string> =>
		JSON.parse(
			(
				await call(
					"/keys",
					await tokenOf(owner),
					item.id,
					JSON.stringify({ scopes: ["crew:manage"] }),
				)
			)?.body ?? "{}",
		).key;
	return {
		rows,
		run,
		item,
		context,
		person,
		invite,
		join,
		time,
		exported,
		keyOf,
	};
}

const nameOf = async (work: Promise<unknown>) => {
	try {
		await work;
		return "done";
	} catch (error) {
		return (error as Error).name;
	}
};
const FULL = "TeamSeatsTaken";

describe("the seats of a team (#658)", () => {
	test("an open invitation holds a seat, which who accepts it takes (#658)", async () => {
		const app = await crowd(2);
		const { token } = await app.invite("ana");
		expect(await nameOf(app.invite("bia"))).toBe(FULL);
		await app.join(await app.person("ana"), token);
		expect(await nameOf(app.invite("bia"))).toBe(FULL);
		expect(await app.rows.Members.count({})).toBe(2);
	});

	test("inviting again the email that holds the last seat replaces its invitation (#658)", async () => {
		const app = await crowd(2);
		await app.invite("ana");
		expect(await nameOf(app.invite("ana"))).toBe("done");
		expect(await app.rows.Invitations.findMany({})).toHaveLength(1);
	});

	test("one that expired or was revoked, and a member who leaves, give the seat back once (#658)", async () => {
		const app = await crowd(2);
		const { invitation } = await app.invite("ana");
		await app.rows.Invitations.delete(invitation);
		await app.invite("bia");
		expect(await nameOf(app.invite("cris"))).toBe(FULL);
		app.time.now += 8 * 24 * HOUR;
		const { token } = await app.invite("cris");
		expect(await nameOf(app.invite("davi"))).toBe(FULL);
		const cris = await app.person("cris");
		await app.join(cris, token);
		await app.run("remove", { memberId: cris }, { context: app.context });
		await app.invite("davi");
		expect(await nameOf(app.invite("eva"))).toBe(FULL);
	});

	test("with fewer seats than people nobody leaves, and nobody enters, also with an invitation (#658)", async () => {
		const app = await crowd(4);
		const first = await app.invite("ana");
		await app.join(await app.person("ana"), first.token);
		const second = await app.invite("bia");
		const bia = await app.person("bia");
		const held = await app.rows.Workspaces.findById(app.item.id);
		if (!held) throw new Error("no team");
		held.change.seats(1);
		await app.rows.Workspaces.update(held);
		expect(await nameOf(app.join(bia, second.token))).toBe(FULL);
		expect(await nameOf(app.invite("cris"))).toBe(FULL);
		expect(await app.rows.Members.count({})).toBe(2);
		// The refusal used no invitation: with room again, it is still good.
		const again = await app.rows.Workspaces.findById(app.item.id);
		if (!again) throw new Error("no team");
		again.change.seats(3);
		await app.rows.Workspaces.update(again);
		await app.join(bia, second.token);
		expect(await app.rows.Members.count({})).toBe(3);
	});

	test("who manages is told how many, and who accepts is not (#658)", async () => {
		const app = await crowd(1);
		expect(app.invite("ana")).rejects.toThrow("takes 1, with 1 in it and 0");
	});
});

describe("the scopes the row of a team gives (#658)", () => {
	const setFeatures = async (
		app: Awaited<ReturnType<typeof crowd>>,
		features: string[],
	) => {
		const held = await app.rows.Workspaces.findById(app.item.id);
		if (!held) throw new Error("no team");
		held.change.features(features);
		await app.rows.Workspaces.update(held);
	};

	test("every member holds them, as the row is on each request, and a stranger does not (#658)", async () => {
		const app = await crowd(5, ["export"]);
		const { token } = await app.invite("ana");
		const ana = await app.person("ana");
		expect(await app.exported(await tokenOf(ana))).toBe(403);
		await app.join(ana, token);
		expect(await app.exported(await tokenOf(ana))).toBe(200);
		await setFeatures(app, []);
		expect(await app.exported(await tokenOf(ana))).toBe(403);
		await setFeatures(app, ["export"]);
		expect(await app.exported(await tokenOf(ana))).toBe(200);
	});

	test("a token that says it holds one holds nothing (#658)", async () => {
		const app = await crowd(5);
		const token = await tokenOf(app.context.userId, "plan:export");
		expect(await app.exported(token)).toBe(403);
	});

	test("a key has those of its own team as it is now, and none in another (#658)", async () => {
		const app = await crowd(5, ["export"]);
		const key = await app.keyOf();
		const { item: other } = await app.run(
			"create",
			{ seats: 5, features: ["export"] },
			{ context: { userId: app.context.userId } },
		);
		expect(await app.exported(key)).toBe(200);
		expect(await app.exported(key, other.id)).toBe(403);
		await setFeatures(app, []);
		expect(await app.exported(key)).toBe(403);
	});

	test("a role cannot hold one (#658)", () => {
		expect(() => declare({ owner: ["crew:manage", "plan:export"] })).toThrow(
			"not by a role",
		);
	});

	test("a plugin gives only scopes with its prefix (#658)", () => {
		const { Crew } = declare();
		expect(tenantScopesOf(Crew as never, { features: ["a"] })).toEqual([
			"plan:a",
		]);
	});
});
