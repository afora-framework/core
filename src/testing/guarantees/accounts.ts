import { applicationOf } from "../../core/application/application";
import { outputOf } from "../../core/output/output";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { teamOf } from "../../core/team/team";
import { serviceOf } from "../../core/use-case/service";
import { commandOf } from "../../std/command";
import { Delivery, deliveriesOf } from "../../std/delivery";
import { StdUseCases } from "../../std/use-cases/index";
import {
	Account,
	Effect,
	Link,
	memberOf,
	Person,
	Session,
	Team,
} from "./entities";
import { clientOf } from "./http";
import {
	holds,
	interrupted,
	meeting,
	refusedOnlyBy,
	same,
	together,
} from "./support";
import type { Guarantee } from "./types";

const SECRET = "AFORA_GUARANTEES_SECRET";
const EMAIL = "ana@example.com";
const REFUSED = 401;

const sessionsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Session, provider, actions: ["create", "count"] });
const effectsOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Effect, provider, actions: ["create", "count"] });

const Mail = serviceOf<{
	send(message: { readonly text: string }): Promise<unknown>;
}>("mail");

/**
 * A process of an application that signs in with a link sent by email.
 * `sessions: false` gives tokens that no session holds.
 */
function doorOf(provider: IRepositoryProvider, sessions = true) {
	const { env } = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process ?? { env: undefined };
	if (env) env[SECRET] ??= "a-secret-that-only-these-checks-use";
	const token = {
		secret: { env: SECRET },
		expiresIn: 60,
		refresh: { expiresIn: 3600 },
	} as const;
	const People = repositoryOf({
		entity: Person,
		actions: ["findById", "findByEmail", "create"],
	});
	const Links = repositoryOf({
		entity: Link,
		actions: ["findByEmail", "findByDigest", "create", "update"],
	});
	const Sessions = repositoryOf({
		entity: Session,
		actions: ["create", "findById", "increment", "delete"],
	});
	const Deliveries = deliveriesOf();
	const Send = StdUseCases.context.emailLinkSend(People, {
		name: "GuaranteeSendLink",
		links: Links,
		mail: Mail,
		url: "https://app.example/enter",
		signUp: true,
	});
	const held = sessions ? { sessions: Sessions } : {};
	const Door = commandOf({
		name: "GuaranteeDoor",
		useCases: (ctx) => ({
			start: ctx.emailLinkStart(People, {
				job: "sendLink",
				route: { method: "post", path: "/link" },
			}),
			finish: ctx.emailLinkFinish(People, {
				links: Links,
				token,
				...held,
				create: {},
				route: { method: "post", path: "/enter" },
			}),
			refresh: ctx.refresh(People, {
				token,
				...held,
				route: { method: "post", path: "/refresh" },
			}),
		}),
	});
	const sent: string[] = [];
	const app = applicationOf({
		name: "guarantee-door",
		provider,
		entities: {
			GuaranteePerson: Person,
			GuaranteeLink: Link,
			GuaranteeSession: Session,
			Delivery,
		},
		repositories: { People, Links, Sessions, Deliveries },
		useCases: { GuaranteeSendLink: Send },
		commands: { GuaranteeDoor: Door },
		outputs: { Api: outputOf({ name: "Api", commands: [Door] }) },
		services: {
			mail: () => ({
				send: async ({ text }: { readonly text: string }) => {
					sent.push(text);
				},
			}),
		},
		delivery: { repository: Deliveries },
		jobs: { sendLink: { run: Send } },
	} as never);
	const post = clientOf(app);
	return {
		/** Asks for a link, and gives what uses it: the token sent, and the cookie. */
		ask: async () => {
			const { cookie } = await post("/link", { email: EMAIL });
			await app.deliveries.drain();
			const token = sent.at(-1)?.match(/#token=([\w-]+)/)?.[1];
			if (!token) throw new Error("No link was sent.");
			return { token, cookie };
		},
		enter: ({ token, cookie }: { token: string; cookie: string }) =>
			post("/enter", { token }, { cookie }),
		refresh: (refreshToken: string) => post("/refresh", { refreshToken }),
	};
}

/** Stores one row for an answer that let the caller in; any answer but that and a 401 stops the check. */
async function record(
	provider: IRepositoryProvider,
	answer: Promise<{ readonly status: number; readonly text: string }>,
) {
	const { status, text } = await answer;
	if (status === REFUSED) return;
	if (status !== 200) throw new Error(`The answer was a ${status}: ${text}`);
	await effectsOf(provider).create({ of: "accepted" });
}

/** A link kept in a row of its own, that is read, then used. */
async function carelessLink(provider: IRepositoryProvider) {
	const Links = repositoryOf({
		entity: Account,
		provider,
		actions: ["create", "findById", "update"],
	});
	const { id } = await Links.create({
		email: EMAIL,
		handle: "unused",
		balance: 0,
		pin: "0",
	});
	return async (
		over: IRepositoryProvider,
		meet: () => Promise<void> = async () => {},
	) => {
		const Over = repositoryOf({
			entity: Account,
			provider: over,
			actions: ["findById", "update"],
		});
		const link = await Over.findById(id);
		await meet();
		if (link?.handle !== "unused") return;
		await sessionsOf(over).create({ subject: id, generation: 0 } as never);
		link.change.handle("used");
		await Over.update(link);
	};
}

function crewOf(provider: IRepositoryProvider) {
	const Teams = repositoryOf({
		entity: Team,
		provider,
		actions: ["create", "findById"],
	});
	const People = repositoryOf({
		entity: Person,
		provider,
		actions: ["create", "findById"],
	});
	const Members = repositoryOf({
		entity: memberOf(),
		provider,
		actions: ["findById", "findMany", "count", "create", "update", "delete"],
	});
	return { Teams, People, Members };
}

export const accountGuarantees: readonly Guarantee[] = [
	{
		id: "single-use-links",
		states: "A sign-in link sent by email is used once.",
		docs: "auth.md#a-link-sent-by-email",
		needs: ["versioning", "atomic"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds: "One link used many times at once opens one session.",
				careless: "reads that the link is unused, opens the session, marks it",
				async run({ provider, callers, careless }) {
					if (careless) {
						const enter = await carelessLink(provider);
						const meet = meeting(callers);
						await together(callers, () => enter(provider, meet));
					} else {
						const link = await doorOf(provider).ask();
						const doors = [doorOf(provider), doorOf(provider)];
						const results = await together(callers, (n) =>
							record(
								provider,
								(doors[n % 2] as (typeof doors)[number]).enter(link),
							),
						);
						refusedOnlyBy(results);
					}
					same("sessions", await sessionsOf(provider).count(), 1);
				},
			},
			{
				id: "stopped-halfway",
				kind: "failure",
				holds:
					"A process that stops once it used the link leaves a link that opens nothing.",
				careless: "opens the session, then marks the link as used",
				async run({ provider, careless }) {
					if (careless) {
						const enter = await carelessLink(provider);
						await interrupted(provider, { at: "after-commit" }, (over) =>
							enter(over),
						);
						await enter(provider);
					} else {
						const link = await doorOf(provider).ask();
						await interrupted(
							provider,
							{
								at: "after-commit",
								on: ({ entity }) => entity === "GuaranteeLink",
							},
							(over) => doorOf(over).enter(link),
						);
						await record(provider, doorOf(provider).enter(link));
					}
					const sessions = await sessionsOf(provider).count();
					// The careless one had its session before the fault: two show it used twice.
					if (careless) holds(sessions < 2, `sessions: ${sessions}.`);
					else same("sessions", sessions, 0);
				},
			},
		],
	},
	{
		id: "single-use-refresh",
		states:
			"With `sessions`, a refresh token is accepted at most once, and using it again ends the session.",
		docs: "auth.md#sessions-per-device",
		needs: ["versioning", "atomic"],
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"One refresh token used many times at once is accepted at most once, and its session is gone.",
				careless: "gives refresh tokens that no session holds",
				async run({ provider, callers, careless }) {
					const door = doorOf(provider, !careless);
					const { text } = await door.enter(await door.ask());
					const { refreshToken } = JSON.parse(text) as { refreshToken: string };
					refusedOnlyBy(
						await together(callers, () =>
							record(provider, door.refresh(refreshToken)),
						),
					);
					const accepted = await effectsOf(provider).count();
					same("times accepted, beyond one", Math.max(0, accepted - 1), 0);
					same("sessions", await sessionsOf(provider).count(), 0);
				},
			},
		],
	},
	{
		id: "team-owner",
		states: "A team always has an owner.",
		docs: "teams.md#what-holds-when-calls-run-at-once",
		needs: ["transactions", "locks", "versioning"],
		limits: "teams.md#what-holds-when-calls-run-at-once",
		checks: [
			{
				id: "race",
				kind: "concurrency",
				holds:
					"When every owner leaves or takes another role at once, one is left.",
				careless: "counts the owners, then removes the one who leaves",
				async run({ provider, callers, careless }) {
					const { Teams, People, Members } = crewOf(provider);
					const team = await Teams.create({ title: "crew" });
					const owners: string[] = [];
					for (let n = 0; n < callers; n++) {
						const { id } = await People.create({ email: `p${n}@example.com` });
						await Members.create({
							teamId: team.id,
							memberId: id,
							role: "owner",
						} as never);
						owners.push(id);
					}
					const where = { teamId: team.id, role: "owner" } as never;
					if (careless) {
						const meet = meeting(callers);
						await together(callers, async (n) => {
							const members = await Members.findMany({ where });
							await meet();
							if (members.length < 2) return;
							await Members.delete((members[n] as { id: string }).id);
						});
					} else {
						const Crew = teamOf({
							name: "GuaranteeCrew",
							teams: Teams,
							members: Members,
							accounts: People,
							context: "teamId",
							roles: { owner: ["crew:manage"], reader: [] },
							owner: "owner",
							manage: "crew:manage",
						});
						const Crews = commandOf({
							name: "GuaranteeCrews",
							transaction: true,
							useCases: (ctx) => ({
								leave: ctx.teamRemove(Teams, {
									team: Crew,
									access: { context: { userId: "subject" } },
								}),
								step: ctx.teamRole(Teams, {
									team: Crew,
									access: { context: { userId: "subject" } },
								}),
							}),
						});
						const results = await together(callers, (n) => {
							const memberId = owners[n] as string;
							const context = { teamId: team.id, userId: memberId };
							return n % 2 === 0
								? Crews.run("leave", { memberId }, { context } as never)
								: Crews.run("step", { memberId, role: "reader" }, {
										context,
									} as never);
						});
						refusedOnlyBy(results, "TeamNeedsOwner");
					}
					same("owners", await Members.count({ where }), 1);
				},
			},
		],
	},
];
