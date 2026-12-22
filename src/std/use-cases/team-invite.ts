import { digestOfSecret, isSecret, newSecret } from "../../core/auth/secret";
import { listOf } from "../../core/blueprint/list";
import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { currentTime } from "../../core/clock";
import { Forbidden } from "../../core/output/exceptions";
import { TeamInviteNotSent } from "../../core/team/exceptions";
import { idIn } from "../../core/team/member";
import type { AnyTeam } from "../../core/team/types/team.interface";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isService } from "../../core/use-case/service";
import { isPlain } from "../../core/use-case/steps/references";
import { useCaseTargetOf } from "../../core/use-case/target";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import type { UseCaseDependency } from "../../core/use-case/use-case";
import { Email } from "../properties/contact";
import { enumOf } from "../properties/enum";
import { OwnerId } from "../properties/identity";
import { BooleanProperty, StringProperty } from "../properties/primitives";
import { DateTime } from "../properties/time";
import { type RunOptions, refuseIdempotent } from "./auth";
import {
	dropped,
	type Invitation,
	invitationOf,
	invitationsIn,
	isLive,
	written,
} from "./invitations";
import {
	failureOf,
	type MailSender,
	messageOf,
	pageOf,
	Secret,
} from "./sent-link";
import {
	asOf,
	checkOptions,
	distinct,
	errorOf,
	fields,
	HOOKS,
	hooksOf,
	joinDependencies,
	keysOf,
	metaOf,
	type Options,
} from "./shared";
import {
	type Caller,
	callerKeyOf,
	dependenciesOf,
	enterSteps,
	type Id,
	type Member,
	memberEntity,
	rulesOf,
	teamOption,
} from "./team";
import type {
	TeamInvitationsMaker,
	TeamInviteMaker,
	TeamInviteSendMaker,
	TeamJoinMaker,
} from "./types";
import { propertyNameOf, verifiedOf } from "./verified";

/** The life of an invitation, in seconds: 7 days, from an hour to 30 days. */
const DAY = 24 * 60 * 60;
const LIFE = 7 * DAY;
const SHORTEST_LIFE = 60 * 60;
const LONGEST_LIFE = 30 * DAY;
/** How many invitations `teamInvitations` gives, the last to expire first. */
const MOST = 50;

const SUBJECT = "You are invited to a team";
const TEXT =
	"Open this link to accept the invitation:\n\n{link}\n\nIt works once. If you did not expect it, ignore this message.";

/** The option `team`, with invitations. */
function invitingTeam(target: UseCaseTargetInfo, options: Options): AnyTeam {
	const team = teamOption(target, options);
	return team.invitations === undefined
		? target.unavailable(
				`the team "${team.name}" has no invitations: give teamOf their repository`,
			)
		: team;
}

/** What is stored of the secret of a link. */
const digestOf = (team: AnyTeam, secret: string): Promise<string> =>
	digestOfSecret(
		`team-invitation:${useCaseTargetOf(team.invitations).entityName}`,
		secret,
	);

/**
 * The key of the proven email of the accounts, checked as the email link
 * does, once their `email` is known to tell one account from another.
 */
function provenOf(
	target: UseCaseTargetInfo,
	team: AnyTeam,
	by: string,
): string | undefined {
	const accounts = useCaseTargetOf(team.accounts, by);
	const email = accounts.fields.find(({ key }) => key === "email");
	if (
		email === undefined ||
		email.optional ||
		propertyNameOf(email) !== "email" ||
		!accounts.uniqueKeys.includes("email")
	) {
		target.unavailable(
			`the accounts of the team "${team.name}" need a required and unique key "email" of the email property: it says whose an invitation is`,
		);
	}
	return team.verified === undefined
		? undefined
		: verifiedOf(accounts, { verified: team.verified }, by);
}

/** The context key of who calls, for a use case of someone who is in no team yet. */
function outsiderKeyOf(
	target: UseCaseTargetInfo,
	options: Options,
	team: AnyTeam,
): string {
	const { access } = options;
	if (isPlain(access) && access.tenant !== undefined) {
		target.unavailable(
			"access.tenant asks for a scope in the team, and its caller is not in it yet",
		);
	}
	return callerKeyOf(target, options, team);
}

/** Who calls, as an account; a key of an API, or an account that is gone, is refused. */
const accountReader =
	(rules: ReturnType<typeof rulesOf>) =>
	async (
		subject: unknown,
		{ dependencies }: RunOptions,
	): Promise<Readonly<Record<string, unknown>>> => {
		const accounts = dependencies.accounts as {
			findById(id: Id): Promise<Readonly<Record<string, unknown>> | undefined>;
		};
		return (
			(await accounts.findById(rules.accountOf(subject))) ??
			rules.forbidden("tenant")
		);
	};

/** Invites an email to the team of the call. */
export const teamInvite = useCasePluginOf<"teamInvite", TeamInviteMaker>(
	"teamInvite",
	{
		description:
			"Invites an email to the team, with a role; a job sends the link. Experimental.",
		requires: { actions: ["findById"] },
		compile: (target, options) => {
			checkOptions(target, options, [
				"team",
				"as",
				"job",
				"expiresIn",
				...HOOKS,
			]);
			const team = invitingTeam(target, options);
			const callerKey = callerKeyOf(target, options, team);
			const meta = metaOf(target, options, "TeamInvite");
			const hooks = hooksOf(target, options);
			const as = asOf(target, options);
			const { job, expiresIn = LIFE } = options;
			if (typeof job !== "string" || job === "") {
				return target.unavailable(
					"the option job must name the job of the application that runs teamInviteSend",
				);
			}
			if (
				!Number.isInteger(expiresIn) ||
				(expiresIn as number) < SHORTEST_LIFE ||
				(expiresIn as number) > LONGEST_LIFE
			) {
				target.unavailable(
					`the option expiresIn must be a whole number of seconds from ${SHORTEST_LIFE} to ${LONGEST_LIFE}`,
				);
			}
			const rules = rulesOf(team, meta.name as string);
			type Input = { readonly email: string; readonly role: string };

			/** Refuses who may not give the role, or replace the invitation the email has. */
			const check = async (
				caller: Caller,
				{ email, role }: Input,
				run: RunOptions,
			): Promise<void> => {
				rules.mustManage(caller);
				rules.mustHold(caller, role);
				const { teamId } = caller.member;
				const open = await invitationOf(invitationsIn(run), teamId, email);
				if (open !== undefined && isLive(open)) {
					rules.mustHold(caller, open.role);
				}
			};
			/** One row for each email in a team: a new id ends the link and the job of the one before. */
			const write = async (
				{ id, member: { teamId } }: Caller,
				{ email, role }: Input,
				run: RunOptions,
			): Promise<Invitation> => {
				const repository = invitationsIn(run);
				const before = await invitationOf(repository, teamId, email);
				if (before !== undefined) await dropped(before, repository);
				return repository.create({
					teamId,
					email,
					role,
					invitedBy: id,
					expiresAt: new Date(
						currentTime() + (expiresIn as number) * 1000,
					).toISOString(),
				});
			};
			return {
				...meta,
				blueprint: fields(() => ({
					email: Email,
					role: enumOf(Object.keys(team.roles), { name: "teamRole" }),
				})),
				response: fields(() => ({
					[as]: useCaseTargetOf(team.invitations).entity,
				})),
				context: fields(() => ({
					[team.context]: target.field("id").field,
					[callerKey]: OwnerId,
				})),
				dependencies: joinDependencies(
					target,
					{
						repository: target.repository,
						...dependenciesOf(team),
						invitations: team.invitations,
					},
					hooks,
				),
				errors: distinct(Forbidden, ...hooks.throws),
				steps: [
					...enterSteps(rules, team, callerKey),
					{ run: "checkInvite", fn: check, args: ["$caller", "$input"] },
					// The input that was checked is the one that is written.
					...hooks.before(),
					{
						run: "writeInvite",
						fn: write,
						args: ["$caller", "$input"],
						as: "written",
					},
					{ enqueue: job, input: { invitationId: "$written.id" } },
					...hooks.after("$written"),
					{ return: { [as]: "$written" } },
				],
			};
		},
	},
);

/** Makes the link of an invitation and sends it, as the job of `teamInvite`. */
export const teamInviteSend = useCasePluginOf<
	"teamInviteSend",
	TeamInviteSendMaker
>("teamInviteSend", {
	description:
		"Makes the link of an invitation and sends it: the run of the job of teamInvite. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) => {
		checkOptions(target, options, [
			"team",
			"mail",
			"url",
			"from",
			"subject",
			"text",
		]);
		refuseIdempotent(target, options);
		if (options.route !== undefined) {
			target.unavailable(
				"it is the run of a job, which nobody calls over HTTP: it has no route",
			);
		}
		const team = invitingTeam(target, options);
		const meta = metaOf(target, options, "TeamInviteSend");
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);
		const page = pageOf(target, options);
		const message = messageOf(target, options, {
			subject: SUBJECT,
			text: TEXT,
		});
		const { mail } = options;
		if (!isService(mail)) {
			return target.unavailable(
				"the option mail must be a service with send, as Mail of @afora/mail",
			);
		}
		const send = async (id: Id, run: RunOptions): Promise<void> => {
			const repository = invitationsIn(run);
			const url = page();
			const secret = newSecret();
			const digest = await digestOf(team, secret);
			const find = async () => {
				const found = await repository.findById(id);
				return found !== undefined && isLive(found) ? found : undefined;
			};
			// Of two runs of the job, the link of the last one works. Gone when it
			// was revoked, replaced or accepted, or has expired.
			const sealed = await written(
				await find(),
				(row) => {
					row.seal(digest);
					return repository.update(row);
				},
				find,
			);
			if (sealed === undefined) return;
			const link = `${url}#token=${encodeURIComponent(String(sealed.id))}.${secret}`;
			try {
				await (run.dependencies.mail as MailSender).send({
					...message,
					to: sealed.email,
					// In the fragment, which no server gets nor logs. As a function:
					// a replacement text would read `$`.
					text: message.text.replaceAll("{link}", () => link),
				});
			} catch (error) {
				throw new TeamInviteNotSent({
					source: meta.name as string,
					details: { failure: failureOf(error) },
				});
			}
		};
		return {
			...meta,
			blueprint: fields(() => ({
				invitationId: useCaseTargetOf(team.invitations).field("id").field,
			})),
			response: fields(() => ({ done: BooleanProperty })),
			dependencies: {
				repository: target.repository,
				invitations: team.invitations,
				mail: mail as UseCaseDependency,
			},
			errors: distinct(notFound, TeamInviteNotSent),
			steps: [
				{ ensure: "exists", value: "$delivery.id", error: notFound },
				{ run: "sendInvite", fn: send, args: ["$input.invitationId"] },
				{ return: { done: true } },
			],
		};
	},
});

/** The invitations of the caller, in every team. */
export const teamInvitations = useCasePluginOf<
	"teamInvitations",
	TeamInvitationsMaker
>("teamInvitations", {
	description:
		"The open invitations of the caller, whose email is proven. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) => {
		checkOptions(target, options, ["team", "show"]);
		const team = invitingTeam(target, options);
		const callerKey = outsiderKeyOf(target, options, team);
		const meta = metaOf(target, options, "TeamInvitations");
		const proven = provenOf(target, team, meta.name as string);
		if (proven === undefined) {
			return target.unavailable(
				`the team "${team.name}" has no verified: anyone may sign up with the email of someone else, and would see their invitations`,
			);
		}
		const shown = keysOf(target, options, "show");
		for (const { key, sensitive, kind } of shown) {
			if (sensitive || kind !== "property") {
				target.unavailable(
					`show gives "${key}" to who is not in the team: name keys that hold a value and are not sensitive`,
				);
			}
		}
		if (shown.length > 0 && !target.actions.includes("findMany")) {
			target.unavailable(
				'with show, the repository needs the action "findMany"',
			);
		}
		const accountOf = accountReader(rulesOf(team, meta.name as string));
		const list = async (subject: unknown, run: RunOptions) => {
			const { email, [proven]: known } = await accountOf(subject, run);
			if (known !== email) return [];
			const open = await invitationsIn(run).findMany({
				where: { email },
				orderBy: [{ key: "expiresAt", direction: "desc" }],
				limit: MOST,
			});
			const items = open
				.filter((item) => item.email === email && isLive(item))
				.map(({ id, teamId, role, expiresAt }) => ({
					id,
					teamId,
					role,
					expiresAt,
				}));
			if (shown.length === 0 || items.length === 0) return items;
			const teams = run.dependencies.repository as {
				findMany(
					query: object,
				): Promise<readonly Readonly<Record<string, unknown>>[]>;
			};
			const found = await teams.findMany({
				where: { id: { in: [...new Set(items.map(({ teamId }) => teamId))] } },
			});
			return items.flatMap((item) => {
				const row = found.find(({ id }) => id === item.teamId);
				// A team that was deleted invites nobody.
				if (row === undefined) return [];
				const given = shown.filter(({ key }) => row[key] !== undefined);
				return [
					{
						...item,
						team: Object.fromEntries(given.map(({ key }) => [key, row[key]])),
					},
				];
			});
		};
		const invitations = useCaseTargetOf(team.invitations);
		const item = fields(() => ({
			id: invitations.field("id").field,
			teamId: target.field("id").field,
			role: StringProperty,
			expiresAt: DateTime,
			...(shown.length === 0
				? {}
				: {
						team: fields(() =>
							Object.fromEntries(shown.map(({ key, field }) => [key, field])),
						),
					}),
		}));
		return {
			...meta,
			blueprint: fields(() => ({})),
			response: fields(() => ({ items: listOf(item as never) })),
			context: fields(() => ({ [callerKey]: OwnerId })),
			dependencies: {
				repository: target.repository,
				accounts: team.accounts,
				invitations: team.invitations,
			},
			errors: [Forbidden],
			steps: [
				{
					run: "listInvitations",
					fn: list,
					args: [`$context.${callerKey}`],
					as: "items",
				},
				{ return: { items: "$items" } },
			],
		};
	},
});

/** The id a token holds before its last dot, and its secret; `undefined` for what is no token. */
function partsOf(
	token: string,
): { readonly id: string; readonly secret: string } | undefined {
	const dot = token.lastIndexOf(".");
	const secret = token.slice(dot + 1);
	if (dot < 1 || !isSecret(secret)) return undefined;
	try {
		return { id: decodeURIComponent(token.slice(0, dot)), secret };
	} catch {
		return undefined;
	}
}

/** Accepts an invitation, once. */
export const teamJoin = useCasePluginOf<"teamJoin", TeamJoinMaker>("teamJoin", {
	description:
		"Accepts an invitation, with the token of its link or, for a proven email, its id. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) => {
		checkOptions(target, options, ["team", "as", ...HOOKS]);
		refuseIdempotent(target, options);
		const team = invitingTeam(target, options);
		const callerKey = outsiderKeyOf(target, options, team);
		const meta = metaOf(target, options, "TeamJoin");
		const name = meta.name as string;
		const proven = provenOf(target, team, name);
		const hooks = hooksOf(target, options);
		const notFound = errorOf(
			target,
			options,
			"notFound",
			UseCaseEntityNotFound,
		);
		const as = asOf(target, options);
		const rules = rulesOf(team, name);
		const accountOf = accountReader(rules);
		type Input = { readonly token?: string; readonly id?: Id };

		/** The invitation of the input, when it is open and the caller's; `undefined` for any refusal. */
		const find = async (
			input: Input,
			subject: unknown,
			run: RunOptions,
		): Promise<Invitation | undefined> => {
			const account = await accountOf(subject, run);
			const { token } = input;
			if ((token === undefined) === (input.id === undefined)) return undefined;
			const given = token === undefined ? input : partsOf(token);
			const id = given && idIn(team.invitations, given.id, name);
			if (id === undefined) return undefined;
			const found = await invitationsIn(run).findById(id);
			if (
				found === undefined ||
				!isLive(found) ||
				found.email !== account.email
			) {
				return undefined;
			}
			const opens =
				given !== undefined && "secret" in given
					? found.digest === (await digestOf(team, given.secret))
					: proven !== undefined && account[proven] === found.email;
			return opens ? found : undefined;
		};
		/** The same, read while the team is held, from someone who may still give the role. */
		const findHeld = async (
			held: unknown,
			input: Input,
			subject: unknown,
			run: RunOptions,
		): Promise<Invitation | undefined> => {
			if (held === undefined) return undefined;
			const found = await find(input, subject, run);
			if (found === undefined) return undefined;
			const inviter = await rules.memberOf(found.teamId, found.invitedBy, run);
			return rules.mayInvite(inviter, found.role) ? found : undefined;
		};
		/** Uses the invitation and makes the member: `undefined` when it was revoked meanwhile. */
		const join = async (
			held: unknown,
			input: Input,
			subject: unknown,
			run: RunOptions,
		): Promise<Member | undefined> => {
			// `before` may have ended it, or removed who sent it.
			const again = () => findHeld(held, input, subject, run);
			const used = await written(
				await again(),
				(row) => invitationsIn(run).delete(row),
				again,
			);
			if (used === undefined) return undefined;
			const { teamId, role } = used;
			const memberId = rules.accountOf(subject);
			return (
				(await rules.memberOf(teamId, memberId, run)) ??
				rules.membersOf(run).create({ teamId, memberId, role })
			);
		};
		const subject = `$context.${callerKey}`;
		return {
			...meta,
			postOnly: true,
			blueprint: fields(
				(): Record<string, BlueprintField> =>
					proven === undefined
						? { token: Secret }
						: {
								token: optionalOf(Secret),
								id: optionalOf(
									useCaseTargetOf(team.invitations).field("id").field as never,
								),
							},
			),
			response: fields(() => ({ [as]: memberEntity(team) })),
			context: fields(() => ({ [callerKey]: OwnerId })),
			dependencies: joinDependencies(
				target,
				{
					repository: target.repository,
					...dependenciesOf(team),
					invitations: team.invitations,
				},
				hooks,
			),
			errors: distinct(Forbidden, notFound, ...hooks.throws),
			steps: [
				// Before the team is held, so that a stranger never holds it.
				{
					run: "findInvitation",
					fn: find,
					args: ["$input", subject],
					as: "known",
				},
				{ ensure: "exists", value: "$known", error: notFound },
				{
					find: "repository.findById",
					args: ["$known.teamId"],
					lock: true,
					as: "team",
				},
				{
					run: "checkInvitation",
					fn: findHeld,
					args: ["$team", "$input", subject],
					as: "invitation",
				},
				{ ensure: "exists", value: "$invitation", error: notFound },
				...hooks.before("$invitation"),
				{
					run: "join",
					fn: join,
					args: ["$team", "$input", subject],
					as: "written",
				},
				{ ensure: "exists", value: "$written", error: notFound },
				...hooks.after("$written"),
				{ return: { [as]: "$written" } },
			],
		};
	},
});
