/**
 * Teams (`docs/teams.md` of `@afora/core`): the top-level `teams`, the
 * standard use cases that name one, and what an entity with the plugin
 * `teamMember` refuses. The rules are those the core holds at declaration,
 * told before anything is generated.
 */
import { fieldsOfDecl } from "./graph";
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
const OF_TEAM = ["teamCreate", "teamRole", "teamRemove"];
/** Whether the standard use case `name` is one of a team. */
export const isOfTeam = (name: unknown): name is string =>
	OF_TEAM.includes(name as string);
/** Those that would go around its rules, whatever the repository. */
const AROUND_TEAM = ["create", "register", "apiKeyCreate", "restore", "delete"];

const TEAM_KEYS = [
	"teams",
	"members",
	"accounts",
	"context",
	"roles",
	"owner",
	"manage",
];
/** The keys the use cases give a member; the entity cannot let anyone change them. */
const MEMBER_KEYS = ["teamId", "memberId", "role", "membership"];

/** What each repository of a team must declare. */
export const TEAM_ACTIONS = {
	teams: ["findById"],
	members: ["findMany", "count", "create", "update", "delete"],
	accounts: ["findById"],
} as const;
type TeamRepository = keyof typeof TEAM_ACTIONS;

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

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const quoted = (names: readonly string[]): string =>
	names.map((name) => `"${name}"`).join(", ");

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
				`"teams" is teams by name: { "Crew": { ${quoted(TEAM_KEYS)} } }.`,
			),
		);
	}
	const known = new Map<string, TeamDecl>();
	/** By entity of members, the team it has. */
	const members = new Map<string, string>();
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

/** The entity of the repository `name`, when both are declared. */
function entityOf(name: unknown, scope: Scope): Decl | undefined {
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
		report([], `A team is { ${quoted(TEAM_KEYS)} }.`);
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
		checkRepository(key, team[key], scope, path, issues);
	}
	const entity = entityOf(team.members, scope);
	if (entity !== undefined) {
		checkMembers(entity, scope.decls.get(String(team.members)) as Decl, report);
	}
	if (typeof team.context !== "string" || !isIdentifier(team.context)) {
		report(
			["context"],
			'"context" is required: the context key that says the team of a call, e.g. "workspaceId".',
		);
	}
	checkRoles(team, report);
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
	if (found.spec.scope !== undefined) {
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

/** What the core asks of the entity of the members and of its repository. */
function checkMembers(entity: Decl, repository: Decl, report: Report): void {
	const { name, spec } = entity;
	const refuse = (message: string) => report(["members"], message);
	if (!stringsOf(spec.plugins).includes("teamMember")) {
		refuse(
			`"${name}", the entity of the members, needs the plugin "teamMember".`,
		);
		return;
	}
	if (repository.spec.deletion === "soft") {
		refuse(
			`"${repository.name}" deletes softly, and who left would keep the place of who comes back: use a hard deletion.`,
		);
	}
	if (spec.expires !== undefined) {
		refuse(
			`"${name}" declares "expires", and an owner no read gives would leave a team without one.`,
		);
	}
	if (spec.versioned !== true) {
		refuse(
			`"${name}" must be versioned ("versioned": true), so that a write of what was read before a change of role never brings the old one back.`,
		);
	}
	const changed = stringsOf(spec.change).filter((key) =>
		MEMBER_KEYS.includes(key),
	);
	if (changed.length > 0) {
		refuse(
			`"${name}" lists ${quoted(changed)} in "change", which the standard update would take from its input.`,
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
			`"${name}" requires ${quoted(extra)}, which nothing gives a new member: make it optional.`,
		);
	}
	if (spec.id === "key") {
		refuse(
			`"${name}" has the "id" "key", which nothing gives a new member: use "uuid" or "serial".`,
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

/** What the use cases of a team name themselves, besides `repository`. */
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
	if (!isOfTeam(generic)) return;
	const options = isObject(spec.options) ? spec.options : {};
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
	const { teams, context } = team.spec;
	if (typeof teams === "string" && teams !== spec.repository) {
		invalid(
			"team",
			`The team "${team.name}" is of "${teams}", and this use case is of "${String(spec.repository)}".`,
		);
	}
	const hooked = isObject(options.dependencies) ? options.dependencies : {};
	for (const name of OWN_DEPENDENCIES) {
		if (Object.hasOwn(hooked, name)) {
			invalid(
				"dependencies",
				`"${name}" is a name the use case gives its own dependency.`,
			);
		}
	}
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
	if (isObject(tenant) && tenant.context !== context) {
		invalidAccess(
			["tenant", "context"],
			`"tenant" reads the tenant from "${String(tenant.context)}", and the team "${team.name}" from "${String(context)}": name that key.`,
		);
	}
}

/** Checks a standard use case over the members of a team. */
export function checkOverMembers(
	spec: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	invalid: Invalid,
): void {
	const generic = String(spec.generic);
	const plugins = entity?.kind === "entity" ? entity.spec.plugins : undefined;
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
	const team =
		isOfTeam(spec.generic) && typeof name === "string"
			? scope.teams.get(name)?.spec
			: undefined;
	return isObject(team) ? stringsOf([team.members, team.accounts]) : [];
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
