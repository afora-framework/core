import { fieldOf } from "../../core/blueprint/callable";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { idKeyOf } from "../../core/entity/id";
import { Exception } from "../../core/exception/exception";
import { formulaPartsOf } from "../../core/formula/entity";
import { joinedOptions } from "../../core/formula/place";
import { Forbidden } from "../../core/output/exceptions";
import type { Issue } from "../../core/parse/types/parse.interface";
import { ownInputOf } from "../../core/record/mask";
import {
	RepositoryConcurrencyConflict,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
} from "../../core/repository/exceptions";
import { inspectRepository } from "../../core/repository/state";
import { TeamNeedsOwner, TeamSeatsTaken } from "../../core/team/exceptions";
import { hasKeysOf } from "../../core/team/keys";
import { seatsOf } from "../../core/team/limits";
import { accountIdOf, findMember, isKeptId } from "../../core/team/member";
import { isTeam, scopesOfRole } from "../../core/team/registry";
import type { AnyTeam } from "../../core/team/types/team.interface";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { useCasePluginOf } from "../../core/use-case/plugin";
import { isPlain } from "../../core/use-case/steps/references";
import { useCaseTargetOf } from "../../core/use-case/target";
import type {
	UseCaseCompilation,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import { enumOf } from "../properties/enum";
import { CallerId } from "../properties/identity";
import type { RunOptions } from "./auth";
import { createCompilation } from "./crud";
import { endInvitations, invitationsIn, isLive } from "./invitations";
import {
	heldAgain,
	type KeysRepository,
	revokeKeysOf,
	WRITE_TRIES,
} from "./revoke-keys";
import {
	asOf,
	checkOptions,
	distinct,
	errorOf,
	fields,
	HOOKS,
	hooksOf,
	joinDependencies,
	metaOf,
	type Options,
	type Step,
} from "./shared";
import type { TeamCreateMaker, TeamRemoveMaker, TeamRoleMaker } from "./types";

export type Id = string | number;

/** A member of a team, as the steps read and change it. */
export interface Member {
	readonly id: Id;
	readonly teamId: Id;
	readonly memberId: Id;
	readonly role: string;
	assignRole(role: string): unknown;
}

/** The repository of the members, as the steps call it. */
interface MembersRepository {
	/** Only where the repository has it. */
	findById?(
		id: unknown,
		options?: { readonly lock?: boolean },
	): Promise<Member | undefined>;
	findMany(query: object): Promise<readonly Member[]>;
	count(query: object): Promise<number>;
	create(values: object): Promise<Member>;
	update(member: Member): Promise<Member>;
	delete(member: Member): Promise<Member>;
}

/** Who calls: a member, its account in the form the accounts have. */
export interface Caller {
	readonly id: Id;
	readonly member: Member;
	/** The scopes of its role; none for a role the team does not declare. */
	readonly held: readonly string[];
	readonly owns: boolean;
}

const is = (error: unknown, Class: Parameters<Exception["is"]>[0]): boolean =>
	error instanceof Exception && error.is(Class);

/** What the use cases of `team` check and read, for the use case `source`. */
export function rulesOf(team: AnyTeam, source: string) {
	const { owner, manage } = team;
	const membersOf = ({ dependencies }: RunOptions) =>
		dependencies.members as MembersRepository;
	const forbidden = (
		reason: "tenant" | "owner" | "scope",
		scopes?: readonly string[],
	): never => {
		throw new Forbidden({
			source,
			details: { reason, ...(scopes === undefined ? {} : { scopes }) },
		});
	};

	/** The id of who calls, as the accounts store it. */
	const accountOf = (subject: unknown): Id =>
		accountIdOf(team, subject, source) ?? forbidden("tenant");

	/** The account of who calls, as it is now: a key of an API, or an account that is gone, is refused. */
	const liveAccountOf = async (
		subject: unknown,
		{ dependencies }: Pick<RunOptions, "dependencies">,
	): Promise<Readonly<Record<string, unknown>>> => {
		const accounts = dependencies.accounts as {
			findById(id: Id): Promise<Readonly<Record<string, unknown>> | undefined>;
		};
		const account = await accounts.findById(accountOf(subject));
		return account === undefined || account.isDeleted === true
			? forbidden("tenant")
			: account;
	};

	const memberOf = (
		teamId: Id,
		account: Id,
		run: RunOptions,
	): Promise<Member | undefined> => findMember(membersOf(run), teamId, account);

	/** What the role of `member` lets them do. */
	const asCaller = (member: Member, id: Id): Caller => ({
		id,
		member,
		held: scopesOfRole(team, member.role),
		owns: member.role === owner,
	});

	/** The caller as a member of the team, as it is stored now; a stranger and a team that is not there are told alike. */
	const callerOf = async (
		teamId: Id,
		subject: unknown,
		run: RunOptions,
	): Promise<Caller> => {
		const id = accountOf(subject);
		const member = (await memberOf(teamId, id, run)) ?? forbidden("tenant");
		return asCaller(member, id);
	};

	/** Refuses a caller whose role does not manage the members. */
	const mustManage = ({ held }: Caller): void => {
		if (!held.includes(manage)) forbidden("scope", [manage]);
	};

	/** Why a caller may not give, change or take away `role`: it is that of an owner, or has a scope they lack. */
	const lackOf = (
		{ held, owns }: Caller,
		role: string,
	):
		| {
				readonly reason: "owner" | "scope";
				readonly scopes?: readonly string[];
		  }
		| undefined => {
		if (owns) return undefined;
		if (role === owner || !Object.hasOwn(team.roles, role)) {
			return { reason: "owner" };
		}
		const scopes = scopesOfRole(team, role).filter(
			(scope) => !held.includes(scope),
		);
		return scopes.length > 0 ? { reason: "scope", scopes } : undefined;
	};

	/** Refuses a caller who may not give, change or take away `role`. */
	const mustHold = (caller: Caller, role: string): void => {
		const lack = lackOf(caller, role);
		if (lack !== undefined) forbidden(lack.reason, lack.scopes);
	};

	/** Whether `member`, who invited someone, may still give them `role`. */
	const mayInvite = (member: Member | undefined, role: string): boolean => {
		if (member === undefined || !Object.hasOwn(team.roles, role)) return false;
		const caller = asCaller(member, member.memberId);
		return caller.held.includes(manage) && lackOf(caller, role) === undefined;
	};

	/** Refuses to take the role of `member` when they are the only owner: right only while the row of the team is held. */
	const mustNotBeLastOwner = async (
		{ teamId, role }: Member,
		run: RunOptions,
	): Promise<void> => {
		if (role !== owner) return;
		const owners = await membersOf(run).count({
			where: { teamId, role: owner },
		});
		if (owners <= 1) throw new TeamNeedsOwner({ source });
	};

	/**
	 * Refuses one more in the team than its seats, given its row: right only
	 * while the row is held. An invitation holds a seat while it is open, which
	 * who accepts it takes: what is left then is what the members leave, as in
	 * a team that had more seats when it invited them.
	 */
	const mustHaveSeat = async (
		tenant: unknown,
		teamId: Id,
		entering: "invited" | "joining",
		run: RunOptions,
	): Promise<void> => {
		const seats = seatsOf(team, tenant);
		if (seats === undefined) return;
		const members = await membersOf(run).count({ where: { teamId } });
		if (entering === "joining") {
			if (members >= seats) {
				throw new TeamSeatsTaken({ source, details: { seats, members } });
			}
			return;
		}
		const open = await invitationsIn(run).findMany({ where: { teamId } });
		const invited = open.filter(isLive).length;
		if (members + invited >= seats) {
			throw new TeamSeatsTaken({
				source,
				details: { seats, members, invited },
			});
		}
	};

	/** Revokes the keys `member` made in the team that hold a scope out of `kept`. */
	const endKeys = async (
		{ memberId }: Member,
		kept: readonly string[],
		run: RunOptions,
	): Promise<void> => {
		if (team.keys === undefined) return;
		const account = accountIdOf(team, memberId, source) ?? memberId;
		await revokeKeysOf(
			run.dependencies.keys as KeysRepository,
			[String(memberId), String(account), idKeyOf(memberId)],
			kept,
		);
	};

	return {
		endKeys,
		accountOf,
		liveAccountOf,
		memberOf,
		callerOf,
		membersOf,
		mustManage,
		mustHold,
		mayInvite,
		mustNotBeLastOwner,
		mustHaveSeat,
		forbidden,
	};
}

/** The option `team`, checked: a team of the repository the use case is made for. */
export function teamOption(
	target: UseCaseTargetInfo,
	options: Options,
): AnyTeam {
	const { team } = options;
	if (!isTeam(team)) {
		return target.unavailable(
			"the option team must be a team declared by teamOf",
		);
	}
	const stateOf = (repository: unknown) => inspectRepository(repository)?.state;
	if (stateOf(team.teams) !== stateOf(target.repository)) {
		target.unavailable(
			`the team "${team.name}" is of another repository: make the use case for the one it gives as teams`,
		);
	}
	return team;
}

/**
 * The context key of who calls: the one `access` fills from the subject. It
 * is asked for, since a key the request may set would let anyone name the
 * caller.
 */
export function callerKeyOf(
	target: UseCaseTargetInfo,
	options: Options,
	team: AnyTeam,
): string {
	const access = isPlain(options.access) ? options.access : {};
	const filled = Object.entries(isPlain(access.context) ? access.context : {});
	const keys = filled
		.filter(([, value]) => value === "subject")
		.map(([key]) => key);
	const [key] = keys;
	if (key === undefined || keys.length > 1) {
		return target.unavailable(
			'it needs an access that fills one context key with who calls (access: { context: { userId: "subject" } }): the role of a caller the request names would be anyone\'s',
		);
	}
	if (filled.some(([name]) => name === team.context) && key === team.context) {
		target.unavailable(
			`access.context fills "${key}", which says the team of the call, with who calls`,
		);
	}
	const { tenant } = access;
	if (isPlain(tenant) && tenant.context !== team.context) {
		target.unavailable(
			`access.tenant reads the tenant from "${String(tenant.context)}", and the team "${team.name}" from "${team.context}"`,
		);
	}
	return key;
}

/** The dependencies every use case of a team has, less the repository of the tenant. */
export const dependenciesOf = (team: AnyTeam) => ({
	members: team.members,
	accounts: team.accounts,
});

/**
 * The steps every change of a team starts with. The caller is read before the
 * row of the team is held, so that a stranger never holds it, and again
 * after, since another call may have changed them while this one waited:
 * `$caller` is the second.
 */
export function enterSteps(
	rules: ReturnType<typeof rulesOf>,
	team: AnyTeam,
	callerKey: string,
	/** The dependency that is the repository of the tenant. */
	teams = "repository",
): Step[] {
	const args = [`$context.${team.context}`, `$context.${callerKey}`];
	return [
		{ run: "knowCaller", fn: rules.callerOf, args },
		{
			find: `${teams}.findById`,
			args: [args[0]],
			lock: true,
			as: "team",
		},
		{
			run: "enterTeam",
			fn: (held: unknown, teamId: Id, subject: unknown, run: RunOptions) =>
				held === undefined ||
				(held as { isDeleted?: unknown }).isDeleted === true
					? rules.forbidden("tenant")
					: rules.callerOf(teamId, subject, run),
			args: ["$team", ...args],
			as: "caller",
		},
	];
}

/** What a use case over the keys of a team adds to enter it: `$caller` is who calls. */
export function enterTeamOf(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
	ending: AnyTeam | undefined,
) {
	const { team } = options;
	if (!isTeam(team) || team !== ending) {
		return target.unavailable(
			"the option team must be the team, declared by teamOf, that has this repository as keys",
		);
	}
	const { scope } = target;
	const kept = inspectRepository(team.keys)?.scope?.key;
	if (scope !== undefined && scope.key !== kept) {
		target.unavailable(
			`its repository says the team of a key in "${scope.key}", and the keys of the team "${team.name}" in "${kept}": a key made here would not end with who made it`,
		);
	}
	if (scope?.context !== team.context) {
		target.unavailable(
			`its repository must have a scope with the context "${team.context}", which says the team of a key`,
		);
	}
	const callerKey = callerKeyOf(target, options, team);
	const rules = rulesOf(team, name);
	return {
		steps: [
			...enterSteps(rules, team, callerKey, "teams"),
			{
				run: "knowMaker",
				fn: rules.liveAccountOf,
				args: [`$context.${callerKey}`],
			},
		],
		dependencies: { teams: team.teams, ...dependenciesOf(team) },
		context: () => ({
			[team.context]: target.field(scope?.key as string).field,
			[callerKey]: CallerId,
		}),
	};
}

/** What `teamRole` and `teamRemove` share: one member of the team of the call, named by its account. */
function memberCompilation(
	target: UseCaseTargetInfo,
	options: Options,
	verb: "TeamRole" | "TeamRemove",
	input: (team: AnyTeam) => Readonly<Record<string, BlueprintField>>,
	check: (
		rules: ReturnType<typeof rulesOf>,
		team: AnyTeam,
	) => (
		caller: Caller,
		member: Member,
		input: { readonly role?: string },
		run: RunOptions,
	) => Promise<void>,
	write: (
		rules: ReturnType<typeof rulesOf>,
		team: AnyTeam,
	) => (
		member: Member,
		input: { readonly role?: string },
		run: RunOptions,
	) => Promise<Member>,
): UseCaseCompilation {
	checkOptions(target, options, ["team", "as", ...HOOKS]);
	const team = teamOption(target, options);
	const callerKey = callerKeyOf(target, options, team);
	const meta = metaOf(target, options, verb);
	const hooks = hooksOf(target, options);
	const notFound = errorOf(target, options, "notFound", UseCaseEntityNotFound);
	const rules = rulesOf(team, meta.name as string);
	const as = asOf(target, options);
	return {
		...meta,
		blueprint: ownInputOf(
			fields(() => ({ memberId: accountField(team), ...input(team) })),
		),
		response: fields(() => ({ [as]: memberEntity(team) })),
		context: fields(() => ({
			[team.context]: target.field("id").field,
			[callerKey]: CallerId,
		})),
		dependencies: joinDependencies(
			target,
			{
				repository: target.repository,
				...dependenciesOf(team),
				...(team.keys === undefined ? {} : { keys: team.keys }),
				...(team.invitations === undefined
					? {}
					: { invitations: team.invitations }),
			},
			hooks,
		),
		errors: distinct(Forbidden, notFound, TeamNeedsOwner, ...hooks.throws),
		steps: [
			...enterSteps(rules, team, callerKey),
			{
				run: "findMember",
				fn: rules.memberOf,
				args: [`$context.${team.context}`, "$input.memberId"],
				as: "member",
			},
			{
				run: "checkMember",
				// Whether the member is there is told to who manages, or is them.
				fn: check(rules, team),
				args: ["$caller", "$member", "$input"],
			},
			{ ensure: "exists", value: "$member", error: notFound },
			// The input that was checked is the one that is written, whatever
			// `before` gives back.
			...hooks.before("$member"),
			{
				run: "writeMember",
				fn: write(rules, team),
				args: ["$member", "$input"],
				as: "written",
			},
			...hooks.after("$written"),
			{ return: { [as]: "$written" } },
		],
	};
}

export const memberEntity = (team: AnyTeam) =>
	useCaseTargetOf(team.members).entity;

/** The field of the id of an account. */
const accountField = (team: AnyTeam): BlueprintField =>
	fieldOf(useCaseTargetOf(team.accounts).field("id").field) as BlueprintField;

/** The options with every key a formula leaves out of `create`: no input gives them here either. */
function withoutGiven(target: UseCaseTargetInfo, options: Options): Options {
	const values = isPlain(options.values) ? options.values : {};
	const computed = [options.computed ?? []].flat();
	const given = formulaPartsOf(target.entity, "operation")
		.filter(({ name }) => name === "create")
		.flatMap(({ value }) => (value.omit ?? []) as readonly string[])
		.filter((key) => !Object.hasOwn(values, key) && !computed.includes(key));
	return given.length === 0
		? options
		: joinedOptions({ omit: [], ...options }, { omit: given });
}

/** Makes a team and its first owner, who calls. */
export const teamCreate = useCasePluginOf<"teamCreate", TeamCreateMaker>(
	"teamCreate",
	{
		description: "Makes a team, and its caller the first owner. Experimental.",
		requires: { actions: ["create", "findById"] },
		compile: (target, options) => {
			// Those of `create`, but `owner`: who owns is a member with that role.
			checkOptions(target, options, [
				"team",
				"as",
				"omit",
				"computed",
				"values",
				"relations",
				...HOOKS,
			]);
			const team = teamOption(target, options);
			const callerKey = callerKeyOf(target, options, team);
			const meta = metaOf(target, options, "TeamCreate");
			const { steps, dependencies, context, errors, ...made } =
				createCompilation(
					target,
					withoutGiven(target, options),
					"Create",
					undefined,
					[],
					undefined,
					["team"],
				);
			const own = {
				...dependenciesOf(team),
				...(team.invitations === undefined
					? {}
					: { invitations: team.invitations }),
			};
			for (const key of Object.keys(own)) {
				if (Object.hasOwn(dependencies ?? {}, key)) {
					target.unavailable(
						`dependencies.${key} is a name the use case gives its own dependency`,
					);
				}
			}
			const rules = rulesOf(team, meta.name as string);
			const Taken = errorOf(
				target,
				options,
				"conflict",
				RepositoryUniqueViolation,
			);
			/**
			 * Refuses an id the rows of a team would not keep as it is, and one
			 * a team that is gone left rows under: they would be of this one.
			 */
			const claim = async (id: Id, run: RunOptions): Promise<void> => {
				const source = meta.name as string;
				if (!isKeptId(id)) {
					invalidUseCaseValue(
						[
							{
								code: "invalid_value",
								path: ["id"],
								message: "must be in lower case, as a UUID is kept",
								source,
							} as Issue,
						],
						source,
						"input",
					);
				}
				const of = { where: { teamId: id }, limit: 1 };
				const left =
					(await rules.membersOf(run).findMany(of)).length > 0 ||
					(team.invitations !== undefined &&
						(await invitationsIn(run).findMany(of)).length > 0) ||
					(await hasKeysOf(team, rules.membersOf(run), id));
				if (left) {
					throw new Taken({
						source: target.entityName,
						details: { key: "id" },
					});
				}
			};
			const stored = steps.findIndex((step) => Object.hasOwn(step, "create"));
			return {
				...made,
				...meta,
				context: fields(() => ({
					...context?.properties,
					[callerKey]: CallerId,
				})),
				dependencies: { ...dependencies, ...own },
				errors: distinct(Forbidden, ...(errors ?? [])),
				steps: [
					{
						run: "knowFounder",
						fn: async (subject: unknown, run: RunOptions) => {
							await rules.liveAccountOf(subject, run);
							return rules.accountOf(subject);
						},
						args: [`$context.${callerKey}`],
						as: "founder",
					},
					...steps.slice(0, stored + 1),
					{ run: "claimTeam", fn: claim, args: ["$item.id"] },
					{
						run: "addOwner",
						fn: (teamId: Id, memberId: Id, run: RunOptions) =>
							rules
								.membersOf(run)
								.create({ teamId, memberId, role: team.owner }),
						args: ["$item.id", "$founder"],
					},
					// Nobody else sees the team yet. It holds the row as every use
					// case of the team does, so that a command with no transaction,
					// or a store with none, is refused when it is declared.
					{
						find: "repository.findById",
						args: ["$item.id"],
						lock: true,
						as: "held",
					},
					...steps.slice(stored + 1),
				],
			};
		},
	},
);

/** Gives a member of a team another role. */
export const teamRole = useCasePluginOf<"teamRole", TeamRoleMaker>("teamRole", {
	description: "Gives a member of the team another role. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) =>
		memberCompilation(
			target,
			options,
			"TeamRole",
			(team) => ({
				role: enumOf(Object.keys(team.roles), { name: "teamRole" }),
			}),
			(rules, { owner }) =>
				async (caller, member, { role }, run) => {
					rules.mustManage(caller);
					if (member === undefined) return;
					rules.mustHold(caller, member.role);
					rules.mustHold(caller, role as string);
					if (role !== owner) await rules.mustNotBeLastOwner(member, run);
				},
			(rules, team) =>
				async (member, { role }, run) => {
					await rules.endKeys(member, scopesOfRole(team, role), run);
					const members = rules.membersOf(run);
					const checked = member.role;
					const read = () =>
						rules.memberOf(member.teamId, member.memberId, run);
					const again = heldAgain(member.id, members, read);
					let current: Member | undefined = member;
					for (let tries = WRITE_TRIES; ; tries--) {
						if (current === undefined) return member;
						// `before` may have taken the other owner away since the check.
						if (role !== team.owner) {
							await rules.mustNotBeLastOwner(current, run);
						}
						current.assignRole(role as string);
						try {
							return await members.update(current);
						} catch (error) {
							// Another key of the member was written since: only a use case
							// that holds the row of the team changes a role.
							if (tries <= 1 || !is(error, RepositoryConcurrencyConflict)) {
								throw error;
							}
							// Deleted and made again meanwhile, it has another id.
							current = (await again()) ?? (await read());
							if (current?.role !== checked) throw error;
						}
					}
				},
		),
});

/** Removes a member of a team, or lets the caller leave it. */
export const teamRemove = useCasePluginOf<"teamRemove", TeamRemoveMaker>(
	"teamRemove",
	{
		description:
			"Removes a member of the team, or the caller who leaves. Experimental.",
		requires: { actions: ["findById"] },
		compile: (target, options) =>
			memberCompilation(
				target,
				options,
				"TeamRemove",
				() => ({}),
				(rules) => async (caller, member, _input, run) => {
					if (member === undefined || member.id !== caller.member.id) {
						rules.mustManage(caller);
						if (member === undefined) return;
						rules.mustHold(caller, member.role);
					}
					await rules.mustNotBeLastOwner(member, run);
				},
				(rules, team) => async (member, _input, run) => {
					// `before` may have changed who else is an owner, or this member.
					const current = await rules.memberOf(
						member.teamId,
						member.memberId,
						run,
					);
					if (current !== undefined) {
						await rules.mustNotBeLastOwner(current, run);
					}
					// Also those of a member that `before` deleted.
					await rules.endKeys(member, [], run);
					await endInvitations(team, member, run);
					if (current === undefined) return member;
					try {
						return await rules.membersOf(run).delete(current);
					} catch (error) {
						// Gone already, by a use case of the application.
						if (is(error, RepositoryEntityNotFound)) return member;
						throw error;
					}
				},
			),
	},
);
