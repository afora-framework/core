import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { isIdValue } from "../entity/id";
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

/** The id of the account `subject` names, as the accounts of `team` store it. */
export const accountIdOf = (
	team: AnyTeam,
	subject: unknown,
	source: string,
): Id | undefined => idIn(team.accounts, subject, source);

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
