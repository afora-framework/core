import { inspectRepository } from "../repository/state";
import { useCaseOriginOf } from "../use-case/plugin";
import type { AnyUseCaseClass } from "../use-case/use-case";
import { isTeam } from "./registry";
import type { AnyTeam, TeamDescription } from "./types/team.interface";

/** The team a use case of an application is made for, and the application that has it. */
interface NamedTeam {
	readonly team: AnyTeam;
	readonly from: string;
}

/**
 * The teams of the standard use cases `useCases`, by name, from the first
 * application that has one. `refuse` is told of two teams with one name: a
 * description, and an `afora.json`, tell them apart by it.
 */
export function teamsIn(
	useCases: Iterable<{ readonly value: unknown; readonly from: string }>,
	refuse?: (name: string) => never,
): ReadonlyMap<string, NamedTeam> {
	const teams = new Map<string, NamedTeam>();
	for (const { value, from } of useCases) {
		const team = useCaseOriginOf(value as AnyUseCaseClass)?.options.team;
		if (!isTeam(team)) continue;
		const known = teams.get(team.name);
		if (known === undefined) teams.set(team.name, { team, from });
		else if (known.team !== team) refuse?.(team.name);
	}
	return teams;
}

/** `teams` as `describe` gives them; `repositories` has the name of each declaration. */
export function teamsDescriptionOf(
	teams: ReadonlyMap<string, NamedTeam>,
	repositories: ReadonlyMap<object, string>,
): { readonly teams?: Readonly<Record<string, TeamDescription>> } {
	if (teams.size === 0) return {};
	const nameOf = (repository: unknown) =>
		repositories.get(inspectRepository(repository)?.state as object) as string;
	return {
		teams: Object.fromEntries(
			[...teams].map(([name, { team, from }]) => [
				name,
				{
					from,
					teams: nameOf(team.teams),
					members: nameOf(team.members),
					accounts: nameOf(team.accounts),
					context: team.context,
					roles: team.roles,
					owner: team.owner,
					manage: team.manage,
					...(team.keys === undefined ? {} : { keys: nameOf(team.keys) }),
					...(team.invitations === undefined
						? {}
						: { invitations: nameOf(team.invitations) }),
					...(team.verified === undefined ? {} : { verified: team.verified }),
				},
			]),
		),
	};
}
