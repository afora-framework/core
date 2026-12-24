import { idKeyOf } from "../entity/id";
import { recordedClassOf } from "../record/name";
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

/** What is known of an entity, of a class it extends, of one that extends it and of one that shares its name with it: they may have the same rows. */
class Lineage<Value> {
	readonly #own = new WeakMap<object, Value>();
	readonly #above = new WeakMap<object, Value>();

	exactly(entity: object): Value | undefined {
		return this.#own.get(entity);
	}

	find(entity: object): Value | undefined {
		for (const known of [entity, ...parentsOf(entity)]) {
			const value = this.#own.get(known);
			if (value !== undefined) return value;
		}
		// Then one that extends it, or that extends the same class with its name.
		return this.#above.get(entity) ?? this.#above.get(recordedClassOf(entity));
	}

	add(entity: object, value: Value): void {
		this.#own.set(entity, value);
		for (const parent of parentsOf(entity)) this.#above.set(parent, value);
	}
}

/** The team declared over each entity of members: one, or its roles would have two meanings. */
const teams = new Lineage<AnyTeam>();
/** The team of each entity of invitations: the role one gives is of one team. */
const invites = new Lineage<AnyTeam>();
/** The team that ends the keys of an entity with who made them. */
const endsKeys = new Lineage<AnyTeam>();
/** The `apiKeyCreate` over an entity that names no team, by its name. */
const freeMakers = new Lineage<string>();

/**
 * Records `team` as the one over the entity `members`; `false` when it, a
 * class it extends or one that extends it has a team already.
 */
export function registerTeam(members: object, team: AnyTeam): boolean {
	if (teams.find(members) !== undefined) return false;
	teams.add(members, team);
	return true;
}

/** Records `team` as the one over the entity `invitations`, as `registerTeam`. */
export function registerInvitationsOfTeam(
	invitations: object,
	team: AnyTeam,
): boolean {
	if (invites.find(invitations) !== undefined) return false;
	invites.add(invitations, team);
	return true;
}

/** The team whose members `entity` is. */
export const teamOfMembers = (entity: object): AnyTeam | undefined =>
	teams.exactly(entity);

/** Records that `team` ends the keys of `entity`. */
export const registerKeysOfTeam = (entity: object, team: AnyTeam): void =>
	endsKeys.add(entity, team);

/** The team that ends the keys of `entity`: whoever makes one names it. */
export const teamOfKeys = (entity: object): AnyTeam | undefined =>
	endsKeys.find(entity);

/** Records that the use case `name` makes keys of `entity` for no team. */
export const registerFreeKeyMaker = (entity: object, name: string): void =>
	freeMakers.add(entity, name);

/** The use case that makes keys of `entity` for no team, if one does. */
export const freeKeyMakerOf = (entity: object): string | undefined =>
	freeMakers.find(entity);

/**
 * What says that an account is in a team, or that an email is invited to it,
 * as one text: the unique key of a member and of an invitation. It names the team, so it holds in a repository with a `scope` and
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
