/**
 * Teams (`docs/teams.md` of `@afora/core`): what an entity with the plugin
 * `teamMember` refuses, as the core does. An `afora.json` does not declare a
 * team yet, so it is told of the use cases that need one.
 */
import type { Decl } from "./scope";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

/** The standard use cases of a team, whose option `team` a spec cannot give. */
const OF_TEAM = ["teamCreate", "teamRole", "teamRemove"];
/** Whether the standard use case `name` is one of a team. */
export const isOfTeam = (name: unknown): name is string =>
	OF_TEAM.includes(name as string);
/** Those that would go around its rules, whatever the repository. */
const AROUND_TEAM = ["create", "register", "apiKeyCreate", "restore", "delete"];

/** Checks a standard use case over the members of a team. */
export function checkTeam(
	spec: Json,
	entity: Decl | undefined,
	repository: Decl | undefined,
	invalid: (key: string | undefined, message: string) => void,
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
