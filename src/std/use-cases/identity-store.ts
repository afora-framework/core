import {
	EntitySettings,
	generatesIds,
} from "../../core/entity/abstract-entity";
import { recordedClassOf } from "../../core/record/name";
import { hasPlugin } from "../../core/record/plugin";
import { isRepository } from "../../core/repository/repository";
import { inspectRepository } from "../../core/repository/state";
import type { AnyRepository } from "../../core/repository/types/repository.interface";
import { onceMade } from "../../core/use-case/plugin";
import { useCaseTargetOf } from "../../core/use-case/target";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { idKeyOf } from "../properties/identity";
import { Identity } from "../record-plugins";
import type { RunOptions } from "./auth";
import type { Row } from "./sent-link";
import { endSession, sessionsWhere } from "./session-store";
import type { Options, Step } from "./shared";

// The accounts of identity providers that sign in to an account here: each
// row is a way in, which a password that was reset has to close.

/** What the option `identities` must declare, by what the use case does with it. */
export const SIGN_IN_ACTIONS = ["findByIdentity", "create"];
export const LINK_ACTIONS = ["findByIdentity", "create", "delete"];
const END_ACTIONS = ["findMany", "delete"];

/** A repository of identities, as the steps call it. */
export interface Identities {
	findByIdentity(identity: string): Promise<Row | undefined>;
	create(values: object): Promise<Row>;
	delete(id: unknown): Promise<unknown>;
	findMany(query: object): Promise<readonly Row[]>;
}

export const identitiesIn = ({ dependencies }: RunOptions): Identities =>
	dependencies.identities as Identities;

/** The entity whose accounts each entity of identities is for. */
const accounts = new WeakMap<object, object>();

/** The option `identities`, checked: a repository of an entity with the `identity` plugin and every one of `actions`. */
export function identitiesOf(
	target: UseCaseTargetInfo,
	options: Options,
	actions: readonly string[],
): AnyRepository {
	const given = options.identities;
	const info = isRepository(given) ? inspectRepository(given) : undefined;
	if (!info || !hasPlugin(info.entity, Identity)) {
		return target.unavailable(
			"the option identities must be a repository of an entity with the identity plugin (plugins: (ctx) => [ctx.identity])",
		);
	}
	const missing = actions.filter((action) => !info.actions.includes(action));
	if (missing.length > 0) {
		return target.unavailable(
			`the repository of the option identities lacks the action ${missing.map((action) => `"${action}"`).join(", ")} (it needs ${actions.map((action) => `"${action}"`).join(", ")})`,
		);
	}
	const { [EntitySettings]: settings } = info.entity as unknown as {
		readonly [EntitySettings]?: { readonly expires?: unknown };
	};
	if (info.scope !== undefined || settings?.expires !== undefined) {
		return target.unavailable(
			"the repository of the option identities has a scope, or its entity expires: whose an account of a provider is does not depend on who asks, nor on when",
		);
	}
	if (info.deletion === "soft") {
		return target.unavailable(
			'the repository of the option identities has deletion: "soft": a row that stays keeps the account of the provider taken, so nobody could sign in with it nor link it again',
		);
	}
	const extra = useCaseTargetOf(given as AnyRepository).fields.filter(
		(plan) =>
			!plan.optional &&
			!["issuer", "subject", "userId", "identity"].includes(plan.key) &&
			(plan.identity ? plan.key === "id" && !generatesIds(info.entity) : true),
	);
	if (extra.length > 0) {
		return target.unavailable(
			`the entity of the option identities requires ${extra.map((plan) => `"${plan.key}"`).join(", ")}, which nothing gives: make it optional`,
		);
	}
	const entity = recordedClassOf(target.entity);
	const rows = recordedClassOf(info.entity);
	if ((accounts.get(rows) ?? entity) !== entity) {
		target.unavailable(
			"the entity of the option identities keeps those of another entity of accounts, whose ids may be the same: give them an entity each",
		);
	}
	onceMade(target, () => accounts.set(rows, entity));
	return given as AnyRepository;
}

/** The option `identities` of what sets a new password, checked; `undefined` without it. */
export const endedIdentitiesOf = (
	target: UseCaseTargetInfo,
	options: Options,
): AnyRepository | undefined =>
	options.identities === undefined
		? undefined
		: identitiesOf(target, options, END_ACTIONS);

/** The name of a use case, and the entity of the identities it was given. */
type RowsOf = readonly [by: string, rows: object | undefined];
/** By entity, what signs in to it with a provider or links one, and what sets a new password and removes them. */
const doors = new WeakMap<object, RowsOf[]>();
const resets = new WeakMap<object, RowsOf[]>();

/**
 * Records the identities `by` was given, once it is made, and throws
 * `UseCaseUnavailable` when a password reset, or a `changePassword` that
 * takes them, does not remove those that sign in to its entity, whichever is declared first: who linked a provider while
 * holding the account would keep it.
 */
export function closedByReset(
	target: UseCaseTargetInfo,
	side: "signs" | "resets",
	identities: AnyRepository | undefined,
	by: string,
): void {
	const [own, other] = side === "signs" ? [doors, resets] : [resets, doors];
	const entity = recordedClassOf(target.entity);
	const rows =
		identities && recordedClassOf(useCaseTargetOf(identities).entity);
	const clash = other.get(entity)?.find(([, held]) => held !== rows);
	if (clash) {
		const [door, reset] = side === "signs" ? [by, clash[0]] : [clash[0], by];
		target.unavailable(
			`${reset} does not take the option identities of ${door}: give both a repository of the same entity, or a provider that was linked before the new password would still sign in after it`,
		);
	}
	onceMade(target, () => {
		const known = own.get(entity) ?? [];
		if (known.some(([name, held]) => name === by && held === rows)) return;
		own.set(entity, [...known, [by, rows]]);
	});
}

/** Removes every identity of the account `id`. */
export async function endIdentities(
	id: unknown,
	run: RunOptions,
): Promise<void> {
	const repository = identitiesIn(run);
	const account = idKeyOf(id as string | number);
	for (const row of await repository.findMany({
		where: { userId: sessionsWhere(id).subject },
	})) {
		// A store may match without regard to case.
		if (idKeyOf(row.userId as string | number) !== account) continue;
		// One that is already gone is no error.
		await endSession(repository, row.id);
	}
}

/** The step, named `run`, that removes the identities of the account `id` refers to. */
export const endIdentitySteps = (id: string, run: string): Step[] => [
	{ run, fn: endIdentities, args: [id] },
];
