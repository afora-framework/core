import { describe, expect, test } from "bun:test";
import { Delivery, deliveriesOf, teamOf } from "../../experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	entityOf,
	exceptionOf,
	inMemoryProvider,
	Key,
	outputOf,
	repositoryOf,
	StdUseCases,
	serviceOf,
	Url,
} from "../../index";

// #643: who is invited to a team, by whom, and who may accept. Each way to get
// into a team one was not invited to has its own test.

const ctx = StdUseCases.context;
const caller = { context: { userId: "subject" } } as const;
const ROLES = {
	boss: ["entries:read", "entries:write", "crew:manage"],
	manager: ["entries:read", "crew:manage"],
	writer: ["entries:read", "entries:write"],
	reader: ["entries:read"],
} as const;
type Role = keyof typeof ROLES;
interface Message {
	readonly to: string;
	readonly subject: string;
	readonly text: string;
}
const Mail = serviceOf<{ send(message: Message): Promise<unknown> }>("mail");
const HOUR = 60 * 60 * 1000;

const AlreadyInvited = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "AlreadyInvited",
	message: "This email has an open invitation.",
});

/** The declarations, of entities of their own: each has one team. */
function declare({ verified = true }: { readonly verified?: boolean } = {}) {
	class Workspace extends entityOf(
		blueprintOf((ctx) => ({
			title: ctx.string,
			plan: ctx.string,
			site: ctx.optional.url,
			page: ctx.optionalOf(Url.with({ hosts: "public" })),
		})),
		{ name: "Workspace", sensitive: ["plan"] },
	) {}
	class Person extends entityOf(
		blueprintOf((ctx) => ({
			email: ctx.email,
			provenEmail: ctx.optional.email,
		})),
		{ name: "Person", unique: ["email"], sensitive: ["provenEmail"] },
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
		actions: ["findById", "findMany", "create", "delete"],
	});
	const People = repositoryOf({
		entity: Person,
		actions: ["findById", "create", "delete"],
	});
	const Members = repositoryOf({
		entity: Member,
		actions: ["findMany", "count", "create", "update", "delete"],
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
		],
	});
	const TeamInvitations = repositoryOf({
		entity: Invitation,
		actions: ["findById", "findMany", "findPage", "create", "update", "delete"],
		scope: { key: "teamId", context: "workspaceId" },
	});
	const settings = {
		name: "Crew",
		teams: Workspaces,
		members: Members,
		accounts: People,
		invitations: Invitations,
		context: "workspaceId",
		roles: ROLES,
		owner: "boss",
		manage: "crew:manage",
	} as const;
	const team = () =>
		teamOf({
			...settings,
			verified: (verified ? "provenEmail" : undefined) as "provenEmail",
		});
	return {
		Workspace,
		Person,
		Member,
		Invitation,
		Workspaces,
		People,
		Members,
		Invitations,
		TeamInvitations,
		settings,
		team,
	};
}

interface Hooks {
	readonly beforeJoin?: (
		invitation: {
			readonly teamId: unknown;
			readonly role: string;
			readonly invitedBy: unknown;
		},
		members: {
			findMany(query: object): Promise<readonly object[]>;
			delete(member: never): Promise<unknown>;
		},
	) => unknown;
	readonly send?: () => Promise<void>;
	readonly message?: { readonly subject?: string; readonly text?: string };
	readonly beforeInvite?: boolean;
}

/** An application with a workspace and its owner. */
async function crowd(
	hooks: Hooks = {},
	provider: ReturnType<typeof inMemoryProvider> = inMemoryProvider(),
) {
	const made = declare();
	const Crew = made.team();
	const { Workspaces, TeamInvitations } = made;
	const options = { team: Crew, access: caller } as const;
	const Send = ctx.teamInviteSend(Workspaces, {
		name: "SendInvite",
		team: Crew,
		mail: Mail,
		url: "https://app.example/join",
		...hooks.message,
	});
	const Crews = commandOf({
		name: "Crews",
		transaction: true,
		useCases: (ctx) => ({
			create: ctx.teamCreate(Workspaces, options),
			role: ctx.teamRole(Workspaces, options),
			remove: ctx.teamRemove(Workspaces, options),
			invite: ctx.teamInvite(Workspaces, {
				...options,
				job: "sendInvite",
				dependencies: { sent: TeamInvitations },
				throws: [AlreadyInvited],
				before: async ({ input, dependencies }) => {
					if (!hooks.beforeInvite) return;
					const [open] = await dependencies.sent.findMany({
						where: { email: input.email },
					});
					if (open && new Date(open.expiresAt).getTime() > time.now) {
						throw new AlreadyInvited({ source: "Invite" });
					}
				},
			}),
			mine: ctx.teamInvitations(Workspaces, { ...options, show: ["title"] }),
			join: ctx.teamJoin(Workspaces, {
				...options,
				dependencies: { crew: made.Members },
				before: ({ entity, dependencies }) =>
					hooks.beforeJoin?.(entity, dependencies.crew as never),
			}),
			revoke: ctx.delete(TeamInvitations),
			list: ctx.list(TeamInvitations),
		}),
	});
	const Deliveries = deliveriesOf();
	const outbox: Message[] = [];
	const time = { now: Date.UTC(2026, 11, 22) };
	const App = applicationOf({
		name: "invites",
		provider,
		entities: {
			Workspace: made.Workspace,
			Person: made.Person,
			Member: made.Member,
			Invitation: made.Invitation,
			Delivery,
		},
		repositories: {
			Workspaces,
			People: made.People,
			Members: made.Members,
			Invitations: made.Invitations,
			TeamInvitations,
			Deliveries,
		},
		useCases: { SendInvite: Send },
		commands: { Crews },
		outputs: { Api: outputOf({ name: "Api", commands: [Crews] }) },
		services: {
			mail: () => ({
				send: async (message: Message) => {
					await hooks.send?.();
					outbox.push(message);
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendInvite: { run: Send } },
		runtime: { clock: () => time.now },
	});
	const { People, Members, Invitations } = App.repositories;
	const person = async (name: string, proven = false) => {
		const email = `${name}@example.com`;
		return (
			await People.create({ email, ...(proven ? { provenEmail: email } : {}) })
		).id;
	};
	const run = App.commands.Crews.run;
	const boss = await person("boss");
	const { item } = await run(
		"create",
		{ title: "One", plan: "gold" },
		{ context: { userId: boss } },
	);
	const workspaceId = item.id;
	const joined = async (name: string, role: Role) => {
		const id = await person(name);
		await Members.create({ teamId: workspaceId, memberId: id, role });
		return id;
	};
	const invite = (by: string, name: string, role: Role, at = workspaceId) =>
		run(
			"invite",
			{ email: `${name}@example.com`, role },
			{ context: { userId: by, workspaceId: at } },
		);
	/** Runs the jobs, and gives the token of the last message. */
	const sent = async () => {
		await App.deliveries.drain();
		return outbox.at(-1)?.text.match(/#token=(\S+)/)?.[1] as string;
	};
	const join = (userId: string, input: { token?: string; id?: string }) =>
		run("join", input, { context: { userId } });
	const remove = (by: string, memberId: string) =>
		run("remove", { memberId }, { context: { userId: by, workspaceId } });
	const roleOf = async (memberId: string) =>
		(await Members.findMany({ where: { memberId } }))[0]?.role;
	return {
		App,
		Crew,
		run,
		boss,
		workspaceId,
		person,
		joined,
		invite,
		sent,
		join,
		remove,
		roleOf,
		outbox,
		time,
		Members,
		Invitations,
	};
}

/** The name and the reason of what `work` throws. */
const refusal = async (work: Promise<unknown>) => {
	try {
		await work;
		return "done";
	} catch (error) {
		const { name, details } = error as {
			name: string;
			details?: { reason?: string };
		};
		return details?.reason === undefined ? name : `${name}: ${details.reason}`;
	}
};
const why = (make: () => unknown): string => {
	try {
		make();
		return "nothing thrown";
	} catch (error) {
		return (error as Error).message;
	}
};
const GONE = "UseCaseEntityNotFound";

describe("teamInvite (#643)", () => {
	test("invites an email, and the job sends a link that lets its account in once (#643)", async () => {
		const app = await crowd();
		const { item } = await app.invite(app.boss, "ana", "writer");
		expect(item).toMatchObject({
			teamId: app.workspaceId,
			email: "ana@example.com",
			role: "writer",
			invitedBy: app.boss,
		});
		expect(JSON.stringify(item.toJSON())).not.toContain('"digest"');
		const token = await app.sent();
		expect(app.outbox).toHaveLength(1);
		expect(app.outbox[0]?.to).toBe("ana@example.com");
		const stored = await app.Invitations.findById(item.id);
		expect(stored?.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(token).not.toContain(stored?.digest as string);
		const ana = await app.person("ana");
		const { item: member } = await app.join(ana, { token });
		expect(member).toMatchObject({ memberId: ana, role: "writer" });
		expect(await app.Invitations.findMany({})).toEqual([]);
		expect(await refusal(app.join(ana, { token }))).toBe(GONE);
	});

	test("nobody gives by invitation what they could not give (#643)", async () => {
		const app = await crowd();
		const manager = await app.joined("manager", "manager");
		const writer = await app.joined("writer", "writer");
		const stranger = await app.person("stranger");
		const by = (who: string, role: Role) =>
			refusal(app.invite(who, "ana", role));
		expect(await by(writer, "reader")).toBe("Forbidden: scope");
		expect(await by(stranger, "reader")).toBe("Forbidden: tenant");
		expect(await by("apiKey:1", "reader")).toBe("Forbidden: tenant");
		expect(await by(manager, "writer")).toBe("Forbidden: scope");
		expect(await by(manager, "boss")).toBe("Forbidden: owner");
		expect(await by(manager, "reader")).toBe("done");
		// Nor takes away an invitation they could not have sent.
		expect(await by(app.boss, "boss")).toBe("done");
		expect(await by(manager, "reader")).toBe("Forbidden: owner");
		app.time.now += 8 * 24 * HOUR;
		expect(await by(manager, "reader")).toBe("done");
		expect(await app.Invitations.findMany({})).toHaveLength(1);
	});

	test("inviting again ends the link before, and an expired one does not block (#643)", async () => {
		const app = await crowd();
		await app.invite(app.boss, "ana", "writer");
		const first = await app.sent();
		await app.invite(app.boss, "ana", "reader");
		const second = await app.sent();
		const ana = await app.person("ana");
		expect(await refusal(app.join(ana, { token: first }))).toBe(GONE);
		app.time.now += 7 * 24 * HOUR;
		expect(await refusal(app.join(ana, { token: second }))).toBe(GONE);
		await app.invite(app.boss, "ana", "reader");
		await app.join(ana, { token: await app.sent() });
		expect(await app.roleOf(ana)).toBe("reader");
	});

	test("two invitations of one email at once leave one (#643)", async () => {
		const app = await crowd();
		const answers = await Promise.all(
			(["writer", "reader", "manager"] as const).map((role) =>
				refusal(app.invite(app.boss, "ana", role)),
			),
		);
		expect(answers).toEqual(["done", "done", "done"]);
		expect(await app.Invitations.findMany({})).toHaveLength(1);
		await app.sent();
		expect(app.outbox).toHaveLength(1);
	});

	test("its answer is the same whether the email has an account (#643)", async () => {
		const app = await crowd();
		await app.person("ana");
		const keys = async (name: string) =>
			Object.keys((await app.invite(app.boss, name, "reader")).item.toJSON());
		expect(await keys("ana")).toEqual(await keys("nobody"));
	});
});

describe("the message of an invitation (#643)", () => {
	const message = {
		subject: "{inviter.email} invites you to {team.title}",
		text: "Join {team.title} as {role}, says {inviter.email}: {link}",
	};
	const named = async (title: string) => {
		const app = await crowd({ message });
		const { Workspaces } = app.App.repositories;
		const { item } = await app.run(
			"create",
			{ title, plan: "gold" },
			{ context: { userId: app.boss } },
		);
		expect(await Workspaces.findById(item.id)).toBeDefined();
		await app.run(
			"invite",
			{ email: "ana@example.com", role: "writer" },
			{ context: { userId: app.boss, workspaceId: item.id } },
		);
		await app.App.deliveries.drain();
		return app.outbox[0] as Message;
	};

	test("says the team, the role and who invites (#643)", async () => {
		const { subject, text } = await named("Acme Inc.");
		expect(subject).toBe("boss@example.com invites you to Acme Inc.");
		expect(text).toMatch(
			/^Join Acme Inc\. as writer, says boss@example\.com: https:\/\/app\.example\/join#token=\S+$/,
		);
	});

	test("a value is one line, and never a link nor a placeholder (#643)", async () => {
		for (const [title, shown] of [
			["A\r\nBcc: eve@evil.com", "A Bcc: eve at evil. com"],
			["see https://evil.com/x", "see https evil. com/x"],
			["evil\u200b.com \u202egnp", "evil. com gnp"],
			["evil。com／x", "evil。 com／x"],
			["{link} {inviter.email} $& $1", "{link} {inviter. email} $& $1"],
			["x".repeat(500), `${"x".repeat(99)}…`],
		] as const) {
			const { subject, text } = await named(title);
			expect(subject).toBe(`boss@example.com invites you to ${shown}`);
			expect(text.startsWith(`Join ${shown} as writer`)).toBe(true);
			expect(text.match(/#token=/g)).toHaveLength(1);
		}
	});

	test("a key that is not there, sensitive or misspelled is refused (#643)", () => {
		const { Workspaces, team } = declare();
		const Crew = team();
		const send = (given: { subject?: string; text?: string }) => () =>
			ctx.teamInviteSend(Workspaces, {
				name: "Send",
				team: Crew,
				mail: Mail,
				url: "https://app.example/join",
				...given,
			});
		for (const subject of [
			"{link}",
			"{team}",
			"{team.name}",
			"{team.plan}",
			"{team.site}",
			"{team.page}",
			"{inviter.provenEmail}",
			"{sender.email}",
		]) {
			expect(send({ subject })).toThrow();
		}
		expect(send({ text: "{link} {team.plan}" })).toThrow();
		expect(send({ subject: "{team.title} {role} { a } {}" })).not.toThrow();
	});
});

describe("teamInvite with a before of the application (#643)", () => {
	test("refuses a second invitation while the first is open (#643)", async () => {
		const app = await crowd({ beforeInvite: true });
		await app.invite(app.boss, "ana", "writer");
		expect(await refusal(app.invite(app.boss, "ana", "reader"))).toContain(
			"AlreadyInvited",
		);
		expect(await app.Invitations.findMany({})).toHaveLength(1);
		app.time.now += 8 * 24 * HOUR;
		expect(await refusal(app.invite(app.boss, "ana", "reader"))).toBe("done");
	});
});

describe("teamInviteSend (#643)", () => {
	test("is refused outside its job, and sends nothing for what ended (#643)", async () => {
		const app = await crowd();
		const { item } = await app.invite(app.boss, "ana", "writer");
		expect(
			await refusal(
				app.App.useCases.SendInvite.run({ invitationId: item.id } as never),
			),
		).toBe(GONE);
		await app.run(
			"revoke",
			{ id: item.id },
			{ context: { workspaceId: app.workspaceId } },
		);
		await app.sent();
		expect(app.outbox).toEqual([]);
	});

	test("a failure is tried again, tells no secret, and the last link works (#643)", async () => {
		let fails = 1;
		const app = await crowd({
			send: async () => {
				if (fails-- > 0) throw new Error("https://app.example/join#token=x");
			},
		});
		await app.invite(app.boss, "ana", "writer");
		await app.App.deliveries.drain();
		const [row] = await app.App.repositories.Deliveries.findMany({
			where: { queue: "default", status: "pending" },
		});
		expect(JSON.stringify(row)).toContain("TeamInviteNotSent");
		expect(JSON.stringify(row)).not.toContain("#token");
		app.time.now += HOUR;
		const token = await app.sent();
		const ana = await app.person("ana");
		expect(await refusal(app.join(ana, { token }))).toBe("done");
	});
});

describe("teamJoin (#643)", () => {
	test("a link opens for the account of its email only (#643)", async () => {
		const app = await crowd();
		await app.invite(app.boss, "ana", "writer");
		const token = await app.sent();
		const eve = await app.person("eve", true);
		expect(await refusal(app.join(eve, { token }))).toBe(GONE);
		expect(await refusal(app.join("apiKey:1", { token }))).toBe(
			"Forbidden: tenant",
		);
		const ana = await app.person("ana");
		const [id, secret] = token.split(".") as [string, string];
		for (const wrong of [
			{},
			{ token: "" },
			{ token: secret },
			{ token: `${id}.${"A".repeat(43)}` },
			{ token: `%E0%A4%A.${secret}` },
			{ token, id },
		]) {
			expect(await refusal(app.join(ana, wrong))).toBe(GONE);
		}
		expect(await refusal(app.join(ana, { token }))).toBe("done");
	});

	test("without the link, only a proven email accepts, or sees it (#643)", async () => {
		const app = await crowd();
		const { item } = await app.invite(app.boss, "ana", "writer");
		// Someone who signed up with the email of someone else.
		const false_ = await app.person("ana");
		const mine = (userId: string) =>
			app.run("mine", {}, { context: { userId } });
		expect((await mine(false_)).items).toEqual([]);
		expect(await refusal(app.join(false_, { id: item.id }))).toBe(GONE);
		await app.App.repositories.People.delete(
			(await app.App.repositories.People.findById(false_)) as never,
		);
		const ana = await app.person("ana", true);
		const { items } = await mine(ana);
		expect(items).toEqual([
			{
				id: item.id,
				teamId: app.workspaceId,
				role: "writer",
				expiresAt: item.expiresAt,
				team: { title: "One" },
			},
		] as never);
		expect(await refusal(app.join(ana, { id: item.id }))).toBe("done");
		expect((await mine(ana)).items).toEqual([]);
	});

	test("an invitation ends with the power of who sent it (#643)", async () => {
		for (const end of ["demote", "remove"] as const) {
			const app = await crowd();
			const manager = await app.joined("manager", "manager");
			await app.invite(manager, "ana", "reader");
			const token = await app.sent();
			if (end === "remove") await app.remove(app.boss, manager);
			else {
				await app.run(
					"role",
					{ memberId: manager, role: "reader" },
					{ context: { userId: app.boss, workspaceId: app.workspaceId } },
				);
			}
			expect(await app.Invitations.findMany({})).toHaveLength(
				end === "remove" ? 0 : 1,
			);
			const ana = await app.person("ana");
			expect(await refusal(app.join(ana, { token }))).toBe(GONE);
		}
	});

	test("who is removed does not come back by an invitation left open (#643)", async () => {
		const app = await crowd();
		const ana = await app.joined("ana", "writer");
		await app.invite(app.boss, "ana", "writer");
		const token = await app.sent();
		await app.remove(app.boss, ana);
		expect(await refusal(app.join(ana, { token }))).toBe(GONE);
		const gone = await app.joined("bia", "writer");
		await app.App.repositories.People.delete(
			(await app.App.repositories.People.findById(gone)) as never,
		);
		expect(await refusal(app.remove(app.boss, gone))).toBe("done");
	});

	test("a member who accepts keeps the role they have (#643)", async () => {
		const app = await crowd();
		const ana = await app.joined("ana", "writer");
		await app.invite(app.boss, "ana", "boss");
		const { item } = await app.join(ana, { token: await app.sent() });
		expect(item.role).toBe("writer");
		expect(await app.Invitations.findMany({})).toEqual([]);
	});

	test("accepted twice, or revoked at once, it lets one in or nobody (#643)", async () => {
		const app = await crowd();
		const { item } = await app.invite(app.boss, "ana", "writer");
		const token = await app.sent();
		const ana = await app.person("ana");
		const answers = await Promise.all([
			refusal(app.join(ana, { token })),
			refusal(app.join(ana, { token })),
			refusal(
				app.run(
					"revoke",
					{ id: item.id },
					{ context: { workspaceId: app.workspaceId } },
				),
			),
		]);
		expect(answers.filter((answer) => answer === "done")).toHaveLength(1);
		expect(await app.Members.count()).toBeLessThanOrEqual(2);
	});

	test("before gets the invitation, and what it refuses leaves it open (#643)", async () => {
		const seen: unknown[] = [];
		const app = await crowd({
			beforeJoin: ({ teamId, role }) => {
				seen.push([teamId, role]);
				if (seen.length === 1) throw new Error("full");
			},
		});
		await app.invite(app.boss, "ana", "writer");
		const token = await app.sent();
		const ana = await app.person("ana");
		expect(await refusal(app.join(ana, { token }))).not.toBe("done");
		expect(await refusal(app.join(ana, { token }))).toBe("done");
		expect(seen).toEqual([
			[app.workspaceId, "writer"],
			[app.workspaceId, "writer"],
		]);
	});

	test("before may remove who sent it, and it then lets nobody in (#643)", async () => {
		const app = await crowd({
			beforeJoin: async ({ invitedBy }, members) => {
				const [sender] = await members.findMany({
					where: { memberId: String(invitedBy) },
				});
				await members.delete(sender as never);
			},
		});
		const mia = await app.joined("mia", "manager");
		await app.invite(mia, "ana", "reader");
		const token = await app.sent();
		const ana = await app.person("ana");
		expect(await refusal(app.join(ana, { token }))).toBe(
			"UseCaseEntityNotFound",
		);
		expect(await app.roleOf(ana)).toBeUndefined();
		// The refusal undoes what the hook did.
		expect(await app.roleOf(mia)).toBe("manager");
	});

	test("a job sends for one team (#643)", () => {
		const one = declare();
		const Crew = one.team();
		class Guest extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Guest", versioned: true, plugins: (ctx) => [ctx.teamMember] },
		) {}
		class Letter extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Letter",
				versioned: true,
				plugins: (ctx) => [ctx.teamInvitation],
			},
		) {}
		const Guests = repositoryOf({
			entity: Guest,
			actions: ["findMany", "count", "create", "update", "delete"],
		});
		const Letters = repositoryOf({
			entity: Letter,
			actions: [
				"findById",
				"findMany",
				"findCursor",
				"create",
				"update",
				"delete",
			],
		});
		const Other = teamOf({
			...one.settings,
			name: "Other",
			members: Guests,
			invitations: Letters,
		});
		const options = { access: caller } as const;
		const Invite = ctx.teamInvite(one.Workspaces, {
			...options,
			team: Crew,
			job: "sendInvite",
		});
		const sender = (team: typeof Crew | typeof Other) =>
			ctx.teamInviteSend(one.Workspaces, {
				name: "SendInvite",
				team: team as typeof Crew,
				mail: Mail,
				url: "https://app.example/join",
			});
		const Deliveries = deliveriesOf();
		const build = (Send: ReturnType<typeof sender>) =>
			why(() =>
				applicationOf({
					name: "jobs",
					provider: inMemoryProvider(),
					entities: {
						Workspace: one.Workspace,
						Person: one.Person,
						Member: one.Member,
						Invitation: one.Invitation,
						Guest,
						Letter,
						Delivery,
					},
					repositories: {
						Workspaces: one.Workspaces,
						People: one.People,
						Members: one.Members,
						Invitations: one.Invitations,
						Guests,
						Letters,
						Deliveries,
					},
					useCases: { SendInvite: Send },
					commands: {
						Crews: commandOf({
							name: "Crews",
							transaction: true,
							useCases: { invite: Invite },
						}),
					},
					services: { mail: () => ({ send: async () => undefined }) },
					delivery: { repository: Deliveries },
					jobs: { sendInvite: { run: Send } },
				} as never),
			);
		expect(build(sender(Other))).toContain('is of the team "Other"');
		expect(build(sender(Crew))).toBe("nothing thrown");
	});

	test("a stranger does not hold the row of the team (#643)", async () => {
		const locks: unknown[] = [];
		const watched = <Provider extends object>(inner: Provider): Provider =>
			new Proxy(inner, {
				get(target, key) {
					const value = Reflect.get(target, key, target);
					if (typeof value !== "function") return value;
					return (...args: unknown[]) => {
						if (key === "transaction") {
							const [work, ...rest] = args as [(inside: object) => unknown];
							return value.call(
								target,
								(inside: object) => work(watched(inside)),
								...rest,
							);
						}
						if ((args[1] as { lock?: boolean } | undefined)?.lock === true) {
							locks.push(key);
						}
						return value.apply(target, args);
					};
				},
			});
		const provider = watched(inMemoryProvider());
		const app = await crowd({}, provider);
		await app.invite(app.boss, "ana", "writer");
		const token = await app.sent();
		const eve = await app.person("eve");
		const ana = await app.person("ana");
		locks.length = 0;
		await refusal(app.join(eve, { token }));
		expect(locks).toEqual([]);
		await app.join(ana, { token });
		expect(locks).toHaveLength(1);
	});

	test("is served by a post only, with the input in the body (#643)", async () => {
		const app = await crowd();
		const join = app.App.outputs.Api.operations.find(
			({ name }) => name === "join",
		);
		expect(join?.postOnly).toBe(true);
	});

	test("the id of an invitation may be a text with any character (#643)", async () => {
		const made = declare();
		class Named extends entityOf(
			blueprintOf(() => ({})),
			{
				name: "Named",
				id: Key,
				versioned: true,
				plugins: (ctx) => [ctx.teamInvitation],
			},
		) {}
		const Names = repositoryOf({
			entity: Named,
			actions: [
				"findById",
				"findMany",
				"findCursor",
				"create",
				"update",
				"delete",
			],
		});
		// Nothing gives one its id, so it is refused rather than fail on a call.
		expect(
			why(() => teamOf({ ...made.settings, invitations: Names } as never)),
		).toContain('requires "id"');
	});
});

describe("the declaration of invitations (#643)", () => {
	const options = { access: caller } as const;

	test("what cannot hold invitations is refused (#643)", () => {
		const made = declare();
		const { settings, Invitation, TeamInvitations, Members } = made;
		const invitations = (repository: unknown) =>
			why(() => teamOf({ ...settings, invitations: repository } as never));
		expect(invitations(TeamInvitations)).toContain("has a scope");
		expect(
			invitations(repositoryOf({ entity: Invitation, actions: ["create"] })),
		).toContain("lacks the action");
		expect(invitations(Members)).toContain("invitations");
		class Loose extends entityOf(
			blueprintOf(() => ({})),
			{ name: "Loose", plugins: (ctx) => [ctx.teamInvitation] },
		) {}
		expect(
			invitations(
				repositoryOf({
					entity: Loose,
					actions: [
						"findById",
						"findMany",
						"findCursor",
						"create",
						"update",
						"delete",
					],
				}),
			),
		).toContain("versioned");
		expect(
			why(() =>
				teamOf({
					...settings,
					invitations: undefined,
					verified: "provenEmail",
				} as never),
			),
		).toContain("has no invitations");
	});

	test("without verified there is no list, and no id to accept (#643)", () => {
		const made = declare({ verified: false });
		const team = made.team();
		expect(
			why(() => ctx.teamInvitations(made.Workspaces, { ...options, team })),
		).toContain("no verified");
		const Join = ctx.teamJoin(made.Workspaces, { ...options, team });
		expect(Object.keys(Join.blueprint.properties)).toEqual(["token"]);
	});

	test("options that would open a team are refused (#643)", () => {
		const made = declare();
		const team = made.team();
		const { Workspaces, TeamInvitations, Invitations } = made;
		const invite = (more: object) =>
			why(() =>
				ctx.teamInvite(Workspaces, {
					...options,
					team,
					job: "sendInvite",
					...more,
				}),
			);
		expect(invite({})).toBe("nothing thrown");
		expect(invite({ job: "" })).toContain("option job");
		expect(invite({ expiresIn: 60 })).toContain("expiresIn");
		expect(
			why(() =>
				ctx.teamInvitations(Workspaces, {
					...options,
					team,
					show: ["plan"],
				}),
			),
		).toContain('show gives "plan"');
		expect(
			why(() =>
				ctx.teamJoin(Workspaces, {
					team,
					access: { ...caller, tenant: { context: "workspaceId" } },
				} as never),
			),
		).toContain("not in it yet");
		expect(why(() => ctx.create(TeamInvitations))).toContain("teamInvite");
		expect(why(() => ctx.delete(Invitations))).toContain("every team");
		expect(why(() => ctx.create(made.People))).toContain("proven email");
	});
});
