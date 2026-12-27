/**
 * Teams (`docs/teams.md` of `@afora/core`): the top-level `teams`, the
 * standard use cases that name one, and what an entity with the plugin
 * `teamMember` refuses. The rules are those the core holds at declaration,
 * told before anything is generated.
 */

import { isProvenEmail, provenEmailMessage } from "./email-link";
import { fieldsOfDecl } from "./graph";
import { namesInviter } from "./invite-message";
import { specsOf } from "./jobs";
import { deriveOf } from "./record-derive";
import { type Decl, issue, type Scope } from "./scope";
import { isDeclarationName, isIdentifier, isObject } from "./spec/field";
import type { ResolvedSpec, SpecIssue, TeamSpec } from "./spec/types";

type Json = Readonly<Record<string, unknown>>;

/** A team of the spec, or of one it extends. */
export interface TeamDecl {
	readonly name: string;
	/** As written (compared by identity to tell two apart). */
	readonly spec: unknown;
	/** The label of the spec that declares it. */
	readonly origin: string;
	/** For an inherited team: the reference of the extended spec it comes through. */
	readonly via?: string;
}

/** The standard use cases of a team, which name it in the option `team`. */
const OF_TEAM = [
	"teamCreate",
	"teamInvite",
	"teamInviteSend",
	"teamInvitations",
	"teamJoin",
	"teamRole",
	"teamRemove",
];
/** Those that need the invitations of the team. */
const OF_INVITATION = OF_TEAM.slice(1, 5);
/** Whether the standard use case `name` takes the option `team`. */
export const namesTeam = (name: unknown): boolean =>
	isOfTeam(name) || name === "apiKeyCreate";
/** Whether the standard use case `name` is one of a team. */
export const isOfTeam = (name: unknown): name is string =>
	OF_TEAM.includes(name as string);
/** Those that would go around its rules, whatever the repository. */
const AROUND_TEAM = [
	"create",
	"register",
	"apiKeyCreate",
	"restore",
	"delete",
	"import",
	"importRun",
];

function quoted(names: readonly string[]): string {
	return names.map((name) => `"${name}"`).join(", ");
}

const TEAM_KEYS = [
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
const REQUIRED = quoted(TEAM_KEYS.slice(0, 7));

/** What each repository of a team must declare. */
export const TEAM_ACTIONS = {
	teams: ["findById"],
	members: ["findMany", "count", "create", "update", "delete"],
	accounts: ["findById"],
	keys: ["findMany", "update"],
	invitations: ["findById", "findMany", "create", "update", "delete"],
} as const;
type TeamRepository = keyof typeof TEAM_ACTIONS;

/** The keys the store matches for the use cases of a team, by the repository of each: none is encrypted. */
const READS: Partial<Record<TeamRepository, readonly string[]>> = {
	members: ["teamId", "role"],
	invitations: ["teamId", "email", "invitedBy"],
	keys: ["createdBy"],
};

/** Every team in scope, inherited ones first; a name may come twice. */
function teamDeclsOf(
	spec: Json,
	extended: ReadonlyMap<string, ResolvedSpec>,
): TeamDecl[] {
	const found: TeamDecl[] = [];
	const add = (teams: unknown, origin: string, via?: string) => {
		if (!isObject(teams)) return;
		for (const [name, team] of Object.entries(teams)) {
			// The same spec may be reached through two.
			if (found.some((other) => other.name === name && other.spec === team)) {
				continue;
			}
			found.push({
				name,
				spec: team,
				origin,
				...(via === undefined ? {} : { via }),
			});
		}
	};
	for (const [ref, resolved] of extended) {
		for (const { label, spec: inherited } of specsOf(
			new Map([[ref, resolved]]),
		)) {
			add(inherited.teams, label, ref);
		}
	}
	add(spec.teams, typeof spec.name === "string" ? spec.name : "this spec");
	return found;
}

/** The teams in scope by name, for `scopeOf`. */
export function teamsInScope(
	spec: Json,
	extended: ReadonlyMap<string, ResolvedSpec>,
): Map<string, TeamDecl> {
	return new Map(teamDeclsOf(spec, extended).map((team) => [team.name, team]));
}

export const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** A scope token (RFC 6749, 3.3), as the core asks: not empty, without a space or a control character. */
const isScopeToken = (scope: unknown): scope is string =>
	typeof scope === "string" &&
	scope !== "" &&
	[...scope].every((character) => {
		const code = character.codePointAt(0) as number;
		return code > 0x20 && code !== 0x7f;
	});

type Report = (at: readonly string[], message: string, code?: string) => void;

/** Checks the top-level `teams`. */
export function checkTeams(
	spec: Json,
	scope: Scope,
	reserved: readonly string[],
	issues: SpecIssue[],
): void {
	const { teams } = spec;
	if (teams !== undefined && !isObject(teams)) {
		issues.push(
			issue(
				["teams"],
				"invalid_team",
				`"teams" is teams by name: { "Crew": { ${REQUIRED} } }.`,
			),
		);
	}
	const known = new Map<string, TeamDecl>();
	/** By entity of members, the team it has. */
	const members = new Map<string, string>();
	/** By entity of invitations, the team they are to. */
	const invited = new Map<string, string>();
	/** By entity of API keys, the team that ends them. */
	const keys = new Map<string, string>();
	for (const team of teamDeclsOf(spec, scope.extended)) {
		const own = team.via === undefined;
		const path = own ? ["teams", team.name] : ["extends"];
		const other = known.get(team.name) ?? scope.decls.get(team.name);
		if (other !== undefined) {
			issues.push(
				issue(
					path,
					own ? "name_collision" : "extends_conflict",
					`"${team.name}" is declared by "${other.origin}" and is a team of "${team.origin}"; names are shared by every kind of declaration. Rename one of them.`,
				),
			);
		} else known.set(team.name, team);
		if (own) checkTeam(team, scope, reserved, issues);
		if (!isObject(team.spec)) continue;
		const ended = entityOf(team.spec.keys, scope)?.name;
		if (ended !== undefined) {
			const at = own ? [...path, "keys"] : path;
			const first = keys.get(ended);
			if (first === undefined) keys.set(ended, team.name);
			else {
				issues.push(
					issue(
						at,
						"invalid_team",
						`The team "${first}" ends the keys of "${ended}" already, and a key is of one team: give "${team.name}" an entity of its own.`,
					),
				);
			}
			for (const maker of freeMakersOf(ended, team, scope)) {
				issues.push(
					issue(
						at,
						"invalid_team",
						`"${maker.name}", of the extended spec "${maker.origin}", makes keys of "${ended}" and names no team, so a key made while its maker is removed would stay: give "${team.name}" keys of an entity of its own, or declare the team there.`,
					),
				);
			}
		}
		const invitation = entityOf(team.spec.invitations, scope)?.name;
		if (invitation !== undefined) {
			const first = invited.get(invitation);
			if (first === undefined) invited.set(invitation, team.name);
			else {
				issues.push(
					issue(
						own ? [...path, "invitations"] : path,
						"invalid_team",
						`"${invitation}", the entity of the invitations of "${team.name}", already has the team "${first}": give each team an entity of its own.`,
					),
				);
			}
		}
		const entity = entityOf(team.spec.members, scope)?.name;
		if (entity === undefined) continue;
		const first = members.get(entity);
		if (first === undefined) members.set(entity, team.name);
		else {
			issues.push(
				issue(
					own ? [...path, "members"] : path,
					"invalid_team",
					`"${entity}", the entity of the members of "${team.name}", already has the team "${first}", and a role would then hold two lists of scopes: give each team an entity of its own.`,
				),
			);
		}
	}
}

/** The inherited `apiKeyCreate` over `entity` that name no team; those of this spec, and of the one of the team, are told where they are. */
const freeMakersOf = (
	entity: string,
	team: TeamDecl,
	scope: Scope,
): readonly Decl[] =>
	[...scope.decls.values()].filter(
		({ kind, spec, via, origin }) =>
			kind === "useCase" &&
			via !== undefined &&
			origin !== team.origin &&
			spec.generic === "apiKeyCreate" &&
			(!isObject(spec.options) || spec.options.team === undefined) &&
			entityOf(spec.repository, scope)?.name === entity,
	);

/** The entity of the repository `name`, when both are declared. */
export function entityOf(name: unknown, scope: Scope): Decl | undefined {
	const repository =
		typeof name === "string" ? scope.decls.get(name) : undefined;
	if (repository?.kind !== "repository") return undefined;
	const entity = scope.decls.get(String(repository.spec.entity));
	return entity?.kind === "entity" ? entity : undefined;
}

/** Checks one team. */
function checkTeam(
	{ name, spec: team }: TeamDecl,
	scope: Scope,
	reserved: readonly string[],
	issues: SpecIssue[],
): void {
	const path = ["teams", name];
	const report: Report = (at, message, code = "invalid_team") =>
		issues.push(issue([...path, ...at], code, message));
	if (!isDeclarationName(name)) {
		report(
			[],
			`"${name}" is not a valid name of a team: use PascalCase (letters and digits, starting with a capital).`,
			"invalid_name",
		);
		return;
	}
	if (reserved.includes(name)) {
		report(
			[],
			`"${name}" is exported by @afora/core (or is "App" or "Providers") and the generated code imports or exports it. Pick another name.`,
			"reserved_name",
		);
		return;
	}
	if (!isObject(team)) {
		report([], `A team is { ${REQUIRED} }.`);
		return;
	}
	for (const key of Object.keys(team)) {
		if (TEAM_KEYS.includes(key)) continue;
		issues.push(
			issue(
				[...path, key],
				"unknown_key",
				`"${key}" is not valid here. Valid keys: ${TEAM_KEYS.join(", ")}.`,
				{ name: key, among: TEAM_KEYS },
			),
		);
	}
	for (const key of Object.keys(TEAM_ACTIONS) as TeamRepository[]) {
		if ((key === "keys" || key === "invitations") && team[key] === undefined) {
			continue;
		}
		checkRepository(key, team[key], scope, path, issues);
		const held = entityOf(team[key], scope);
		const encrypted = READS[key]?.find((read) =>
			stringsOf(held?.spec.encrypted).includes(read),
		);
		if (encrypted !== undefined) {
			report(
				[key],
				`"${encrypted}" of "${held?.name}" is encrypted, and the store has to match it: take it out of "encrypted".`,
			);
		}
	}
	const entity = entityOf(team.members, scope);
	if (entity !== undefined) {
		checkRows(
			MEMBERS,
			entity,
			scope.decls.get(String(team.members)) as Decl,
			report,
		);
	}
	checkInvitations(team, scope, report);
	if (typeof team.context !== "string" || !isIdentifier(team.context)) {
		report(
			["context"],
			'"context" is required: the context key that says the team of a call, e.g. "workspaceId".',
		);
	}
	checkKeys(team, scope, report);
	checkRoles(team, report);
}

/** The types of a key that a number, or a text, never fits. */
const TEXTS = ["string", "text", "id", "uuid", "key", "slug"];
const NUMBERS = ["integer", "number"];

/** What the core asks of the repository of the keys of a team, and of who makes them. */
function checkKeys(team: Json, scope: Scope, report: Report): void {
	const repository = scope.decls.get(String(team.keys));
	const entity = entityOf(team.keys, scope);
	if (repository === undefined || entity === undefined) return;
	const refuse = (message: string) => report(["keys"], message);
	if (!stringsOf(entity.spec.plugins).includes("apiKey")) {
		refuse(
			`"${entity.name}", the entity of the keys, needs the plugin "apiKey".`,
		);
		return;
	}
	const held = repository.spec.scope;
	if (!isObject(held) || held.context !== team.context) {
		refuse(
			`"${repository.name}" needs a "scope" with the context "${String(team.context)}", which says the team of a key.`,
		);
	}
	const tenant = isObject(held)
		? fieldsOfDecl(entity)?.[String(held.key)]
		: undefined;
	const teams = entityOf(team.teams, scope);
	if (tenant?.kind === "type" && teams !== undefined) {
		const wrong = teams.spec.id === "serial" ? TEXTS : NUMBERS;
		if (wrong.includes(tenant.type)) {
			refuse(
				`"${String((held as Json).key)}" of "${entity.name}" is of the type "${tenant.type}", and never the id of a "${teams.name}".`,
			);
		}
	}
	if (entity.spec.versioned !== true) {
		refuse(
			`"${entity.name}" must be versioned ("versioned": true), so that no other write undoes a revocation.`,
		);
	}
}

function checkRepository(
	key: TeamRepository,
	name: unknown,
	scope: Scope,
	path: readonly string[],
	issues: SpecIssue[],
): void {
	const found = typeof name === "string" ? scope.decls.get(name) : undefined;
	const at = [...path, key];
	if (found?.kind !== "repository") {
		issues.push(
			issue(
				at,
				found ? "wrong_kind" : "unknown_repository",
				found
					? `"${found.name}" is a ${found.kind}; "${key}" names a repository.`
					: `"${key}" must name a declared repository${typeof name === "string" ? ` ("${name}" is not)` : ""}.`,
				{
					name,
					among: [...scope.decls.values()]
						.filter(({ kind }) => kind === "repository")
						.map((decl) => decl.name),
				},
			),
		);
		return;
	}
	if (key !== "keys" && found.spec.scope !== undefined) {
		issues.push(
			issue(
				at,
				"invalid_team",
				`"${found.name}" has a "scope", and the use cases of a team also run before a call is in one: name a repository without it, beside the scoped one.`,
			),
		);
	}
	const { actions } = found.spec;
	if (!Array.isArray(actions)) return;
	const missing = TEAM_ACTIONS[key].filter(
		(action) => !actions.includes(action),
	);
	if (missing.length > 0) {
		issues.push(
			issue(
				at,
				"invalid_team",
				`"${found.name}" lacks the action ${quoted(missing)}, which a team needs of its "${key}".`,
			),
		);
	}
}

/** What the rows of a repository of a team are, as `checkRows` tells of them. */
interface Rows {
	readonly key: "members" | "invitations";
	readonly plugin: string;
	readonly one: string;
	readonly soft: string;
	readonly expires: string;
	readonly versioned: string;
}
const MEMBERS: Rows = {
	key: "members",
	plugin: "teamMember",
	one: "a new member",
	soft: "who left would keep the place of who comes back",
	expires: "an owner no read gives would leave a team without one",
	versioned:
		"a write of what was read before a change of role never brings the old one back",
};
const INVITATIONS: Rows = {
	key: "invitations",
	plugin: "teamInvitation",
	one: "a new invitation",
	soft: "one that was revoked would keep the place of the next",
	expires: "one that no read gives would keep the place of the next",
	versioned: "of two links sent for one invitation, the last one works",
};

/** What the core asks of the invitations of a team, and of the key of the proven email. */
function checkInvitations(team: Json, scope: Scope, report: Report): void {
	const { invitations, verified } = team;
	const entity = entityOf(invitations, scope);
	if (entity !== undefined) {
		checkRows(
			INVITATIONS,
			entity,
			scope.decls.get(String(invitations)) as Decl,
			report,
		);
	}
	if (verified === undefined) return;
	const accounts = entityOf(team.accounts, scope);
	if (invitations === undefined) {
		report(
			["verified"],
			'"verified" says who sees and accepts an invitation, and the team has no "invitations".',
		);
	} else if (accounts !== undefined && !isProvenEmail(verified, accounts)) {
		report(["verified"], provenEmailMessage(accounts));
	}
}

/** What the core asks of the entity of the members, or of the invitations, and of its repository. */
function checkRows(
	rows: Rows,
	entity: Decl,
	repository: Decl,
	report: Report,
): void {
	const { name, spec } = entity;
	const refuse = (message: string) => report([rows.key], message);
	if (!stringsOf(spec.plugins).includes(rows.plugin)) {
		refuse(
			`"${name}", the entity of the ${rows.key}, needs the plugin "${rows.plugin}".`,
		);
		return;
	}
	if (repository.spec.deletion === "soft") {
		refuse(
			`"${repository.name}" deletes softly, and ${rows.soft}: use a hard deletion.`,
		);
	}
	if (spec.expires !== undefined) {
		refuse(`"${name}" declares "expires", and ${rows.expires}.`);
	}
	if (spec.versioned !== true) {
		refuse(
			`"${name}" must be versioned ("versioned": true), so that ${rows.versioned}.`,
		);
	}
	const derived = deriveOf(spec);
	const extra = Object.entries(fieldsOfDecl(entity) ?? {})
		.filter(
			([key, field]) =>
				isObject(spec.fields) &&
				Object.hasOwn(spec.fields, key) &&
				field.optional !== true &&
				field.kind !== "sequence" &&
				!Object.hasOwn(derived, key),
		)
		.map(([key]) => key);
	if (extra.length > 0) {
		refuse(
			`"${name}" requires ${quoted(extra)}, which nothing gives ${rows.one}: make it optional.`,
		);
	}
	if (spec.id === "key") {
		refuse(
			`"${name}" has the "id" "key", which nothing gives ${rows.one}: use "uuid" or "serial".`,
		);
	}
}

/** Checks that the roles agree with `owner` and `manage`. */
function checkRoles({ roles, owner, manage }: Json, report: Report): void {
	if (!isObject(roles) || Object.keys(roles).length === 0) {
		report(
			["roles"],
			'"roles" gives the scopes of each role by its name: { "owner": ["members:manage"], "reader": [] }.',
		);
		return;
	}
	let sound = true;
	for (const [role, scopes] of Object.entries(roles)) {
		if (role === "" || role === "__proto__") {
			report(["roles"], `"${role}" cannot be the name of a role.`);
		}
		if (
			!Array.isArray(scopes) ||
			!scopes.every(isScopeToken) ||
			new Set(scopes).size !== scopes.length
		) {
			sound = false;
			report(
				["roles", role],
				`"${role}" must be a list of distinct scopes, without spaces.`,
			);
		}
	}
	if (typeof owner !== "string" || !Object.hasOwn(roles, owner)) {
		sound = false;
		report(
			["owner"],
			`"owner" must name one of the roles: ${quoted(Object.keys(roles))}.`,
		);
	}
	if (!isScopeToken(manage)) {
		sound = false;
		report(["manage"], '"manage" must be the scope that manages the members.');
	}
	if (!sound) return;
	const held = roles[owner as string] as readonly string[];
	const lacking = [
		...new Set([manage, ...Object.values(roles).flat()] as string[]),
	].filter((scope) => !held.includes(scope));
	if (lacking.length > 0) {
		report(
			["roles", owner as string],
			`"${String(owner)}", the role that owns, lacks ${quoted(lacking)}: nobody gives a role with a scope they do not hold.`,
		);
	}
}

/** What the use cases of a team name themselves, besides `repository` and the `keys` and `invitations` of a team with them. */
const OWN_DEPENDENCIES = ["members", "accounts"];

type Invalid = (key: string | undefined, message: string) => void;

/** Checks the option `team` and the `access` of a use case of a team. */
export function checkTeamUseCase(
	spec: Json,
	scope: Scope,
	invalid: Invalid,
	invalidAccess: (at: readonly string[], message: string) => void,
): void {
	const { generic } = spec;
	if (!namesTeam(generic)) return;
	const options = isObject(spec.options) ? spec.options : {};
	const ofKeys = generic === "apiKeyCreate";
	if (ofKeys) {
		const entity = entityOf(spec.repository, scope);
		const ending = [...scope.teams.values()].find(
			({ spec: team }) =>
				isObject(team) &&
				entity !== undefined &&
				entityOf(team.keys, scope) === entity,
		);
		if (options.team === undefined) {
			if (ending !== undefined) {
				invalid(
					"team",
					`The team "${ending.name}" ends these keys with who made them: add "team": "${ending.name}", or a key made while its maker is removed would stay.`,
				);
			}
			return;
		}
	}
	const team =
		typeof options.team === "string"
			? scope.teams.get(options.team)
			: undefined;
	if (team === undefined) {
		invalid(
			"team",
			`"team" must name a team of "teams"${scope.teams.size === 0 ? "" : `: ${quoted([...scope.teams.keys()])}`}.`,
		);
		return;
	}
	if (!isObject(team.spec)) return;
	const { teams, keys, context } = team.spec;
	if (
		OF_INVITATION.includes(String(generic)) &&
		team.spec.invitations === undefined
	) {
		invalid(
			"team",
			`The team "${team.name}" has no "invitations": name their repository there.`,
		);
		return;
	}
	if (ofKeys) {
		if (keys !== spec.repository) {
			invalid(
				"team",
				`The team "${team.name}" does not have "${String(spec.repository)}" as "keys".`,
			);
		}
	} else if (typeof teams === "string" && teams !== spec.repository) {
		invalid(
			"team",
			`The team "${team.name}" is of "${teams}", and this use case is of "${String(spec.repository)}".`,
		);
	}
	const hooked = isObject(options.dependencies) ? options.dependencies : {};
	const own =
		generic === "teamCreate"
			? [
					...OWN_DEPENDENCIES,
					...(team.spec.invitations === undefined ? [] : ["invitations"]),
				]
			: [
					...OWN_DEPENDENCIES,
					...(OF_INVITATION.includes(String(generic)) || keys === undefined
						? []
						: ["keys"]),
					...(team.spec.invitations === undefined ? [] : ["invitations"]),
				];
	for (const name of own) {
		if (Object.hasOwn(hooked, name)) {
			invalid(
				"dependencies",
				`"${name}" is a name the use case gives its own dependency.`,
			);
		}
	}
	// The run of a job: nobody calls it.
	if (generic === "teamInviteSend") return;
	const access = isObject(spec.access) ? spec.access : {};
	const callers = Object.entries(
		isObject(access.context) ? access.context : {},
	).filter(([, value]) => value === "subject");
	if (callers.length !== 1) {
		invalidAccess(
			[],
			`"${generic}" needs an "access" that fills one context key with who calls, { "context": { "userId": "subject" } }: the role of a caller the request names would be anyone's.`,
		);
	} else if (callers[0]?.[0] === context) {
		invalidAccess(
			["context", String(context)],
			`"${String(context)}" says the team of the call, not who calls: fill another key with "subject".`,
		);
	}
	const { tenant } = access;
	if (generic === "teamJoin" || generic === "teamInvitations") {
		if (tenant !== undefined) {
			invalidAccess(
				["tenant"],
				`"${generic}" is of who is not in the team yet, and "tenant" asks for a scope there: leave it out.`,
			);
		}
	} else if (isObject(tenant) && tenant.context !== context) {
		invalidAccess(
			["tenant", "context"],
			`"tenant" reads the tenant from "${String(tenant.context)}", and the team "${team.name}" from "${String(context)}": name that key.`,
		);
	}
}

/** The first repository of members or invitations with no scope of a team that `from` reaches by its relations. */
function openRelationOf(
	from: Decl | undefined,
	scope: Scope,
	seen = new Set<Decl>(),
): { readonly name: string; readonly plugin: string } | undefined {
	if (from === undefined || seen.has(from)) return undefined;
	seen.add(from);
	for (const name of stringsOf(from.spec.relations)) {
		const related = scope.decls.get(name);
		if (related?.kind !== "repository") continue;
		const entity = scope.decls.get(String(related.spec.entity));
		const plugin = stringsOf(entity?.spec.plugins).find((item) =>
			["teamMember", "teamInvitation"].includes(item),
		);
		const held = related.spec.scope;
		if (plugin && !(isObject(held) && held.key === "teamId")) {
			return { name, plugin };
		}
		const found = openRelationOf(related, scope, seen);
		if (found !== undefined) return found;
	}
	return undefined;
}

/** Checks a standard use case over the members or the invitations of a team. */
export function checkOverMembers(
	spec: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	scope: Scope,
	invalid: Invalid,
): void {
	const generic = String(spec.generic);
	const plugins = entity?.kind === "entity" ? entity.spec.plugins : undefined;
	if (generic === "restore" && stringsOf(plugins).includes("apiKey")) {
		invalid(
			undefined,
			`"${entity?.name}" has the plugin "apiKey", and a key that was deleted never works again: make another with "apiKeyCreate".`,
		);
	}
	const leak = openRelationOf(repository, scope);
	if (leak !== undefined) {
		invalid(
			undefined,
			`"${repository?.name}" reaches "${leak.name}" by its "relations", whose entity has the plugin "${leak.plugin}", and that repository gives the rows of every team: name one with "scope": { "key": "teamId", "context": "..." }.`,
		);
	}
	if (stringsOf(plugins).includes("teamInvitation")) {
		const held = repository?.spec.scope;
		if (AROUND_TEAM.includes(generic) && generic !== "delete") {
			invalid(
				undefined,
				`"${entity?.name}" has the plugin "teamInvitation": "teamInvite" makes an invitation, and checks the role its caller may give.`,
			);
		} else if (!isObject(held) || held.key !== "teamId") {
			invalid(
				undefined,
				`"${repository?.name}" gives the invitations of every team: use a repository with "scope": { "key": "teamId", "context": "..." }, or "teamInvitations" for those of the caller.`,
			);
		}
	}
	if (!Array.isArray(plugins) || !plugins.includes("teamMember")) return;
	if (AROUND_TEAM.includes(generic)) {
		invalid(
			undefined,
			`"${entity?.name}" has the plugin "teamMember": a member is made, given a role and removed by the use cases of its team, which keep an owner, and "${generic}" would go around them.`,
		);
		return;
	}
	const tenant = repository?.spec.scope;
	const owner = isObject(spec.options) ? spec.options.owner : undefined;
	if (isObject(tenant) && tenant.key === "teamId") return;
	if (isObject(owner) && owner.key === "memberId") return;
	invalid(
		undefined,
		`"${repository?.name}" gives the members of every team: use a repository with "scope": { "key": "teamId", "context": "..." }, or "owner": { "key": "memberId", "context": "..." } for the memberships of the caller.`,
	);
}

/** The repositories a use case of a team reads besides its own. */
export function repositoriesOfTeam(spec: Json, scope: Scope): string[] {
	const name = isObject(spec.options) ? spec.options.team : undefined;
	const { generic } = spec;
	const team =
		namesTeam(generic) && typeof name === "string"
			? scope.teams.get(name)?.spec
			: undefined;
	if (!isObject(team)) return [];
	const { teams, members, accounts, keys, invitations } = team;
	const changes = generic === "teamRole" || generic === "teamRemove";
	return stringsOf([
		...(generic === "teamInviteSend" && !namesInviter(spec.options as Json)
			? []
			: [accounts]),
		...(generic === "teamInviteSend" || generic === "teamInvitations"
			? []
			: [members]),
		...(generic === "apiKeyCreate" ? [teams] : []),
		...(changes ? [keys] : []),
		...(changes ||
		generic === "teamCreate" ||
		OF_INVITATION.includes(String(generic))
			? [invitations]
			: []),
	]);
}

/** The team whose members the repository `name` gives. */
const teamOfRepository = (name: unknown, scope: Scope): TeamDecl | undefined =>
	[...scope.teams.values()].find(
		({ spec }) => isObject(spec) && spec.members === name,
	);

/** The use cases an output serves: those of its `commands`, or of every one when it names none. */
export function servedBy(output: Json, scope: Scope): ReadonlySet<unknown> {
	const commands = Array.isArray(output.commands)
		? stringsOf(output.commands)
		: [...scope.decls.values()].flatMap(({ kind, name }) =>
				kind === "command" ? [name] : [],
			);
	return new Set(
		commands.flatMap((name) => {
			const useCases = scope.decls.get(name)?.spec.useCases;
			return isObject(useCases) ? Object.values(useCases) : [];
		}),
	);
}

/**
 * Checks `auth.team` of a sink: the repository of the members of a team, and
 * operations whose tenant is that team.
 */
export function checkTeamAuth(
	options: Json,
	output: Json,
	path: readonly (string | number)[],
	scope: Scope,
	issues: SpecIssue[],
): void {
	const auth = isObject(options.auth) ? options.auth : {};
	if (!isObject(auth.team)) return;
	const invalid = (message: string) =>
		issues.push(
			issue(
				[...path, "auth", "team", "repository"],
				"invalid_stage_options",
				message,
			),
		);
	const { repository } = auth.team;
	const team = teamOfRepository(repository, scope);
	if (team === undefined) {
		// One the spec does not declare may be given by the hooks of the sink.
		if (scope.decls.has(String(repository))) {
			invalid(
				`"${String(repository)}" is not the "members" of a team: name the one a team of "teams" has.`,
			);
		}
		return;
	}
	const { context } = team.spec as Json;
	for (const name of servedBy(output, scope)) {
		const access = scope.decls.get(String(name))?.spec.access;
		const tenant = isObject(access) ? access.tenant : undefined;
		if (isObject(tenant) && tenant.context !== context) {
			invalid(
				`"auth.team" reads who is in "${String(context)}", and the access of "${String(name)}" asks for the scopes in "${String(tenant.context)}".`,
			);
		}
	}
}

/**
 * What a sink with `auth.team` lacks: `team_without_authentication`, nothing
 * that says who calls, which the hooks of the sink may give; and
 * `team_without_keys`, API keys that outlive the member who made them.
 */
export function teamAuthWarnings(scope: Scope): SpecIssue[] {
	return [...scope.decls.values()].flatMap((output) => {
		if (output.kind !== "output" || output.via !== undefined) return [];
		const { pipe } = output.spec;
		return (Array.isArray(pipe) ? pipe : []).flatMap((stage, index) => {
			const options = isObject(stage) ? stage.options : undefined;
			const auth = isObject(options) ? options.auth : undefined;
			if (!isObject(auth) || !isObject(auth.team)) return [];
			const path = ["outputs", output.name, "pipe", index, "options", "auth"];
			const team = teamOfRepository(auth.team.repository, scope);
			return [
				...(auth.jwt === undefined
					? [
							{
								path,
								code: "team_without_authentication",
								message: `"auth.team" reads the role of who calls, and no "auth.jwt" says who that is${auth.apiKey === undefined ? "" : " (an API key is no member)"}: add it, or give an authenticator in the hooks of the sink.`,
							},
						]
					: []),
				...(auth.apiKey !== undefined &&
				isObject(team?.spec) &&
				team.spec.keys === undefined
					? [
							{
								path,
								code: "team_without_keys",
								message: `This output takes API keys, and the team "${team.name}" has no "keys": the keys of a member who is removed go on working. Name the scoped repository of the keys in "keys" of the team, unless they are not made by its members.`,
							},
						]
					: []),
			];
		});
	});
}

/** `teams` in its canonical form: by name, the keys of each in order, the roles as written. */
export function canonicalTeams(spec: Json): {
	teams?: Record<string, TeamSpec>;
} {
	const { teams } = spec;
	if (!isObject(teams) || Object.keys(teams).length === 0) return {};
	return {
		teams: Object.fromEntries(
			Object.keys(teams)
				.sort()
				.map((name) => {
					const team = teams[name];
					if (!isObject(team)) return [name, team as unknown as TeamSpec];
					const known = TEAM_KEYS.filter((key) => Object.hasOwn(team, key));
					const others = Object.keys(team).filter(
						(key) => !TEAM_KEYS.includes(key),
					);
					return [
						name,
						Object.fromEntries(
							[...known, ...others].map((key) => [
								key,
								structuredClone(team[key]),
							]),
						) as unknown as TeamSpec,
					];
				}),
		),
	};
}

/** The `teams` the application declares itself, from its description. */
export function describedTeams(description: {
	readonly name: string;
	readonly teams?: Readonly<Record<string, { readonly from: string }>>;
}): ReturnType<typeof canonicalTeams> {
	return canonicalTeams({
		teams: Object.fromEntries(
			Object.entries(description.teams ?? {})
				.filter(([, { from }]) => from === description.name)
				.map(([name, { from: _, ...team }]) => [name, team]),
		),
	});
}
