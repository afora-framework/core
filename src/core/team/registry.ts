import { idKeyOf } from "../entity/id";
import { Kind } from "../symbols/kind";
import type { AnyTeam, Team } from "./types/team.interface";

/** Whether `value` is a team made by `teamOf`. */
export function isTeam(value: unknown): value is Team {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { readonly [Kind]?: unknown })[Kind] === "team"
	);
}

/** The team declared over each entity of members: one, or its roles would have two meanings. */
const teams = new WeakMap<object, AnyTeam>();

/** The classes an entity with a team is made from: one of them has the same rows. */
const ancestors = new WeakSet<object>();

/** The classes `entity` extends, the nearest first. */
function* parentsOf(entity: object): Generator<object> {
	for (
		let parent = Object.getPrototypeOf(entity);
		typeof parent === "function" && parent !== Function.prototype;
		parent = Object.getPrototypeOf(parent)
	) {
		yield parent;
	}
}

/**
 * Records `team` as the one over the entity `members`; `false` when it, a
 * class it extends or one that extends it has a team already.
 */
export function registerTeam(members: object, team: AnyTeam): boolean {
	const parents = [...parentsOf(members)];
	if (
		ancestors.has(members) ||
		[members, ...parents].some((entity) => teams.has(entity))
	) {
		return false;
	}
	teams.set(members, team);
	for (const parent of parents) ancestors.add(parent);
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
