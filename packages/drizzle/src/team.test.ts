import { Database } from "bun:sqlite";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	StdUseCases,
} from "@afora/core";
import { teamOf } from "@afora/core/experimental";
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
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "Person", unique: ["email"] },
) {}
class Member extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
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
	actions: ["findMany", "count", "create", "update", "delete"],
});
const TeamMembers = repositoryOf({
	entity: Member,
	actions: ["findMany", "findPage"],
	scope: { key: "teamId", context: "spaceId" },
});
const Crew = teamOf({
	name: "Crew",
	teams: Spaces,
	members: Members,
	accounts: People,
	context: "spaceId",
	roles: { boss: ["crew:manage"], manager: ["crew:manage"], reader: [] },
	owner: "boss",
	manage: "crew:manage",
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
	}),
});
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
		entities: { Space, Person, Member },
		repositories: { Spaces, People, Members, TeamMembers },
		commands: { Crews, Lists },
	});
	await App.migrate({ mode: "apply" });
	const { repositories, commands } = App;
	let people = 0;
	const person = async () =>
		(await repositories.People.create({ email: `p${people++}@x.dev` })).id;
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
		found,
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
};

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
								},
							} as DrizzleProviderOptions),
						),
					);
				});
			}
		},
	);
}
