import { isScopeToken } from "../auth/jwt";
import {
	EntitySettings,
	generatesIds,
	isVersionedEntityClass,
} from "../entity/abstract-entity";
import { isEncryptedKey } from "../entity/encrypted";
import { derivedSourcesOf } from "../record/derived-keys";
import { hasPlugin } from "../record/plugin";
import { typeOfKey } from "../repository/key-type";
import { isRepository } from "../repository/repository";
import { inspectRepository } from "../repository/state";
import type {
	AnyRepository,
	AnyRepositoryEntity,
} from "../repository/types/repository.interface";
import { Kind } from "../symbols/kind";
import { isPlain } from "../use-case/steps/references";
import { useCaseTargetOf } from "../use-case/target";
import { InvalidTeamDeclaration } from "./exceptions";
import { reserveScopesOf, tenantPrefixesOf } from "./limits";
import {
	freeKeyMakerOf,
	registerInvitationsOfTeam,
	registerKeysOfTeam,
	registerTeam,
	teamOfKeys,
} from "./registry";
import type { Team, TeamRoles, TeamSettings } from "./types/team.interface";

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SETTINGS = [
	"name",
	"teams",
	"members",
	"accounts",
	"context",
	"roles",
	"owner",
	"manage",
	"keys",
	"invitations",
	"verified",
];
/** The keys the use cases give a member; the entity cannot require another. */
const MEMBER_KEYS = ["teamId", "memberId", "role", "membership"];
/** The keys the use cases give an invitation. */
const INVITATION_KEYS = [
	"teamId",
	"email",
	"role",
	"invitedBy",
	"expiresAt",
	"digest",
	"invitation",
];
const INVITATION_ACTIONS = [
	"findById",
	"findMany",
	"create",
	"update",
	"delete",
];
/** The keys the store matches for the use cases of a team, by the repository of each. */
const READS = {
	members: ["teamId", "role"],
	invitations: ["teamId", "email", "invitedBy"],
	keys: ["createdBy"],
} as const;
const MEMBER_ACTIONS = ["findMany", "count", "create", "update", "delete"];

/**
 * Declares a team, for the option `team` of the standard use cases of a team
 * and of `apiKeyCreate`, and for `auth.team` of an output: the repositories of the
 * tenant, of its members and of the accounts, the scopes of each role, which
 * one owns and the scope that manages. Experimental.
 *
 * Its repositories have no `scope`: joining a team, or creating one, happens
 * before a call is in it, and the use cases name the team in every read. To
 * list the members of a team, declare another repository of the same entity
 * with one.
 *
 * Throws `InvalidTeamDeclaration` for a repository or an entity the use cases
 * cannot rely on, for an owner that lacks a scope of another role or
 * `manage`, and for a second team over the same entity of members.
 */
export function teamOf<
	const Teams extends AnyRepository,
	const Members extends AnyRepository,
	const Accounts extends AnyRepository,
	const Roles extends TeamRoles,
	const Context extends string,
	const Invitations extends AnyRepository | undefined = undefined,
	const Verified extends string | undefined = undefined,
>(
	settings: TeamSettings<
		Teams,
		Members,
		Accounts,
		Roles,
		Context,
		Invitations,
		Verified
	>,
): Team<Teams, Members, Accounts, Roles, Context, Invitations, Verified> {
	const given = (isPlain(settings) ? settings : {}) as Partial<TeamSettings>;
	const source = typeof given.name === "string" ? given.name : "teamOf";
	const invalid = (reason: string): never => {
		throw new InvalidTeamDeclaration({ source, details: { reason } });
	};
	if (!isPlain(settings)) invalid("its settings must be a plain object");
	for (const key of Object.keys(given)) {
		if (!SETTINGS.includes(key)) {
			invalid(`it has no setting "${key}" (settings: ${SETTINGS.join(", ")})`);
		}
	}
	if (!IDENTIFIER.test(source) || given.name === undefined) {
		invalid("its name must be an identifier");
	}
	if (typeof given.context !== "string" || !IDENTIFIER.test(given.context)) {
		invalid("context must name the context key that says the team of a call");
	}
	checkRepository("teams", given.teams, ["findById"], invalid);
	checkRepository("accounts", given.accounts, ["findById"], invalid);
	checkMembers(given.members, invalid);
	const invitations = invitationsOf(given, invalid);
	const keys = keysOf(given, invalid);
	for (const [name, read] of Object.entries(READS)) {
		const repository = given[name as keyof typeof READS];
		const key = read.find(
			(key) =>
				repository !== undefined && isEncryptedKey(entityOf(repository), key),
		);
		if (key !== undefined) {
			invalid(
				`"${key}" of the entity of ${name} is encrypted, and the store has to match it: take it out of encrypted`,
			);
		}
	}
	const roles = rolesOf(given, invalid);
	const prefixes = tenantPrefixesOf(given as Pick<TeamSettings, "teams">);
	for (const scope of new Set(Object.values(roles).flat())) {
		if (prefixes.some((prefix) => scope.startsWith(prefix))) {
			invalid(
				`the scope "${scope}" is given by the row of the team, not by a role: no role can hold it`,
			);
		}
	}
	const team = Object.freeze(
		Object.assign(Object.create(TeamPrototype), given, { roles }),
	) as Team<Teams, Members, Accounts, Roles, Context, Invitations, Verified>;
	if (!registerTeam(entityOf(given.members), team as never)) {
		invalid(
			"the entity of its members already has a team, and a role would then hold two lists of scopes",
		);
	}
	if (
		invitations !== undefined &&
		!registerInvitationsOfTeam(invitations, team as never)
	) {
		invalid("the entity of its invitations is that of another team");
	}
	if (keys !== undefined) registerKeysOfTeam(keys, team as never);
	reserveScopesOf(team as never);
	return team;
}

/** Not a plain object: an option that holds a team is told apart by identity. */
const TeamPrototype = Object.freeze({ [Kind]: "team" as const });

type Refuse = (reason: string) => never;

function checkRepository(
	key: string,
	repository: unknown,
	actions: readonly string[],
	invalid: Refuse,
): void {
	const info = isRepository(repository)
		? inspectRepository(repository)
		: undefined;
	if (info === undefined) {
		invalid(`${key} must be a repository made by repositoryOf`);
		return;
	}
	if (info.scope !== undefined) {
		invalid(
			`the repository of ${key} has a scope, and the use cases of a team also run before a call is in one: give a repository without it, beside the scoped one`,
		);
	}
	const missing = actions.filter((action) => !info.actions.includes(action));
	if (missing.length > 0) {
		invalid(
			`the repository of ${key} lacks the action ${missing.map((action) => `"${action}"`).join(", ")}`,
		);
	}
}

/** What a repository of rows the use cases of a team write must be. */
interface Rows {
	readonly key: "members" | "invitations";
	readonly plugin: string;
	readonly actions: readonly string[];
	/** The keys the use cases give; the entity cannot require another. */
	readonly given: readonly string[];
	readonly soft: string;
	readonly expires: string;
	readonly versioned: string;
}

const checkMembers = (repository: unknown, invalid: Refuse): void =>
	checkRows(
		{
			key: "members",
			plugin: "teamMember",
			actions: MEMBER_ACTIONS,
			given: MEMBER_KEYS,
			soft: "who left would keep the place of who comes back",
			expires: "an owner no read gives would leave a team without one",
			versioned:
				"a write of what was read before a change of role never brings the old one back",
		},
		repository,
		invalid,
	);

/** The entity of the invitations, checked with the key of the proven email. */
function invitationsOf(
	{ invitations, verified }: Partial<TeamSettings>,
	invalid: Refuse,
): object | undefined {
	if (verified !== undefined) {
		if (typeof verified !== "string") {
			invalid("verified must name a key of the accounts");
		}
		if (invitations === undefined) {
			invalid(
				"verified says who sees and accepts an invitation, and it has no invitations",
			);
		}
	}
	if (invitations === undefined) return undefined;
	checkRows(
		{
			key: "invitations",
			plugin: "teamInvitation",
			actions: INVITATION_ACTIONS,
			given: INVITATION_KEYS,
			soft: "one that was revoked would keep the place of the next",
			expires: "one that no read gives would keep the place of the next",
			versioned: "of two links sent for one invitation, the last one works",
		},
		invitations,
		invalid,
	);
	return entityOf(invitations);
}

function checkRows(rows: Rows, repository: unknown, invalid: Refuse): void {
	const { key, plugin, given } = rows;
	checkRepository(key, repository, rows.actions, invalid);
	const target = useCaseTargetOf(repository as AnyRepository, "teamOf");
	const { entity } = target;
	if (!hasPlugin(entity, plugin)) {
		invalid(
			`the entity of ${key} must have the ${plugin} plugin (plugins: (ctx) => [ctx.${plugin}])`,
		);
	}
	if (target.deletion !== "hard") {
		invalid(
			`the repository of ${key} deletes softly, and ${rows.soft}: use a hard one`,
		);
	}
	const { [EntitySettings]: settings } = entity as unknown as {
		readonly [EntitySettings]?: { readonly expires?: unknown };
	};
	if (settings?.expires !== undefined) {
		invalid(`the entity of ${key} declares expires, and ${rows.expires}`);
	}
	if (!isVersionedEntityClass(entity)) {
		invalid(
			`the entity of ${key} must be versioned (versioned: true), so that ${rows.versioned}`,
		);
	}
	const derived = derivedSourcesOf(entity);
	const extra = target.fields.filter(
		(plan) =>
			!plan.optional &&
			!given.includes(plan.key) &&
			!derived.has(plan.key) &&
			(plan.identity ? plan.key === "id" && !generatesIds(entity) : true),
	);
	if (extra.length > 0) {
		invalid(
			`the entity of ${key} requires ${extra.map((plan) => `"${plan.key}"`).join(", ")}, which nothing gives a new one: make it optional`,
		);
	}
}

/** The entity of a repository that was checked. */
const entityOf = (repository: unknown): AnyRepositoryEntity =>
	(
		inspectRepository(repository) as NonNullable<
			ReturnType<typeof inspectRepository>
		>
	).entity;

/** The entity of the API keys that end with who made them, checked. */
function keysOf(
	{ keys, context, teams }: Partial<TeamSettings>,
	invalid: Refuse,
): object | undefined {
	if (keys === undefined) return undefined;
	const info = isRepository(keys) ? inspectRepository(keys) : undefined;
	if (info === undefined || !hasPlugin(info.entity, "apiKey")) {
		return invalid(
			"keys must be a repository of an entity with the apiKey plugin (plugins: (ctx) => [ctx.apiKey])",
		);
	}
	if (info.scope?.context !== context) {
		invalid(
			`the repository of keys must have a scope with the context "${context}", which says the team of a key`,
		);
	}
	const missing = ["findMany", "update"].filter(
		(action) => !(info.actions as readonly string[]).includes(action),
	);
	if (missing.length > 0) {
		invalid(
			`the repository of keys lacks the action ${missing.map((action) => `"${action}"`).join(", ")}`,
		);
	}
	if (!isVersionedEntityClass(info.entity)) {
		invalid(
			"the entity of keys must be versioned (versioned: true), so that no other write undoes a revocation",
		);
	}
	const other = teamOfKeys(info.entity);
	if (other !== undefined) {
		invalid(
			`the team "${other.name}" ends the keys of the same entity, and a key is of one team`,
		);
	}
	const key = info.scope?.key as string;
	const types = [typeOfKey(info.entity, key), typeOfKey(entityOf(teams), "id")];
	if (types.every((type) => type !== undefined) && types[0] !== types[1]) {
		invalid(
			`"${key}" of the entity of keys is of the type ${types[0]}, and the id of a team ${types[1]}: no key would be found by its team`,
		);
	}
	const maker = freeKeyMakerOf(info.entity);
	if (maker !== undefined) {
		invalid(
			`"${maker}" makes keys of the same entity and names no team, so one made during a removal would stay: declare the team first, and give it as the option team of apiKeyCreate`,
		);
	}
	return info.entity;
}

/** The roles, copied and frozen, once they agree with `owner` and `manage`. */
function rolesOf(
	{ roles, owner, manage }: Partial<TeamSettings>,
	invalid: Refuse,
): TeamRoles {
	if (!isPlain(roles) || Object.keys(roles).length === 0) {
		return invalid("roles must give the scopes of each role by its name");
	}
	for (const [role, scopes] of Object.entries(roles)) {
		if (role === "" || role === "__proto__") {
			invalid(`"${role}" cannot be the name of a role`);
		}
		if (
			!Array.isArray(scopes) ||
			!scopes.every(isScopeToken) ||
			new Set(scopes).size !== scopes.length
		) {
			invalid(
				`the role "${role}" must be a list of distinct scopes, without spaces`,
			);
		}
	}
	if (typeof owner !== "string" || !Object.hasOwn(roles, owner)) {
		return invalid("owner must name one of its roles");
	}
	if (!isScopeToken(manage)) {
		return invalid("manage must be the scope that manages the members");
	}
	const held = roles[owner] as readonly string[];
	const lacking = [
		...new Set([manage, ...Object.values(roles).flat()] as string[]),
	].filter((scope) => !held.includes(scope));
	if (lacking.length > 0) {
		invalid(
			`the role that owns, "${owner}", lacks ${lacking.map((scope) => `"${scope}"`).join(", ")}: nobody gives a role with a scope they do not hold`,
		);
	}
	return Object.freeze(
		Object.fromEntries(
			Object.entries(roles).map(([role, scopes]) => [
				role,
				Object.freeze([...scopes]),
			]),
		),
	);
}
