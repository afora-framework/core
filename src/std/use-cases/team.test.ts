import { describe, expect, test } from "bun:test";
import { teamOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	Id,
	inMemoryProvider,
	Key,
	repositoryOf,
	Serial,
	StdUseCases,
	UseCaseEntityConflict,
} from "../../index";

// #643: who is in a team, with which role, and how they leave. Each rule that
// keeps a member from gaining what they lack has its own test.

const ctx = StdUseCases.context;
const caller = { context: { userId: "subject" } } as const;
const ROLES = {
	boss: ["entries:read", "entries:write", "crew:manage"],
	manager: ["entries:read", "crew:manage"],
	writer: ["entries:read", "entries:write"],
	reader: ["entries:read"],
} as const;

/** A team over entities of its own, since each entity of members has one team. */
function setup(
	id: typeof Id | typeof Serial = Id,
	prefix = "",
	options: {
		teamKey?: typeof Key;
		conflict?: typeof UseCaseEntityConflict;
	} = {},
) {
	const provider = inMemoryProvider();
	class Workspace extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{
			name: `${prefix}Workspace` as string,
			...(options.teamKey ? { id: options.teamKey } : {}),
		} as { name: string },
	) {}
	class Person extends entityOf(
		blueprintOf((ctx) => ({ email: ctx.email })),
		{
			name: `${prefix}Person`,
			unique: ["email"],
			...(id === Id ? {} : { id }),
		} as {
			name: string;
			unique: ["email"];
		},
	) {}
	class Member extends entityOf(
		blueprintOf((ctx) => ({ nickname: ctx.optional.string })),
		{
			name: `${prefix}Member` as string,
			versioned: true,
			change: ["nickname"],
			plugins: (ctx) => [ctx.teamMember],
		},
	) {}
	const Workspaces = repositoryOf({
		entity: Workspace,
		actions: ["findById", "create", "count"],
		provider,
	});
	const People = repositoryOf({
		entity: Person,
		actions: ["findById", "create"],
		provider,
	});
	const Members = repositoryOf({
		entity: Member,
		actions: ["findMany", "count", "create", "update", "delete"],
		provider,
	});
	const ScopedMembers = repositoryOf({
		entity: Member,
		actions: ["findById", "findPage", "create", "update", "delete"],
		provider,
		scope: { key: "teamId", context: "workspaceId" },
	});
	const Crew = teamOf({
		name: "Crew",
		teams: Workspaces,
		members: Members,
		accounts: People,
		context: "workspaceId",
		roles: ROLES,
		owner: "boss",
		manage: "crew:manage",
	});
	const Crews = commandOf({
		name: "Crews",
		transaction: true,
		useCases: (ctx) => ({
			create: ctx.teamCreate(Workspaces, {
				team: Crew,
				access: caller,
				...(options.conflict ? { errors: { conflict: options.conflict } } : {}),
			}),
			role: ctx.teamRole(Workspaces, { team: Crew, access: caller }),
			remove: ctx.teamRemove(Workspaces, { team: Crew, access: caller }),
		}),
	});
	let people = 0;
	const person = async () =>
		(await People.create({ email: `p${people++}@example.com` })).id;
	const join = (teamId: string, memberId: string | number, role: string) =>
		Members.create({ teamId, memberId, role });
	const roleOf = async (teamId: string, memberId: string | number) =>
		(await Members.findMany({ where: { teamId } })).find(
			(member) => member.memberId === memberId,
		)?.role;
	const found = async () => {
		const boss = await person();
		const { item } = await Crews.run(
			"create",
			{ title: "One" },
			{ context: { userId: boss } },
		);
		return { boss, workspaceId: item.id };
	};
	return {
		Workspaces,
		People,
		Member,
		Members,
		ScopedMembers,
		Crew,
		Crews,
		person,
		join,
		roleOf,
		found,
	};
}

/** The name and the reason of what `work` throws. */
const refusal = async (work: Promise<unknown>) => {
	try {
		await work;
	} catch (error) {
		const { name, details } = error as {
			name: string;
			details?: { reason?: string; scopes?: unknown };
		};
		return [name, details?.reason, details?.scopes].filter(
			(item) => item !== undefined,
		);
	}
	return "done";
};

describe("teamCreate (#643)", () => {
	test("an id with rows left under it throws errors.conflict", async () => {
		const { Crews, person, join } = setup(Id, "", {
			teamKey: Key,
			conflict: UseCaseEntityConflict,
		});
		const boss = await person();
		await join("acme", boss, "boss");
		// The types of `setup` are those of a team with generated ids.
		const input = { id: "acme", title: "One" };
		expect(
			await refusal(Crews.run("create", input, { context: { userId: boss } })),
		).toEqual(["UseCaseEntityConflict"]);
	});

	test("makes the team and its first owner together (#643)", async () => {
		const { found, roleOf, Members } = setup();
		const { boss, workspaceId } = await found();
		expect(await roleOf(workspaceId, boss)).toBe("boss");
		expect(await Members.count()).toBe(1);
	});

	test("a caller that is no account makes nothing (#643)", async () => {
		const { Crews, Workspaces } = setup();
		for (const userId of ["apiKey:5", "01a173d2-051c-77bb-8166-a371e9995111"]) {
			expect(
				await refusal(
					Crews.run("create", { title: "One" }, { context: { userId } }),
				),
			).toEqual(["Forbidden", "tenant"]);
		}
		expect(await Workspaces.count()).toBe(0);
	});

	test("the ids of accounts may be numbers, given as text by a token (#643)", async () => {
		const { Crews, person, roleOf } = setup(Serial);
		const boss = await person();
		const { item } = await Crews.run(
			"create",
			{ title: "One" },
			{ context: { userId: String(boss) } },
		);
		expect(typeof boss).toBe("number");
		expect(await roleOf(item.id, boss)).toBe("boss");
		expect(
			await refusal(
				Crews.run(
					"create",
					{ title: "Two" },
					{ context: { userId: `apiKey:${boss}` } },
				),
			),
		).toEqual(["Forbidden", "tenant"]);
	});
});

describe("teamRole and teamRemove (#643)", () => {
	/** A team with one member of each role, and what each may do. */
	const crowd = async () => {
		const made = setup();
		const { boss, workspaceId } = await made.found();
		const ids: Record<string, string> = { boss };
		for (const role of ["manager", "writer", "reader"]) {
			const id = (await made.person()) as string;
			await made.join(workspaceId, id, role);
			ids[role] = id;
		}
		const as = (who: string) => ({
			context: { workspaceId, userId: ids[who] ?? who },
		});
		return {
			...made,
			workspaceId,
			ids,
			give: (who: string, target: string, role: string) =>
				refusal(
					made.Crews.run(
						"role",
						{ memberId: ids[target] ?? target, role } as never,
						as(who),
					),
				),
			remove: (who: string, target: string) =>
				refusal(
					made.Crews.run(
						"remove",
						{ memberId: ids[target] ?? target },
						as(who),
					),
				),
			held: (who: string) => made.roleOf(workspaceId, ids[who] as string),
		};
	};

	test("a team always has an owner (#643)", async () => {
		const { give, remove, held } = await crowd();
		expect(await remove("boss", "boss")).toEqual(["TeamNeedsOwner"]);
		expect(await give("boss", "boss", "reader")).toEqual(["TeamNeedsOwner"]);
		expect(await give("boss", "writer", "boss")).toBe("done");
		expect(await remove("boss", "boss")).toBe("done");
		expect(await held("writer")).toBe("boss");
		expect(await remove("writer", "writer")).toEqual(["TeamNeedsOwner"]);
	});

	test("only an owner changes, removes or makes an owner (#643)", async () => {
		const { give, remove, held } = await crowd();
		expect(await give("manager", "boss", "reader")).toEqual([
			"Forbidden",
			"owner",
		]);
		expect(await remove("manager", "boss")).toEqual(["Forbidden", "owner"]);
		expect(await give("manager", "reader", "boss")).toEqual([
			"Forbidden",
			"owner",
		]);
		expect(await held("boss")).toBe("boss");
	});

	test("nobody gives, changes or takes a role with a scope they lack (#643)", async () => {
		const { give, remove, held } = await crowd();
		const lacks = ["Forbidden", "scope", ["entries:write"]];
		expect(await give("manager", "reader", "writer")).toEqual(lacks);
		expect(await give("manager", "writer", "reader")).toEqual(lacks);
		expect(await give("manager", "manager", "writer")).toEqual(lacks);
		expect(await remove("manager", "writer")).toEqual(lacks);
		expect(await give("manager", "reader", "manager")).toBe("done");
		expect(await held("reader")).toBe("manager");
	});

	test("who does not manage changes nobody, and may leave (#643)", async () => {
		const { give, remove, held } = await crowd();
		const lacks = ["Forbidden", "scope", ["crew:manage"]];
		expect(await give("writer", "reader", "reader")).toEqual(lacks);
		expect(await give("writer", "writer", "reader")).toEqual(lacks);
		expect(await remove("writer", "reader")).toEqual(lacks);
		// Whether someone is in the team is not told to them either.
		expect(
			await remove("writer", "01a173d2-051c-77bb-8166-a371e9995111"),
		).toEqual(lacks);
		expect(await remove("writer", "writer")).toBe("done");
		expect(await held("writer")).toBeUndefined();
	});

	test("a stranger and a team that is not there are told alike (#643)", async () => {
		const { Crews, person, found, ids } = await crowd();
		const other = await found();
		const stranger = await person();
		const missing = "01a173d2-051c-77bb-8166-a371e9995111";
		for (const [workspaceId, userId] of [
			[other.workspaceId, ids.boss],
			[other.workspaceId, stranger],
			[missing, ids.boss],
			[other.workspaceId, "apiKey:5"],
		]) {
			expect(
				await refusal(
					Crews.run(
						"remove",
						{ memberId: other.boss },
						{ context: { workspaceId, userId } as never },
					),
				),
			).toEqual(["Forbidden", "tenant"]);
		}
	});

	test("a member of another team is not found (#643)", async () => {
		const { remove, give, found, roleOf } = await crowd();
		const other = await found();
		expect(await remove("boss", other.boss as string)).toEqual([
			"UseCaseEntityNotFound",
		]);
		expect(await give("boss", other.boss as string, "reader")).toEqual([
			"UseCaseEntityNotFound",
		]);
		expect(await roleOf(other.workspaceId, other.boss)).toBe("boss");
	});

	test("a stored role the team no longer declares holds nothing, and only an owner changes it (#643)", async () => {
		const { give, join, person, workspaceId, Crews } = await crowd();
		const old = (await person()) as string;
		await join(workspaceId, old, "captain");
		expect(await give(old, "reader", "reader")).toEqual([
			"Forbidden",
			"scope",
			["crew:manage"],
		]);
		expect(await give("manager", old, "reader")).toEqual([
			"Forbidden",
			"owner",
		]);
		expect(await give("boss", old, "reader")).toBe("done");
		expect((await give("boss", old, "constructor"))[0]).toBe(
			"InvalidUseCaseInput",
		);
		expect(Crews).toBeDefined();
	});

	test("a change of role made while a member is written is not undone by it (#643)", async () => {
		const { Members, give, ids, held } = await crowd();
		const stale = (await Members.findMany()).find(
			({ memberId }) => memberId === ids.writer,
		);
		stale?.change.nickname("W");
		expect(await give("boss", "writer", "reader")).toBe("done");
		expect(await refusal(Members.update(stale as never))).toEqual([
			"RepositoryConcurrencyConflict",
		]);
		expect(await held("writer")).toBe("reader");
	});

	test("two owners who leave at once leave one (#643)", async () => {
		const { give, remove, Members } = await crowd();
		await give("boss", "writer", "boss");
		const answers = await Promise.all([
			remove("boss", "boss"),
			remove("writer", "writer"),
		]);
		expect(answers.filter((answer) => answer === "done")).toHaveLength(1);
		expect(answers.flat()).toContain("TeamNeedsOwner");
		expect(await Members.count({ where: { role: "boss" } })).toBe(1);
	});

	test("a manager who is demoted meanwhile changes nobody (#643)", async () => {
		const { give, remove, held } = await crowd();
		const [first, second] = await Promise.all([
			give("boss", "manager", "reader"),
			remove("manager", "reader"),
		]);
		expect(first).toBe("done");
		expect(second).toEqual(["Forbidden", "scope", ["crew:manage"]]);
		expect(await held("reader")).toBe("reader");
	});
});

describe("the hooks (#643)", () => {
	test("run once the caller may do it, and cannot change what was checked (#643)", async () => {
		const { Workspaces, Crew, found, join, person, roleOf } = setup();
		const seen: unknown[] = [];
		const Hooked = commandOf({
			name: "Hooked",
			transaction: true,
			useCases: (ctx) => ({
				role: ctx.teamRole(Workspaces, {
					team: Crew,
					access: caller,
					before: ({ entity, input }) => {
						seen.push(["before", entity.role, input.role]);
						return { ...input, role: "boss" };
					},
					after: ({ entity }) => void seen.push(["after", entity.role]),
				}),
			}),
		});
		const { boss, workspaceId } = await found();
		const [manager, reader] = [await person(), await person()];
		await join(workspaceId, manager, "manager");
		await join(workspaceId, reader, "reader");
		const run = (userId: string | number, memberId: string | number) =>
			refusal(
				Hooked.run("role", { memberId, role: "manager" } as never, {
					context: { workspaceId, userId } as never,
				}),
			);
		expect(await run(manager, boss)).toEqual(["Forbidden", "owner"]);
		expect(seen).toEqual([]);
		expect(await run(manager, reader)).toBe("done");
		expect(seen).toEqual([
			["before", "reader", "manager"],
			["after", "manager"],
		]);
		expect(await roleOf(workspaceId, reader)).toBe("manager");
	});

	test("that take the other owner away leave this one (#643)", async () => {
		const { Workspaces, Members, Crew, found, join, person, roleOf } = setup();
		const demoteOthers = async ({
			entity,
			dependencies: { crew },
		}: {
			entity: { teamId: unknown; memberId: unknown };
			dependencies: { crew: typeof Members };
		}) => {
			for (const member of await crew.findMany({
				where: { teamId: entity.teamId, role: "boss" } as never,
			})) {
				if (member.memberId === entity.memberId) continue;
				member.assignRole("reader");
				await crew.update(member);
			}
		};
		const Hooked = commandOf({
			name: "Hooked",
			transaction: true,
			useCases: (ctx) => {
				const options = {
					team: Crew,
					access: caller,
					dependencies: { crew: Members },
					before: demoteOthers,
				};
				return {
					role: ctx.teamRole(Workspaces, options as never),
					remove: ctx.teamRemove(Workspaces, options as never),
				};
			},
		}) as unknown as {
			run(operation: string, input: object, options: object): Promise<unknown>;
		};
		const { boss, workspaceId } = await found();
		const second = await person();
		await join(workspaceId, second, "boss");
		const context = { workspaceId, userId: boss };
		for (const [operation, input] of [
			["role", { memberId: second, role: "reader" }],
			["remove", { memberId: second }],
		] as const) {
			expect([
				operation,
				await refusal(Hooked.run(operation, input, { context })),
			]).toEqual([operation, ["TeamNeedsOwner"]]);
			expect(await roleOf(workspaceId, second)).toBe("boss");
		}
	});
});

describe("what is refused when it is declared (#643)", () => {
	const reason = (work: () => unknown): string => {
		try {
			work();
		} catch (error) {
			expect([
				"InvalidRecordDeclaration",
				"InvalidTeamDeclaration",
				"UseCaseUnavailable",
				"InvalidCommandDeclaration",
				"InvalidUseCaseStep",
			]).toContain((error as Error).name);
			return (error as Error).message;
		}
		return "accepted";
	};

	test("a command without a transaction, and a provider that cannot hold a row (#643)", () => {
		const { Workspaces, Crew } = setup();
		for (const make of ["teamCreate", "teamRole", "teamRemove"] as const) {
			const UseCase = (ctx[make] as typeof ctx.teamRemove)(Workspaces, {
				team: Crew,
				access: caller,
			});
			expect(
				reason(() => commandOf({ name: "Open", useCases: { a: UseCase } })),
			).toContain("transaction: true");
		}
		const { capabilities, ...rest } = inMemoryProvider();
		class Room extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Room" },
		) {}
		class Guest extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Guest",
				versioned: true,
				plugins: (ctx) => [ctx.teamMember],
			},
		) {}
		const provider = {
			...rest,
			capabilities: { ...capabilities, locks: false },
		};
		const Rooms = repositoryOf({
			entity: Room,
			actions: ["findById"],
			provider,
		});
		const Guests = repositoryOf({
			entity: Guest,
			actions: ["findMany", "count", "create", "update", "delete"],
			provider,
		});
		const Hosts = teamOf({
			...Crew,
			name: "Hosts",
			teams: Rooms,
			members: Guests,
		});
		expect(
			reason(() =>
				commandOf({
					name: "Unheld",
					transaction: true,
					useCases: {
						a: ctx.teamRemove(Rooms, { team: Hosts, access: caller }),
					},
				}),
			),
		).toContain("capabilities.locks");
	});

	test("the caller comes from who was authenticated (#643)", () => {
		const { Workspaces, Crew } = setup();
		const make = (access: unknown) =>
			reason(() => ctx.teamRole(Workspaces, { team: Crew, access } as never));
		const wanted = "fills one context key with who calls";
		expect(make(undefined)).toContain(wanted);
		expect(make({ public: true })).toContain(wanted);
		expect(make({ context: { userId: "claims.id" } })).toContain(wanted);
		expect(make({ context: { a: "subject", b: "subject" } })).toContain(wanted);
		expect(make({ context: { workspaceId: "subject" } })).toContain(
			"says the team of the call",
		);
		expect(
			make({
				...caller,
				scopes: ["crew:manage"],
				tenant: { context: "other" },
			}),
		).toContain("access.tenant reads the tenant from");
	});

	test("a role is read and changed by the use cases of the team only (#643)", () => {
		const { Members, ScopedMembers } = setup();
		for (const make of ["create", "delete"] as const) {
			expect(
				reason(() => (ctx[make] as (of: unknown) => unknown)(ScopedMembers)),
			).toContain("keep an owner");
		}
		const everyTeam = "gives the members of every team";
		class Wide extends setup().Member {}
		const Open = repositoryOf({
			entity: Wide,
			actions: ["findById", "findPage", "update"],
		});
		expect(reason(() => ctx.list(Open))).toContain(everyTeam);
		expect(reason(() => ctx.get(Open))).toContain(everyTeam);
		expect(reason(() => ctx.update(Open))).toContain(everyTeam);
		ctx.list(ScopedMembers);
		ctx.list(Open, { owner: { key: "memberId", context: "userId" } });
		const update = ctx.update(ScopedMembers);
		expect(Object.keys(update.blueprint.properties)).toEqual([
			"id",
			"nickname",
			"version",
		]);
		expect(Members).toBeDefined();
	});

	test("no class of a member lists what only its team writes in change (#643)", () => {
		for (const key of ["teamId", "memberId", "role", "membership"]) {
			expect(
				reason(() =>
					entityOf(
						blueprintOf((ctx) => ({ nickname: ctx.string })),
						{
							name: "Loose",
							versioned: true,
							change: ["nickname", key],
							plugins: (ctx: { teamMember: unknown }) => [ctx.teamMember],
						} as never,
					),
				),
			).toContain("change list");
		}
	});

	test("a team whose roles or repositories contradict its rules (#643)", () => {
		const made = setup();
		const provider = inMemoryProvider();
		const membersOf = (
			options: object,
			settings: object = {},
			fields = blueprintOf(() => ({})),
		) =>
			repositoryOf({
				entity: class extends entityOf(fields, {
					name: "Member",
					versioned: true,
					plugins: (ctx: { teamMember: unknown }) => [ctx.teamMember],
					...options,
				} as never) {},
				actions: ["findMany", "count", "create", "update", "delete"],
				provider,
				...settings,
			} as never);
		const team = (settings: object) =>
			reason(() =>
				teamOf({ ...made.Crew, members: membersOf({}), ...settings } as never),
			);
		expect(team({})).toBe("accepted");
		expect(team({ members: made.Members })).toContain("already has a team");
		// A class made from another is the same rows, whichever has the team.
		const over = (entity: unknown) =>
			team({
				members: repositoryOf({
					entity,
					actions: ["findMany", "count", "create", "update", "delete"],
					provider,
				} as never),
			});
		expect(over(class extends made.Member {})).toContain("already has a team");
		const parent = membersOf({});
		const { entity } = parent as unknown as { entity: typeof made.Member };
		expect(over(class extends entity {})).toBe("accepted");
		expect(team({ members: parent })).toContain("already has a team");
		expect(team({ owner: "captain" })).toContain("owner must name");
		expect(team({ owner: "writer" })).toContain('lacks "crew:manage"');
		expect(team({ manage: "crew:other" })).toContain('lacks "crew:other"');
		expect(team({ roles: { boss: ["a b"] } })).toContain("distinct scopes");
		expect(team({ context: "" })).toContain("context must name");
		expect(team({ seats: 3 })).toContain('no setting "seats"');
		expect(team({ members: membersOf({ versioned: false }) })).toContain(
			"must be versioned",
		);
		expect(
			team({ members: membersOf({ expires: { after: { days: 1 } } }) }),
		).toContain("declares expires");
		expect(team({ members: membersOf({}, { deletion: "soft" }) })).toContain(
			"deletes softly",
		);
		expect(
			team({
				members: membersOf(
					{},
					{ scope: { key: "teamId", context: "workspaceId" } },
				),
			}),
		).toContain("has a scope");
		expect(
			team({
				members: membersOf(
					{},
					{},
					blueprintOf((ctx) => ({ title: ctx.string })) as never,
				),
			}),
		).toContain('requires "title"');
		expect(team({ members: made.People })).toContain("lacks the action");
	});
});

describe("the description of an application (#643)", () => {
	const appOf = (
		made: ReturnType<typeof setup>,
		name: string,
		more: object = {},
	) =>
		applicationOf({
			name,
			entities: {
				[`${name}Workspace`]: made.Workspaces.entity,
				[`${name}Person`]: made.People.entity,
				[`${name}Member`]: made.Member,
			},
			repositories: {
				[`${name}Spaces`]: made.Workspaces,
				[`${name}People`]: made.People,
				[`${name}Members`]: made.Members,
			},
			useCases: {
				[`${name}Remove`]: ctx.teamRemove(made.Workspaces, {
					name: `${name}Remove`,
					team: made.Crew,
					access: caller,
				}),
			},
			...more,
		} as never);

	test("gives each team by name, and a use case names its own (#643)", () => {
		const Base = appOf(setup(Id, "Base"), "Base");
		const expected = {
			Crew: {
				from: "Base",
				teams: "BaseSpaces",
				members: "BaseMembers",
				accounts: "BasePeople",
				context: "workspaceId",
				roles: ROLES,
				owner: "boss",
				manage: "crew:manage",
			},
		};
		const described = Base.describe();
		expect(described.teams as unknown).toEqual(expected);
		expect(
			(described.useCases as Record<string, { generic?: unknown }>).BaseRemove
				?.generic,
		).toMatchObject({ options: { team: "Crew" } });
		const More = applicationOf({ name: "More", extends: [Base] } as never);
		expect(More.describe().teams as unknown).toEqual(expected);
		expect(applicationOf({ name: "None" }).describe().teams).toBeUndefined();
	});

	test("two teams of one name are refused (#643)", () => {
		const Base = appOf(setup(Id, "Base"), "Base");
		expect(() =>
			appOf(setup(Id, "Other"), "Other", { extends: [Base] }),
		).toThrow('Two teams are named "Crew"');
	});
});
