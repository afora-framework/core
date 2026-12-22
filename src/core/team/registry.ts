import { idKeyOf } from "../entity/id";
import type { AnyTeam } from "./types/team.interface";

/** The team declared over each entity of members: one, or its roles would have two meanings. */
const teams = new WeakMap<object, AnyTeam>();

/** Records `team` as the one over the entity `members`; `false` when it has one. */
export function registerTeam(members: object, team: AnyTeam): boolean {
	if (teams.has(members)) return false;
	teams.set(members, team);
	return true;
}

/**
 * What says that an account is in a team, as one text: the unique key of a
 * member. It names the team, so it holds in a repository with a `scope` and
 * in one without; as JSON, `a:b` and `c` are not `a` and `b:c`.
 */
export const membershipOf = (
	team: string | number,
	account: string | number,
): string => JSON.stringify([idKeyOf(team), idKeyOf(account)]);

/** The scopes `role` holds in `team`: none for a role it does not declare. */
export function scopesOfRole(team: AnyTeam, role: unknown): readonly string[] {
	return typeof role === "string" && Object.hasOwn(team.roles, role)
		? (team.roles[role] as readonly string[])
		: [];
}
