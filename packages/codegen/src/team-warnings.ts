/**
 * What is valid about a team and most likely not what was meant, for
 * `specWarnings`: scopes no member can hold, and roles no sink reads.
 */

import type { Decl, Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { closestTo } from "./suggest";
import { stringsOf } from "./team";

type Json = Record<string, unknown>;

/** The start of the scopes that only the plan of a tenant gives. */
export const PLAN_SCOPE = "plan:";

/** The entries of the formula `planned` on the entity of `teams`. */
function plannedOf(teams: unknown, scope: Scope): readonly Json[] {
	const repository = scope.decls.get(String(teams));
	const formulas = scope.decls.get(String(repository?.spec.entity))?.spec
		.formulas;
	return (Array.isArray(formulas) ? formulas : []).filter(
		(entry): entry is Json => isObject(entry) && entry.use === "planned",
	);
}

/** Whether the tenant of a team of the spec gives scopes by its plan. */
export const givesPlanScopes = (scope: Scope): boolean =>
	[...scope.teams.values()].some(
		({ spec }) => isObject(spec) && plannedOf(spec.teams, scope).length > 0,
	);

/**
 * The scopes `plan:<flag>` that the plans of the tenant give every member:
 * the formula `planned` of `@afora/payments/plans`, on the entity of `teams`.
 */
function planScopesOf(teams: unknown, scope: Scope): string[] {
	return plannedOf(teams, scope).flatMap((entry) => {
		if (!isObject(entry.plans)) return [];
		return Object.values(entry.plans).flatMap((plan) =>
			stringsOf(isObject(plan) ? plan.flags : undefined).map(
				(flag) => `${PLAN_SCOPE}${flag}`,
			),
		);
	});
}

interface Crew {
	readonly name: string;
	readonly scopes: readonly string[];
}

/** The teams of the spec, and of those it extends, by the context key that says the team of a call. */
function crewsOf(scope: Scope): {
	readonly byName: ReadonlyMap<string, Crew>;
	readonly byContext: ReadonlyMap<string, readonly Crew[]>;
} {
	const byName = new Map<string, Crew>();
	const byContext = new Map<string, Crew[]>();
	for (const { name, spec } of scope.teams.values()) {
		if (!isObject(spec) || !isObject(spec.roles)) continue;
		const scopes = [
			...Object.values(spec.roles).flatMap(stringsOf),
			...planScopesOf(spec.teams, scope),
		];
		const crew = { name, scopes: [...new Set(scopes)] };
		byName.set(name, crew);
		const context = String(spec.context);
		byContext.set(context, [...(byContext.get(context) ?? []), crew]);
	}
	return { byName, byContext };
}

const tenantOf = (useCase: Json): string | undefined => {
	const { access } = useCase;
	return isObject(access) &&
		isObject(access.tenant) &&
		typeof access.tenant.context === "string"
		? access.tenant.context
		: undefined;
};

/**
 * `team_scope_without_role`: a scope asked for in a team, or that its API
 * keys may have, which no role of the team has.
 */
export function scopesWithoutRole(scope: Scope): SpecIssue[] {
	const { byName, byContext } = crewsOf(scope);
	if (byName.size === 0) return [];
	const unheld = (
		scopes: unknown,
		crews: readonly Crew[],
		path: readonly (string | number)[],
		effect: string,
	): SpecIssue[] => {
		const held = crews.flatMap((crew) => crew.scopes);
		const names = crews.map(({ name }) => `"${name}"`).join(" or ");
		return (Array.isArray(scopes) ? scopes : []).flatMap((item, index) => {
			if (typeof item !== "string" || held.includes(item)) return [];
			const [near] = closestTo(item, held);
			return [
				{
					path: [...path, index],
					code: "team_scope_without_role",
					message: `No role of the team ${names} has the scope "${item}", ${effect}.${near === undefined ? "" : ` Did you mean "${near}"?`}`,
				},
			];
		});
	};
	return [...scope.decls.values()].flatMap(({ kind, name, spec, via }) => {
		if (kind !== "useCase" || via !== undefined) return [];
		const at = ["useCases", name];
		const asked = byContext.get(tenantOf(spec) ?? "");
		const options = isObject(spec.options) ? spec.options : {};
		const team = byName.get(String(options.team));
		return [
			...(asked === undefined
				? []
				: unheld(
						(spec.access as Json).scopes,
						asked,
						[...at, "access", "scopes"],
						"so only a token that holds it everywhere gets in",
					)),
			...(spec.generic === "apiKeyCreate" && team !== undefined
				? unheld(
						options.scopes,
						[team],
						[...at, "options", "scopes"],
						"so no member can give it to a key",
					)
				: []),
		];
	});
}

/** The use cases `output` serves, by the commands it lists. */
function servedBy(output: Decl, scope: Scope): readonly Decl[] {
	return stringsOf(output.spec.commands).flatMap((command) => {
		const held = scope.decls.get(command);
		if (held?.kind !== "command" || !isObject(held.spec.useCases)) return [];
		return stringsOf(Object.values(held.spec.useCases)).flatMap(
			(name) => scope.decls.get(name) ?? [],
		);
	});
}

/**
 * `team_roles_not_read`: a sink that reads tokens and serves operations that
 * ask for scopes in a team, and nothing gives a member those of their role.
 */
export function rolesNotRead(scope: Scope): SpecIssue[] {
	const { byContext } = crewsOf(scope);
	if (byContext.size === 0) return [];
	return [...scope.decls.values()].flatMap((output) => {
		const { pipe } = output.spec;
		if (output.kind !== "output" || output.via !== undefined) return [];
		const asking = servedBy(output, scope).find(({ spec }) => {
			const context = tenantOf(spec);
			return (
				context !== undefined &&
				byContext.has(context) &&
				stringsOf((spec.access as Json).scopes).length > 0
			);
		});
		if (asking === undefined || !Array.isArray(pipe)) return [];
		return pipe.flatMap((stage, index) => {
			const options = isObject(stage) ? stage.options : undefined;
			const auth = isObject(options) ? options.auth : undefined;
			if (
				!isObject(auth) ||
				!isObject(auth.jwt) ||
				auth.jwt.tenants !== undefined ||
				auth.team !== undefined
			) {
				return [];
			}
			return [
				{
					path: ["outputs", output.name, "pipe", index, "options", "auth"],
					code: "team_roles_not_read",
					message: `"${asking.name}" asks for scopes in a team, and nothing here says the role of a member, so each of them gets a 403: add "team": { "repository": "<its members>" }, or name in "jwt.tenants" the claim that holds the scopes by team.`,
				},
			];
		});
	});
}

/** Those that read the member who calls in the team of the call; the others are of who is in none yet. */
const CHECKING: ReadonlySet<unknown> = new Set([
	"teamInvite",
	"teamRole",
	"teamRemove",
	"apiKeyCreate",
]);

/** The context key that a use case of a team checks itself, whatever a header says. */
export function checkedByTeam(useCase: Json, scope: Scope): unknown {
	const { generic, options } = useCase;
	if (!isObject(options) || !CHECKING.has(generic)) {
		return undefined;
	}
	const team = scope.teams.get(String(options.team))?.spec;
	return isObject(team) ? team.context : undefined;
}
