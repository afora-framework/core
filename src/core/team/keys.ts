import { includeViewOf } from "../repository/include";
import {
	declarationOf,
	findState,
	type RepositoryState,
} from "../repository/state";
import { callContextOf, callProviderOf } from "../repository/tenant";
import { type ExecutionScope, ScopeKey } from "../use-case/scope";
import type { AnyTeam } from "./types/team.interface";

/** The repository of the keys of a team in an application, by the state of its members there. */
const boundKeys = new WeakMap<RepositoryState, object>();

/** Records `keys` as those of the team of `members`, both bound by one application. */
export function bindKeysOfTeam(members: object, keys: object): void {
	const state = findState(members);
	if (state !== undefined) boundKeys.set(state, keys);
}

/**
 * Whether the team `id` has API keys, in the call that `members`, as
 * the steps of a use case get it, is in. The repository of the keys has a scope,
 * and who makes a team is in none, so the id is what scopes the read.
 */
export async function hasKeysOf(
	team: AnyTeam,
	members: object,
	id: string | number,
): Promise<boolean> {
	const view = includeViewOf(members);
	const from = findState(view);
	if (team.keys === undefined || from === undefined) return false;
	const inApplication = declarationOf(from) !== from;
	const state = findState(inApplication ? boundKeys.get(from) : team.keys);
	if (state?.scope === undefined) return false;
	const given = (view as { readonly [ScopeKey]?: ExecutionScope })[ScopeKey];
	const scope: ExecutionScope = {
		...given,
		providers: given?.providers ?? new Map(),
		context: {
			...(given?.context as object | undefined),
			[state.scope.context]: id,
		},
	};
	const context = callContextOf(state, scope);
	const found = await callProviderOf(state, scope).findMany(context, {
		withDeleted: true,
		...(context.expiry === undefined ? {} : { withExpired: true }),
		limit: 1,
	});
	return found.length > 0;
}
