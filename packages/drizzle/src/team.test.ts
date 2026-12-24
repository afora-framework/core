import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	Key,
	outputOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
} from "@afora/core";
import { Delivery, deliveriesOf, teamOf } from "@afora/core/experimental";
import { PGlite } from "@electric-sql/pglite";
import { SQL } from "bun";
import { drizzle as drizzlePostgres } from "drizzle-orm/bun-sql";
import { drizzle as drizzleSqlite } from "drizzle-orm/bun-sqlite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import {
	type DrizzleProviderOptions,
	drizzleProvider,
	drizzleTableOf,
} from "./index";

// What keeps a team right under calls at once (#643) is the row of the team,
// held to the end of the transaction, and what is read again after it: what a
// store does with both is checked on each. Two transactions at once need a
// server, so the last store runs when `AFORA_POSTGRES_URL` names one.

class Space extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Space" },
) {}
class Person extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email, proven: ctx.optional.email })),
	{ name: "Person", unique: ["email"], sensitive: ["proven"] },
) {}
class Invitation extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Invitation",
		versioned: true,
		plugins: (ctx) => [ctx.teamInvitation],
	},
) {}
class Member extends entityOf(
	blueprintOf((ctx) => ({ nickname: ctx.optional.string })),
	{
		name: "Member",
		versioned: true,
		change: ["nickname"],
		plugins: (ctx) => [ctx.teamMember],
	},
) {}
const Spaces = repositoryOf({
	entity: Space,
	actions: ["create", "findById"],
});
const People = repositoryOf({
	entity: Person,
	actions: ["create", "findById"],
});
const Members = repositoryOf({
	entity: Member,
	actions: ["findById", "findMany", "count", "create", "update", "delete"],
});
const TeamMembers = repositoryOf({
	entity: Member,
	actions: ["findMany", "findPage"],
	scope: { key: "teamId", context: "spaceId" },
});
class SpaceKey extends entityOf(
	blueprintOf((ctx) => ({ spaceId: ctx.string })),
	{ name: "SpaceKey", versioned: true, plugins: (ctx) => [ctx.apiKey] },
) {}
const Keys = repositoryOf({
	entity: SpaceKey,
	actions: ["create", "findMany", "update"],
	scope: { key: "spaceId", context: "spaceId" },
});
const AllKeys = repositoryOf({ entity: SpaceKey, actions: ["findMany"] });
const Invitations = repositoryOf({
	entity: Invitation,
	actions: ["findById", "findMany", "findCursor", "create", "update", "delete"],
});
const TeamInvitations = repositoryOf({
	entity: Invitation,
	actions: ["findById", "delete"],
	scope: { key: "teamId", context: "spaceId" },
});
const Deliveries = deliveriesOf();
const Crew = teamOf({
	name: "Crew",
	teams: Spaces,
	members: Members,
	accounts: People,
	context: "spaceId",
	roles: { boss: ["crew:manage"], manager: ["crew:manage"], reader: [] },
	owner: "boss",
	manage: "crew:manage",
	keys: Keys,
	invitations: Invitations,
	verified: "proven",
});
const inCrew = {
	team: Crew,
	access: { context: { userId: "subject" } },
} as const;
const Crews = commandOf({
	name: "Crews",
	transaction: true,
	useCases: (ctx) => ({
		create: ctx.teamCreate(Spaces, inCrew),
		role: ctx.teamRole(Spaces, inCrew),
		remove: ctx.teamRemove(Spaces, inCrew),
		key: ctx.apiKeyCreate(Keys, { ...inCrew, scopes: ["crew:manage"] }),
		invite: ctx.teamInvite(Spaces, { ...inCrew, job: "sendInvite" }),
		mine: ctx.teamInvitations(Spaces, inCrew),
		join: ctx.teamJoin(Spaces, inCrew),
		revoke: ctx.delete(TeamInvitations),
	}),
});
const Mail = serviceOf<{ send(message: object): Promise<unknown> }>("mail");
const SendInvite = StdUseCases.context.teamInviteSend(Spaces, {
	name: "SendInvite",
	team: Crew,
	mail: Mail,
	url: "https://app.example/join",
});
const Api = outputOf({ name: "Api", commands: [Crews] });
const Lists = commandOf({
	name: "Lists",
	useCases: {
		list: StdUseCases.context.list(TeamMembers, { name: "ListCrew" }),
	},
});

type Provider = ReturnType<typeof drizzleProvider>;

async function build(provider: Provider) {
	const App = applicationOf({
		name: "crew-store",
		provider,
		entities: { Space, Person, Member, SpaceKey, Invitation, Delivery },
		repositories: {
			Spaces,
			People,
			Members,
			TeamMembers,
			Keys,
			AllKeys,
			Invitations,
			TeamInvitations,
			Deliveries,
		},
		useCases: { SendInvite },
		services: { mail: () => ({ send: async () => undefined }) },
		delivery: { repository: Deliveries },
		jobs: { sendInvite: { run: SendInvite } },
		commands: { Crews, Lists },
		outputs: { Api },
	});
	await App.migrate({ mode: "apply" });
	const { repositories, commands } = App;
	let people = 0;
	const guest = async () => {
		const email = `p${people++}@x.dev`;
		const { id } = await repositories.People.create({ email, proven: email });
		return { id, email };
	};
	const person = async () => (await guest()).id;
	const found = async (boss: string) =>
		(
			await commands.Crews.run(
				"create",
				{ title: "One" },
				{ context: { userId: boss } },
			)
		).item.id;
	const answer = (work: Promise<unknown>) =>
		work.then(
			() => "done",
			(error: Error) => error.name,
		);
	return {
		...repositories,
		person,
		guest,
		found,
		invite: (spaceId: string, userId: string, email: string) =>
			commands.Crews.run(
				"invite",
				{ email, role: "reader" },
				{ context: { spaceId, userId } },
			).then(({ item }) => item.id),
		send: () => App.deliveries.drain(),
		mine: async (userId: string) =>
			(await commands.Crews.run("mine", {}, { context: { userId } })).items,
		join: (userId: string, id: string) =>
			answer(commands.Crews.run("join", { id }, { context: { userId } })),
		revoke: (spaceId: string, id: string) =>
			answer(commands.Crews.run("revoke", { id }, { context: { spaceId } })),
		give: (
			spaceId: string,
			userId: string,
			memberId: string,
			role: "boss" | "manager" | "reader",
		) =>
			answer(
				commands.Crews.run(
					"role",
					{ memberId, role },
					{ context: { spaceId, userId } },
				),
			),
		remove: (spaceId: string, userId: string, memberId: string) =>
			answer(
				commands.Crews.run(
					"remove",
					{ memberId },
					{ context: { spaceId, userId } },
				),
			),
		key: (spaceId: string, subject: string) =>
			answer(
				App.outputs.Api.operations
					.find(({ name }) => name === "key")
					?.invoke(
						{ scopes: ["crew:manage"] },
						{ context: { spaceId }, principal: { subject, scopes: [] } },
					) as Promise<unknown>,
			),
		list: async (spaceId: string) =>
			(await commands.Lists.run("list", {}, { context: { spaceId } })).items,
	};
}
type Store = Awaited<ReturnType<typeof build>>;

/** The rows of a team, for a case that is run several times: a race is not lost in one. */
const ROUNDS = 8;

const cases: Record<string, (store: Store) => Promise<void>> = {
	"a person is in two teams, once in each, and a scoped repository of the same table reads one":
		async ({ Members, person, found, list }) => {
			const boss = await person();
			const [one, two] = [await found(boss), await found(boss)];
			const again = Members.create({
				teamId: one,
				memberId: boss,
				role: "reader",
			});
			await expect(again).rejects.toMatchObject({
				name: "RepositoryUniqueViolation",
			});
			expect((await list(one)).map(({ teamId }) => teamId)).toEqual([one]);
			expect((await list(two)).map(({ teamId }) => teamId)).toEqual([two]);
		},
	"a team that cannot be given its owner is not made": async ({
		Spaces,
		Members,
		found,
	}) => {
		await expect(
			found("01a173d2-051c-77bb-8166-a371e9995111"),
		).rejects.toMatchObject({ name: "Forbidden" });
		expect(await Members.count()).toBe(0);
		expect(Spaces).toBeDefined();
	},
	"two owners who leave at once leave one": async (store) => {
		const { Members, person, found, remove } = store;
		for (let round = 0; round < ROUNDS; round++) {
			const [first, second] = [await person(), await person()];
			const space = await found(first);
			await Members.create({ teamId: space, memberId: second, role: "boss" });
			const answers = await Promise.all([
				remove(space, first, first),
				remove(space, second, second),
			]);
			expect(answers.sort()).toEqual(["TeamNeedsOwner", "done"]);
			expect(
				await Members.count({ where: { teamId: space, role: "boss" } }),
			).toBe(1);
		}
	},
	"two owners who demote each other at once leave one": async (store) => {
		const { Members, person, found, give } = store;
		for (let round = 0; round < ROUNDS; round++) {
			const [first, second] = [await person(), await person()];
			const space = await found(first);
			await Members.create({ teamId: space, memberId: second, role: "boss" });
			const answers = await Promise.all([
				give(space, first, second, "reader"),
				give(space, second, first, "reader"),
			]);
			expect(answers.sort()).toEqual(["Forbidden", "done"]);
			expect(
				await Members.count({ where: { teamId: space, role: "boss" } }),
			).toBe(1);
		}
	},
	"a manager acts with the role they have when their turn comes": async (
		store,
	) => {
		const { Members, person, found, give } = store;
		for (let round = 0; round < ROUNDS; round++) {
			const [boss, manager, reader] = [
				await person(),
				await person(),
				await person(),
			];
			const space = await found(boss);
			await Members.create({
				teamId: space,
				memberId: manager,
				role: "manager",
			});
			await Members.create({ teamId: space, memberId: reader, role: "reader" });
			const [demoted, given] = await Promise.all([
				give(space, boss, manager, "reader"),
				give(space, manager, reader, "manager"),
			]);
			expect(demoted).toBe("done");
			const [after] = await Members.findMany({
				where: { teamId: space, memberId: reader },
			});
			// Either order is right; what is not is a refusal that wrote, or a
			// change made after the demotion.
			expect([given, after?.role]).toEqual(
				given === "done" ? ["done", "manager"] : ["Forbidden", "reader"],
			);
		}
	},
	"SEC-100: a member who is being written gets another role": async (store) => {
		const { Members, person, found, give } = store;
		const [boss, member] = [await person(), await person()];
		const space = await found(boss);
		const { id } = await Members.create({
			teamId: space,
			memberId: member,
			role: "manager",
		});
		let writing = true;
		const writers = Array.from({ length: 4 }, async (_, lane) => {
			for (let count = 0; writing; count++) {
				const row = await Members.findById(id);
				row?.change.nickname(`${lane}-${count}`);
				// One of the writers comes first, and the others are refused.
				await Members.update(row as never).catch(() => undefined);
				// Lets the others run where the store answers in the same turn.
				await Bun.sleep(0);
			}
		});
		const answers: string[] = [];
		for (let round = 0; round < ROUNDS * 2; round++) {
			const role = round % 2 === 0 ? "reader" : "manager";
			answers.push(await give(space, boss, member, role));
			answers.push((await Members.findById(id))?.role as string);
		}
		writing = false;
		await Promise.all(writers);
		expect(answers).toEqual(
			Array.from({ length: ROUNDS }, () => [
				"done",
				"reader",
				"done",
				"manager",
			]).flat(),
		);
	},
	"a key made while its maker is removed does not stay": async (
		store: Store,
	) => {
		const { AllKeys, Members, person, found, remove, key } = store;
		for (let round = 0; round < ROUNDS; round++) {
			const [boss, manager] = [await person(), await person()];
			const space = await found(boss);
			await Members.create({
				teamId: space,
				memberId: manager,
				role: "manager",
			});
			expect(await key(space, manager)).toBe("done");
			expect(await key(space, boss)).toBe("done");
			const [removed, made] = await Promise.all([
				remove(space, boss, manager),
				key(space, manager),
			]);
			expect(removed).toBe("done");
			expect(["done", "Forbidden"]).toContain(made);
			const keys = await AllKeys.findMany({ where: { spaceId: space } });
			expect(keys).toHaveLength(made === "done" ? 3 : 2);
			for (const { createdBy, isRevoked } of keys) {
				expect([createdBy, isRevoked]).toEqual([
					createdBy,
					createdBy === manager,
				]);
			}
		}
	},
	"an invitation lets in one time, at once or revoked meanwhile": async (
		store,
	) => {
		const { Members, person, guest, found, invite, join, mine, revoke } = store;
		const boss = await person();
		const space = await found(boss);
		for (let round = 0; round < ROUNDS; round++) {
			const { id, email } = await guest();
			const invitation = await invite(space, boss, email);
			expect((await mine(id)).map((item) => item.id)).toEqual([invitation]);
			const work =
				round % 2 === 0
					? [join(id, invitation), join(id, invitation)]
					: [join(id, invitation), revoke(space, invitation)];
			const answers = await Promise.all(work);
			expect(answers.filter((item) => item === "done")).toHaveLength(1);
			expect(await mine(id)).toEqual([]);
			expect(
				await Members.count({ where: { teamId: space, memberId: id } }),
			).toBe(answers[0] === "done" || round % 2 === 0 ? 1 : 0);
		}
	},
	"an invitation is of a sender who is there when it is accepted": async (
		store,
	) => {
		const { Members, Invitations, person, guest, found, invite } = store;
		const boss = await person();
		const space = await found(boss);
		for (let round = 0; round < ROUNDS; round++) {
			const sender = await person();
			await Members.create({
				teamId: space,
				memberId: sender,
				role: "manager",
			});
			const { id, email } = await guest();
			const invitation = await invite(space, sender, email);
			const late = await guest();
			const [removed, joined, sent] = await Promise.all([
				store.remove(space, boss, sender),
				store.join(id, invitation),
				invite(space, sender, late.email).then(
					() => "done",
					(error: Error) => error.name,
				),
			]);
			expect(removed).toBe("done");
			expect(["done", "UseCaseEntityNotFound"]).toContain(joined);
			expect(["done", "Forbidden"]).toContain(sent);
			expect(await Invitations.findMany()).toEqual([]);
		}
	},
	"an email invited twice at once has one invitation, whose job may run meanwhile":
		async ({ Invitations, person, guest, found, invite, send, join }) => {
			const boss = await person();
			const space = await found(boss);
			for (let round = 0; round < ROUNDS; round++) {
				const { id, email } = await guest();
				await invite(space, boss, email);
				await Promise.all([
					invite(space, boss, email),
					send(),
					invite(space, boss, email),
				]);
				const [open, ...others] = await Invitations.findMany();
				expect(others).toEqual([]);
				expect(await join(id, open?.id as string)).toBe("done");
			}
		},
};

/** Accounts and tenants whose ids are texts of their own, some of which look like JSON. */
class NamedSpace extends entityOf(
	blueprintOf(() => ({})),
	{ name: "NamedSpace", id: Key },
) {}
class NamedPerson extends entityOf(
	blueprintOf(() => ({})),
	{ name: "NamedPerson", id: Key },
) {}
class NamedMember extends entityOf(
	blueprintOf(() => ({})),
	{ name: "NamedMember", versioned: true, plugins: (ctx) => [ctx.teamMember] },
) {}

setDefaultTimeout(60_000);
const closing: (() => unknown)[] = [];
// Without it the WASM runtime ends the process with a nonzero exit code.
afterAll(async () => {
	for (const close of closing) await close();
});

const url = process.env.AFORA_POSTGRES_URL;
let schemas = 0;
const stores = {
	sqlite: async () => drizzleSqlite(new Database(":memory:")),
	pglite: async () => {
		const client = new PGlite();
		closing.push(() => client.close());
		return drizzlePglite(client);
	},
	"a Postgres server": async () => {
		const schema = `afora_team_test_${process.pid}_${schemas++}`;
		const client = new SQL(
			url as string,
			{ max: 8, connection: { search_path: schema } } as never,
		);
		await client.unsafe(`CREATE SCHEMA ${schema}`);
		closing.push(async () => {
			await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
			await client.close();
		});
		return drizzlePostgres({ client });
	},
} satisfies Record<string, () => Promise<unknown>>;

for (const [name, open] of Object.entries(stores)) {
	const dialect = name === "sqlite" ? "sqlite" : "postgres";
	describe.skipIf(name === "a Postgres server" && url === undefined)(
		`a team on ${name}`,
		() => {
			for (const [title, run] of Object.entries(cases)) {
				test(`${title} (#643)`, async () => {
					const db = (await open()) as DrizzleProviderOptions["db"];
					await run(
						await build(
							drizzleProvider({
								db,
								migrations: "apply",
								createTables: true,
								tables: {
									Space: drizzleTableOf(Space, { dialect }),
									Person: drizzleTableOf(Person, { dialect }),
									Member: drizzleTableOf(Member, {
										dialect,
										scope: "teamId",
									}),
									Invitation: drizzleTableOf(Invitation, {
										dialect,
										scope: "teamId",
									}),
									Delivery: drizzleTableOf(Delivery, { dialect }),
									SpaceKey: drizzleTableOf(SpaceKey, {
										dialect,
										scope: "spaceId",
									}),
								},
							} as DrizzleProviderOptions),
						),
					);
				});
			}
		},
	);
}

test("an id that is the text of a number or of true stays a text on pglite (#643)", async () => {
	const db = (await stores.pglite()) as unknown as DrizzleProviderOptions["db"];
	const NamedSpaces = repositoryOf({
		entity: NamedSpace,
		actions: ["create", "findById"],
	});
	const NamedPeople = repositoryOf({
		entity: NamedPerson,
		actions: ["create", "findById"],
	});
	const NamedMembers = repositoryOf({
		entity: NamedMember,
		actions: ["findMany", "count", "create", "update", "delete"],
	});
	const Named = teamOf({
		name: "Named",
		teams: NamedSpaces,
		members: NamedMembers,
		accounts: NamedPeople,
		context: "spaceId",
		roles: { boss: ["crew:manage"], reader: [] },
		owner: "boss",
		manage: "crew:manage",
	});
	const inNamed = {
		team: Named,
		access: { context: { userId: "subject" } },
	} as const;
	const NamedCrews = commandOf({
		name: "NamedCrews",
		transaction: true,
		useCases: (ctx) => ({
			create: ctx.teamCreate(NamedSpaces, inNamed),
			role: ctx.teamRole(NamedSpaces, inNamed),
			remove: ctx.teamRemove(NamedSpaces, inNamed),
		}),
	});
	const dialect = "postgres";
	const App = applicationOf({
		name: "named-store",
		provider: drizzleProvider({
			db,
			migrations: "apply",
			createTables: true,
			tables: {
				NamedSpace: drizzleTableOf(NamedSpace, { dialect }),
				NamedPerson: drizzleTableOf(NamedPerson, { dialect }),
				NamedMember: drizzleTableOf(NamedMember, { dialect }),
			},
		} as DrizzleProviderOptions),
		entities: { NamedSpace, NamedPerson, NamedMember },
		repositories: { NamedSpaces, NamedPeople, NamedMembers },
		commands: { NamedCrews },
	});
	await App.migrate({ mode: "apply" });
	const { repositories, commands } = App;
	const [spaceId, long, truth] = ["7", "123456789012345678901", "true"];
	for (const id of [long, truth]) await repositories.NamedPeople.create({ id });
	await commands.NamedCrews.run(
		"create",
		{ id: spaceId },
		{ context: { userId: long } },
	);
	await repositories.NamedMembers.create({
		teamId: spaceId,
		memberId: truth,
		role: "reader",
	});
	// The row is read and written back, then each owner is found by their id.
	await commands.NamedCrews.run(
		"role",
		{ memberId: truth, role: "boss" },
		{ context: { spaceId, userId: long } },
	);
	await commands.NamedCrews.run(
		"remove",
		{ memberId: long },
		{ context: { spaceId, userId: truth } },
	);
	const [left, ...others] = await repositories.NamedMembers.findMany();
	expect(others).toEqual([]);
	expect([left?.teamId, left?.memberId, left?.role]).toEqual([
		spaceId,
		truth,
		"boss",
	]);
});
