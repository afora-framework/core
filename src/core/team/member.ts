import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { idKeyOf, isIdValue } from "../entity/id";
import { coerceTextValues } from "../output/coerce";
import { parseField } from "../parse/parse";
import { inspectRepository } from "../repository/state";
import type { AnyRepository } from "../repository/types/repository.interface";
import { membershipOf } from "./registry";
import type { AnyTeam } from "./types/team.interface";

type Id = string | number;

/** What is read of a member, whatever else its entity has. */
export interface StoredMember {
	readonly teamId: Id;
	readonly memberId: Id;
	readonly role: string;
}

/**
 * `value` as an id of the entity of `repository`, given as text by a token or
 * a link. `undefined` for what cannot be one, such as the `apiKey:<Entity>:<id>` of a
 * key where ids are numbers.
 */
export function idIn(
	repository: AnyRepository,
	value: unknown,
	source: string,
): Id | undefined {
	const { blueprint } = (
		inspectRepository(repository) as NonNullable<
			ReturnType<typeof inspectRepository>
		>
	).entity;
	const given =
		typeof value === "string"
			? coerceTextValues(blueprint, { id: value }).id
			: value;
	const parsed = parseField(
		blueprint.properties.id as BlueprintField,
		given,
		["id"],
		source,
	);
	return parsed.issues === undefined && isIdValue(parsed.value)
		? parsed.value
		: undefined;
}

/**
 * Whether `id` is written as the rows of a team keep it, a UUID in lower
 * case. Where ids are any text, one that differs only in its case is another
 * row, and must not pass for the one the rows name.
 */
export const isKeptId = (id: Id): boolean =>
	typeof id === "number" || idKeyOf(id) === id;

/** The id of the row of `repository` that `value` names, as it stores it. */
export const keptIdIn = (
	repository: AnyRepository,
	value: unknown,
	source: string,
): Id | undefined => {
	const id = idIn(repository, value, source);
	return id !== undefined && isKeptId(id) ? id : undefined;
};

/** The id of the account `subject` names, as the accounts of `team` store it. */
export const accountIdOf = (
	team: AnyTeam,
	subject: unknown,
	source: string,
): Id | undefined => keptIdIn(team.accounts, subject, source);

/** The id of the tenant `value` names, as the tenants of `team` store it. */
export const teamIdOf = (
	team: AnyTeam,
	value: unknown,
	source: string,
): Id | undefined => keptIdIn(team.teams, value, source);

/**
 * The member `account` is of the team `teamId`, in one read of one row. It
 * names the team too: the unique index of a table made for a scoped
 * repository starts with it.
 */
export async function findMember<Member extends StoredMember>(
	members: { findMany(query: object): Promise<readonly Member[]> },
	teamId: Id,
	account: Id,
): Promise<Member | undefined> {
	if (!isKeptId(teamId) || !isKeptId(account)) return undefined;
	const membership = membershipOf(teamId, account);
	const [found] = await members.findMany({
		where: { teamId, membership },
		limit: 1,
	});
	// Compared here too: a store may match without regard to case.
	return found !== undefined &&
		membershipOf(found.teamId, found.memberId) === membership
		? found
		: undefined;
}
