import { describe, expect, test } from "bun:test";
import { recordNameOf } from "../../core/record/name";
import { apiKeysOf, teamOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	Key,
	outputOf,
	RepositoryConcurrencyConflict,
	repositoryOf,
	StdUseCases,
} from "../../index";

// What a team keeps when rows outlive what they name: a team or a key that was
// deleted, an entity that was renamed, an id written in another way.

const ctx = StdUseCases.context;
const caller = { context: { userId: "subject" } } as const;
const ROLES = {
	boss: ["entries:read", "entries:write", "crew:manage"],
	reader: ["entries:read"],
} as const;
const UUID = "6f1c2b9e-3d4a-4e8b-9f2a-1c3b5d7e9f0a";
const scoped = { key: "workspaceId", context: "workspaceId" } as const;

function build({
	provider = inMemoryProvider(),
	renamed = false,
	soft = false,
	strict = false,
	byId = false,
}: {
	readonly provider?: ReturnType<typeof inMemoryProvider>;
	readonly renamed?: boolean;
	readonly soft?: boolean;
	readonly strict?: boolean;
	/** Whether the repository of the members has `findById`. */
	readonly byId?: boolean;
} = {}) {
	const named = <const Name extends string>(name: Name) =>
		renamed ? { name: `New${name}`, previousNames: [name] } : { name };
	class Workspace extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ name: "Workspace", id: Key },
	) {}
	class Person extends entityOf(
		blueprintOf((ctx) => ({
			email: ctx.email,
			proven: ctx.optional.email,
		})),
		{ name: "Person", id: Key, unique: ["email"], sensitive: ["proven"] },
	) {}
	class Member extends entityOf(
		blueprintOf(() => ({})),
		{
			...named("Member"),
			versioned: true,
			plugins: (ctx) => [ctx.teamMember],
		},
	) {}
	class Invitation extends entityOf(
		blueprintOf(() => ({})),
		{
			...named("Invitation"),
			versioned: true,
			plugins: (ctx) => [ctx.teamInvitation],
		},
	) {}
	class Token extends entityOf(
		blueprintOf((ctx) => ({ workspaceId: ctx.string })),
		{ ...named("Token"), versioned: true, plugins: (ctx) => [ctx.apiKey] },
	) {}
	const Workspaces = repositoryOf({
		entity: Workspace,
		actions: ["findById", "findMany", "create", "delete"],
		...(soft ? { deletion: "soft" as const } : {}),
	});
	const People = repositoryOf({
		entity: Person,
		actions: ["findById", "create", "delete"],
	});
	const Members = repositoryOf({
		entity: Member,
		actions: [
			"findMany",
			"count",
			"create",
			"update",
			"delete",
			...(byId ? (["findById"] as const) : []),
		],
		...(strict
			? { scans: "reject" as const, indexes: { byTeam: { where: ["teamId"] } } }
			: {}),
	});
	const Invitations = repositoryOf({
		entity: Invitation,
		actions: [
			"findById",
			"findMany",
			"findCursor",
			"create",
			"update",
			"delete",
			"count",
		],
		...(strict
			? {
					scans: "reject" as const,
					indexes: {
						byEmail: { where: ["email"], orderBy: "expiresAt" },
						byTeam: { where: ["teamId"] },
					},
				}
			: {}),
	});
	const Tokens = repositoryOf({
		entity: Token,
		actions: ["findById", "findMany", "create", "update"],
		scope: scoped,
	});
	const AllTokens = repositoryOf({ entity: Token, actions: ["findById"] });
	const SoftTokens = repositoryOf({
		entity: Token,
		actions: ["delete", "restore"],
		deletion: "soft",
	});
	const Crew = teamOf({
		name: "Crew",
		teams: Workspaces,
		members: Members,
		accounts: People,
		invitations: Invitations,
		verified: "proven",
		keys: Tokens,
		context: "workspaceId",
		roles: ROLES,
		owner: "boss",
		manage: "crew:manage",
	});
	const options = { team: Crew, access: caller } as const;
	const Crews = commandOf({
		name: "Crews",
		transaction: true,
		useCases: (ctx) => ({
			create: ctx.teamCreate(Workspaces, options),
			role: ctx.teamRole(Workspaces, options),
			remove: ctx.teamRemove(Workspaces, options),
			mine: ctx.teamInvitations(Workspaces, options),
			key: ctx.apiKeyCreate(Tokens, {
				...options,
				scopes: ["entries:read", "entries:write"],
			}),
		}),
	});
	const App = applicationOf({
		name: "teams",
		provider,
		entities: {
			Workspace,
			Person,
			[recordNameOf(Member)]: Member,
			[recordNameOf(Invitation)]: Invitation,
			[recordNameOf(Token)]: Token,
		} as never,
		repositories: {
			Workspaces,
			People,
			Members,
			Invitations,
			Tokens,
			AllTokens,
			SoftTokens,
		},
		commands: { Crews },
		outputs: { Api: outputOf({ name: "Api", commands: [Crews] }) },
	});
	const R = App.repositories;
	const person = async (id: string) => {
		const email = `${id}@example.com`;
		return (await R.People.create({ id, email, proven: email })).id;
	};
	const open = (userId: string, id: string) =>
		App.commands.Crews.run(
			"create",
			{ id, title: id },
			{ context: { userId } },
		);
	const makeKey = async (userId: string, workspaceId: string) => {
		const operation = App.outputs.Api.operations.find(
			({ name }) => name === "key",
		);
		return (await operation?.invoke({ scopes: ["entries:write"] }, {
			context: { workspaceId },
			principal: { subject: userId, scopes: [] },
		} as never)) as {
			readonly key: string;
			readonly item: { readonly id: string };
		};
	};
	const invited = (teamId: string, email: string, days = 7) =>
		R.Invitations.create({
			teamId,
			email,
			role: "reader",
			invitedBy: "ana",
			expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
		});
	const verify = (key: string) =>
		apiKeysOf({ repository: R.AllTokens, tenant: "workspaceId" }).verify(key);
	return {
		App,
		R,
		run: App.commands.Crews.run,
		person,
		open,
		makeKey,
		invited,
		verify,
	};
}

const nameOf = (work: Promise<unknown>): Promise<string> =>
	work.then(
		() => "done",
		(error: { readonly name?: string }) => String(error.name),
	);

describe("a team whose id was used before", () => {
	test("SEC-90: an id that still has members is taken", async () => {
		const { R, open, person } = build();
		const ana = await person("ana");
		await open(ana, "acme");
		await R.Workspaces.delete("acme");
		const bia = await person("bia");
		expect(await nameOf(open(bia, "acme"))).toBe("RepositoryUniqueViolation");
		// Nothing of it stays: the call is one transaction.
		expect(await R.Workspaces.findById("acme")).toBeUndefined();
		expect(await nameOf(open(bia, "other"))).toBe("done");
	});

	test("SEC-90: so is one that has only invitations, or only keys", async () => {
		for (const left of ["invitation", "key"]) {
			const { R, open, person, invited, makeKey } = build();
			const ana = await person("ana");
			await open(ana, "acme");
			if (left === "key") await makeKey(ana, "acme");
			else await invited("acme", "guest@example.com");
			await R.Workspaces.delete("acme");
			for (const member of await R.Members.findMany({})) {
				await R.Members.delete(member);
			}
			expect(await nameOf(open(ana, "acme"))).toBe("RepositoryUniqueViolation");
		}
	});

	test("SEC-92: an id its rows would keep in another way is refused", async () => {
		const { open, person, run } = build();
		const ana = await person("ana");
		const eve = await person("eve");
		await open(ana, UUID);
		expect(await nameOf(open(eve, UUID.toUpperCase()))).toBe(
			"InvalidUseCaseInput",
		);
		expect(
			await nameOf(
				run(
					"remove",
					{ memberId: ana },
					{ context: { userId: ana, workspaceId: UUID.toUpperCase() } },
				),
			),
		).toBe("Forbidden");
	});

	test("SEC-92: an account is not the one whose id differs in its case", async () => {
		const { R, open, person, makeKey } = build();
		await person(UUID);
		const other = UUID.toUpperCase();
		await R.People.create({ id: other, email: "other@example.com" });
		await open(UUID, "acme");
		expect(await nameOf(makeKey(other, "acme"))).toBe("Forbidden");
		expect(await nameOf(open(other, "second"))).toBe("Forbidden");
	});
});

describe("the keys of a team that were deleted", () => {
	test("SEC-91: restore is refused over an API key", () => {
		class Token extends entityOf(
			blueprintOf((ctx) => ({ workspaceId: ctx.string })),
			{ name: "Token", versioned: true, plugins: (ctx) => [ctx.apiKey] },
		) {}
		const Tokens = repositoryOf({
			entity: Token,
			actions: ["restore", "exists"],
			deletion: "soft",
			scope: scoped,
		});
		expect(() => ctx.restore(Tokens)).toThrow();
	});

	test("SEC-91: one never keeps its maker in the team", async () => {
		for (const change of ["remove", "role"] as const) {
			const { R, open, person, makeKey, run, verify } = build();
			const ana = await person("ana");
			const eve = await person("eve");
			await open(ana, "acme");
			await R.Members.create({ teamId: "acme", memberId: eve, role: "boss" });
			const { key, item } = await makeKey(eve, "acme");
			const { key: kept } = await makeKey(eve, "acme");
			await R.SoftTokens.delete(item.id);
			const context = { userId: ana, workspaceId: "acme" };
			const done =
				change === "remove"
					? run("remove", { memberId: eve }, { context })
					: run("role", { memberId: eve, role: "reader" }, { context });
			expect(await nameOf(done)).toBe("done");
			expect(await nameOf(verify(key))).toBe("Unauthenticated");
			expect(await nameOf(verify(kept))).toBe("Unauthenticated");
		}
	});

	test("a deleted account makes no key", async () => {
		const { R, open, person, makeKey } = build();
		const ana = await person("ana");
		await open(ana, "acme");
		await R.People.delete(ana);
		expect(await nameOf(makeKey(ana, "acme"))).toBe("Forbidden");
	});
});

describe("the invitations of a person", () => {
	/** The teams of every page, and how many pages there were. */
	const walk = async (run: ReturnType<typeof build>["run"], limit?: number) => {
		const teams: unknown[] = [];
		let pages = 0;
		for (let after: string | undefined; ; ) {
			const page = await run(
				"mine",
				{ ...(limit ? { limit } : {}), ...(after ? { after } : {}) },
				{ context: { userId: "guest" } },
			);
			pages++;
			teams.push(...page.items.map(({ teamId }) => teamId));
			after = page.next;
			if (after === undefined) return { teams, pages };
		}
	};
	const noise = async (
		{ R, invited }: ReturnType<typeof build>,
		days: number,
		drop = false,
	) => {
		for (let index = 0; index < 60; index++) {
			const id = `w${index}`;
			await R.Workspaces.create({ id, title: "w" });
			await invited(id, "guest@example.com", days);
			if (drop) await R.Workspaces.delete(id);
		}
	};

	test("SEC-93: newer ones never hide an older one from who reads on", async () => {
		const app = build();
		const ana = await app.person("ana");
		await app.person("guest");
		await app.open(ana, "acme");
		await app.invited("acme", "guest@example.com", 1);
		await noise(app, 2);
		const { teams, pages } = await walk(app.run);
		expect(new Set(teams).size).toBe(61);
		expect(teams).toHaveLength(61);
		expect(teams.at(-1)).toBe("acme");
		expect(pages).toBe(4);
	});

	test("SEC-93: nor do those that expired, which end the reading", async () => {
		const app = build();
		const ana = await app.person("ana");
		await app.person("guest");
		await app.open(ana, "acme");
		await noise(app, -1);
		await app.invited("acme", "guest@example.com", 1);
		expect(await walk(app.run, 5)).toEqual({ teams: ["acme"], pages: 1 });
	});

	test("SEC-93: those of deleted teams are left out, and the pages go on", async () => {
		for (const soft of [false, true]) {
			const app = build({ soft });
			const ana = await app.person("ana");
			await app.person("guest");
			await app.open(ana, "acme");
			await app.invited("acme", "guest@example.com", 1);
			await noise(app, 2, true);
			expect(await walk(app.run, 30)).toEqual({ teams: ["acme"], pages: 3 });
		}
	});
});

describe("a team over repositories that refuse scans", () => {
	test("the documented indexes serve every read of its use cases (#643)", async () => {
		const app = build({ strict: true });
		const ana = await app.person("ana");
		const eve = await app.person("eve");
		await app.open(ana, "acme");
		await app.R.Members.create({ teamId: "acme", memberId: eve, role: "boss" });
		await app.invited("acme", "eve@example.com");
		const context = { userId: ana, workspaceId: "acme" };
		const mine = await app.run("mine", {}, { context: { userId: eve } });
		expect(mine.items).toHaveLength(1);
		await app.run("role", { memberId: eve, role: "reader" }, { context });
		await app.run("remove", { memberId: eve }, { context });
		expect(await app.R.Invitations.count({ where: { teamId: "acme" } })).toBe(
			0,
		);
	});
});

describe("rows that say what someone may do, renamed", () => {
	test("SEC-94: they move only when nothing of them stays", async () => {
		const provider = inMemoryProvider();
		const before = build({ provider });
		const ana = await before.person("ana");
		const eve = await before.person("eve");
		await before.open(ana, "acme");
		await before.R.Members.create({
			teamId: "acme",
			memberId: eve,
			role: "reader",
		});
		await before.invited("acme", "guest@example.com");
		await before.makeKey(ana, "acme");

		const after = build({ provider, renamed: true });
		expect(await nameOf(after.App.migrate({ mode: "apply" }))).toBe(
			"InvalidSchemaMigration",
		);
		expect(await after.R.Members.count({})).toBe(0);
		const { entities } = await after.App.migrate({ mode: "check" });
		for (const name of ["NewMember", "NewInvitation", "NewToken"]) {
			expect(entities[name]?.notes?.join()).toContain("destructive: true");
		}
		expect(entities.Workspace?.notes).toBeUndefined();

		await after.App.migrate({ mode: "apply", destructive: true });
		await after.run(
			"remove",
			{ memberId: eve },
			{ context: { userId: ana, workspaceId: "acme" } },
		);
		await after.App.migrate({ mode: "apply" });
		expect(
			(await after.R.Members.findMany({})).map(({ memberId }) => memberId),
		).toEqual([ana]);
	});
});

describe("a store that cannot read the previous name at first", () => {
	test("SEC-94: it is asked again before a row is moved", async () => {
		const inner = inMemoryProvider();
		const before = build({ provider: inner });
		const ana = await before.person("ana");
		await before.open(ana, "acme");
		let ready = false;
		const provider = new Proxy(inner, {
			get(target, key) {
				if (key === "migrate") {
					return async () => {
						ready = true;
					};
				}
				const value = Reflect.get(target, key, target);
				if (key !== "findMany") return value;
				return async (context: { readonly name: string }, query: unknown) => {
					if (!ready && context.name === "MemberRepository") {
						throw new Error("no such table");
					}
					return value.call(target, context, query);
				};
			},
		});
		const after = build({ provider, renamed: true });
		expect(
			await nameOf(
				after.App.migrate({ mode: "apply", entities: ["NewMember"] }),
			),
		).toBe("InvalidSchemaMigration");
		expect(await after.R.Members.count({})).toBe(0);
	});
});

describe("an entity that holds a member or an invitation", () => {
	test("SEC-95: its relations name the repository of one team", () => {
		for (const plugin of ["teamMember", "teamInvitation"] as const) {
			class Row extends entityOf(
				blueprintOf(() => ({})),
				{ name: "Row", versioned: true, plugins: (ctx) => [ctx[plugin]] },
			) {}
			class Task extends entityOf(
				blueprintOf((ctx) => ({ workspaceId: ctx.string, about: Row })),
				{ name: "Task" },
			) {}
			class Step extends entityOf(
				blueprintOf((ctx) => ({ workspaceId: ctx.string, task: Task })),
				{ name: "Step" },
			) {}
			const Rows = repositoryOf({ entity: Row, actions: ["findById"] });
			const OfTeam = repositoryOf({
				entity: Row,
				actions: ["findById"],
				scope: { key: "teamId", context: "workspaceId" },
			});
			const tasksOver = (relation: typeof Rows | typeof OfTeam) =>
				repositoryOf({
					entity: Task,
					actions: ["findById", "create"],
					relations: [relation as typeof Rows],
					scope: scoped,
				});
			const stepsOver = (relation: typeof Rows | typeof OfTeam) =>
				repositoryOf({
					entity: Step,
					actions: ["findById"],
					relations: [tasksOver(relation)],
					scope: scoped,
				});
			expect(() => ctx.create(tasksOver(Rows))).toThrow();
			expect(() => ctx.get(stepsOver(Rows))).toThrow();
			expect(() => ctx.create(tasksOver(OfTeam))).not.toThrow();
			expect(() => ctx.get(stepsOver(OfTeam))).not.toThrow();
		}
	});
});

describe("SEC-100: a member whose row other calls write", () => {
	type Provider = ReturnType<typeof inMemoryProvider>;
	/**
	 * A store where another call writes the member before each write of the
	 * team, unless `free` says it does not.
	 */
	const contended = (
		free: (state: {
			readonly held: boolean;
			readonly writes: number;
		}) => boolean,
		/** Whether the other call gives the member the same role. */
		alike = false,
	) => {
		const base = inMemoryProvider();
		const state = { held: false, writes: 0, armed: false };
		const watch = (inner: Provider): Provider => ({
			...inner,
			findOne: async (context, query) => {
				if (context.name === "MemberRepository" && query?.lock)
					state.held = true;
				return inner.findOne(context, query);
			},
			update: async (context, data, ...rest) => {
				if (state.armed && context.name === "MemberRepository") {
					state.writes += 1;
					if (!free(state)) {
						if (alike) await inner.update(context, data, ...rest);
						throw new RepositoryConcurrencyConflict({
							source: "Member",
							details: { id: String(data.id), expected: 1 },
						});
					}
				}
				return inner.update(context, data, ...rest);
			},
		});
		const provider = {
			...base,
			transaction: (run: (inner: Provider) => Promise<unknown>) =>
				base.transaction?.((inner) => run(watch(inner as Provider))),
		} as Provider;
		return { provider, state };
	};
	const demoted = async (
		store: ReturnType<typeof contended>,
		byId: boolean,
	) => {
		const app = build({ provider: store.provider, byId });
		const [ana, eve] = [await app.person("ana"), await app.person("eve")];
		await app.open(ana, "acme");
		await app.R.Members.create({ teamId: "acme", memberId: eve, role: "boss" });
		store.state.armed = true;
		const answer = await nameOf(
			app.run(
				"role",
				{ memberId: eve, role: "reader" },
				{ context: { userId: ana, workspaceId: "acme" } },
			),
		);
		const [member] = await app.R.Members.findMany({
			where: { memberId: eve },
		});
		return [answer, member?.role];
	};

	test("SEC-100: the row is held for the second write, where it can be", async () => {
		const store = contended(({ held }) => held);
		expect(await demoted(store, true)).toEqual(["done", "reader"]);
		expect(store.state.writes).toBe(2);
	});

	test("SEC-100: elsewhere the role is given over many writes", async () => {
		const store = contended(({ writes }) => writes > 20);
		expect(await demoted(store, false)).toEqual(["done", "reader"]);
		expect(store.state.held).toBe(false);
	});

	test("SEC-100: a role that is no longer the one that was checked is not replaced", async () => {
		for (const byId of [true, false]) {
			const store = contended(({ writes }) => writes > 1, true);
			expect(await demoted(store, byId)).toEqual([
				"RepositoryConcurrencyConflict",
				"boss",
			]);
			expect(store.state.writes).toBe(1);
		}
	});
});
