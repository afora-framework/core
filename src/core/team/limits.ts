import { pluginsOf } from "../record/plugin";
import type { AnyRecordPlugin } from "../record/types/plugin.interface";
import { inspectRepository } from "../repository/state";
import type { AnyTeam } from "./types/team.interface";

/** What a record plugin of a tenant says of the team it is: read from its row, never from a request. */
export interface TeamLimits<Tenant = unknown> {
	/** How many people the team takes: its members, and the open invitations. */
	readonly seats?: (tenant: Tenant) => number;
	/**
	 * Scopes every member holds in the team, besides those of their role. Each
	 * starts with `prefix`, and nothing else gives a scope that does: no role,
	 * no token, no API key.
	 */
	readonly scopes?: {
		readonly prefix: string;
		readonly of: (tenant: Tenant) => readonly string[];
	};
}

const limits = new WeakMap<object, TeamLimits>();

/**
 * Says what `plugin`, a record plugin of a tenant, decides of its team: how
 * many people it takes, and what its members may do besides their role. The
 * use cases of the team and `auth.team` of a sink read it from the row of the
 * team on each call. Gives the plugin back. Experimental.
 */
export function limitsTeam<Plugin extends AnyRecordPlugin>(
	plugin: Plugin,
	given: TeamLimits<InstanceType<Plugin["record"]>>,
): Plugin {
	limits.set(plugin, given as TeamLimits);
	return plugin;
}

const limitsOf = (team: Pick<AnyTeam, "teams">): readonly TeamLimits[] =>
	pluginsOf(inspectRepository(team.teams)?.entity).flatMap(
		(plugin) => limits.get(plugin) ?? [],
	);

/** How many people `tenant` takes; `undefined` for a team with no such limit. */
export function seatsOf(team: AnyTeam, tenant: unknown): number | undefined {
	const given = limitsOf(team).flatMap(({ seats }) =>
		seats === undefined ? [] : [seats(tenant)],
	);
	if (given.length === 0) return undefined;
	// What is no number takes nobody: a comparison with it would let anyone in.
	return Math.min(
		...given.map((seats) => (Number.isFinite(seats) ? seats : 0)),
	);
}

/** Whether the row of the team says how many people it takes. */
export const hasSeats = (team: AnyTeam): boolean =>
	limitsOf(team).some(({ seats }) => seats !== undefined);

/** The starts of the scopes that only the tenant gives. */
export const tenantPrefixesOf = (
	team: Pick<AnyTeam, "teams">,
): readonly string[] =>
	limitsOf(team).flatMap(({ scopes }) => scopes?.prefix ?? []);

/** The prefixes of the teams that were declared. */
const reserved = new Set<string>();

/** Records what only the row of a team of `team` gives, for whoever reads no team. */
export function reserveScopesOf(team: Pick<AnyTeam, "teams">): void {
	for (const prefix of tenantPrefixesOf(team)) reserved.add(prefix);
}

/**
 * Whether only the row of a team gives `scope`: an API key never holds it,
 * since it would keep it when the team no longer does.
 */
export const isTenantScope = (scope: string): boolean => {
	for (const prefix of reserved) if (scope.startsWith(prefix)) return true;
	return false;
};

/** The scopes every member of `tenant` holds there. */
export const tenantScopesOf = (
	team: AnyTeam,
	tenant: unknown,
): readonly string[] =>
	limitsOf(team).flatMap(({ scopes }) =>
		scopes === undefined
			? []
			: scopes.of(tenant).filter((scope) => scope.startsWith(scopes.prefix)),
	);
