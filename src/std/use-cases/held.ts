import {
	entityClassesOf,
	type HeldIds,
} from "../../core/repository/references";
import { everyHeldIs, heldIdsOf } from "../../core/repository/repository";
import { relatedRepositoryOf } from "../../core/repository/state";
import type {
	AnyRepository,
	AnyRepositoryEntity,
} from "../../core/repository/types/repository.interface";
import { boundViewOf } from "../../core/use-case/bound-view";
import { useCaseTargetOf } from "../../core/use-case/target";
import type {
	UseCaseFieldPlan,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type { AnyExceptionClass } from "../../core/use-case/use-case";
import type { Owner, Step } from "./shared";

/**
 * Where an entity of `repository` holds its owner, by the owner key of the
 * use case: the key, or the id of the entity it holds; `""` when it has no
 * such key.
 */
export function ownerReferenceOf(
	repository: AnyRepository,
	owner: Owner,
): string {
	const plan = useCaseTargetOf(repository).fields.find(
		(field) => field.key === owner.plan.key,
	);
	if (!plan) return "";
	if (plan.kind === "entity") return `${plan.key}.id`;
	return plan.kind === "property" ? plan.key : "";
}

/**
 * The key by which a held entity, of `repository`, is the caller's;
 * `undefined` when it has none. With `owner.key` `"id"` the entity that holds
 * it is the caller, whose id says nothing of what it holds: that is `ownerId`,
 * the key of `ownable`.
 */
function ownerKeyOf(
	repository: AnyRepository,
	owner: Owner,
): string | undefined {
	const { key } = owner.plan;
	const plan =
		key === "id"
			? useCaseTargetOf(repository).fields.find(
					(field) => field.key === "ownerId",
				)
			: owner.plan;
	return plan && ownerReferenceOf(repository, { ...owner, plan }) !== ""
		? plan.key
		: undefined;
}

/** What a `run` step gives its function after the args. */
interface Bound {
	readonly dependencies: { readonly repository: object };
}

/**
 * The steps that check, with `owner`, the entities a key of the entity holds
 * at any depth, inside an object, a list, a variant or a record: each that has
 * an owner key is the caller's, or `error`. A key that is an entity itself is
 * loaded, and checked, by its id. No step for a key that holds none.
 */
export function heldChecks(
	target: UseCaseTargetInfo,
	owner: Owner | undefined,
	shared: ReadonlySet<string>,
	error: AnyExceptionClass,
) {
	const owned = (plan: UseCaseFieldPlan) =>
		[...entityClassesOf({ [plan.key]: plan.field })].flatMap(
			(held): [AnyRepositoryEntity, string][] => {
				const relation = relatedRepositoryOf(target.repository, held);
				const key = owner && ownerKeyOf(relation as AnyRepository, owner);
				return key === undefined ? [] : [[held, key]];
			},
		);
	const of = (keys: readonly string[]) => {
		const plans = target.fields.filter(
			(plan) =>
				owner &&
				keys.includes(plan.key) &&
				plan.kind !== "entity" &&
				!shared.has(plan.key),
		);
		const classes = new Map(plans.flatMap(owned));
		const from = plans
			.filter((plan) => owned(plan).length > 0)
			.map((plan) => plan.key);
		return { classes, from };
	};
	return {
		/** Keeps what `item` holds before it changes, which stays allowed. */
		before: (item: string, keys: readonly string[]): Step[] => {
			const { classes, from } = of(keys);
			if (classes.size === 0) return [];
			return [
				{
					run: "readHeld",
					fn: (entity: object, { dependencies }: Bound) =>
						heldIdsOf(
							boundViewOf(dependencies.repository),
							entity,
							from,
							classes,
						),
					args: [item],
					as: "heldBefore",
				},
			];
		},
		after: (item: string, keys: readonly string[], known?: string): Step[] => {
			const { classes, from } = of(keys);
			if (classes.size === 0 || !owner) return [];
			return [
				{
					run: "checkHeld",
					fn: async (entity: object, caller: unknown, ...rest: unknown[]) => {
						const { dependencies } = rest.at(-1) as Bound;
						const repository = boundViewOf(dependencies.repository);
						const allowed = await everyHeldIs(
							repository,
							heldIdsOf(repository, entity, from, classes),
							classes,
							caller,
							known === undefined ? undefined : (rest[0] as HeldIds),
						);
						if (!allowed) throw new error({ source: target.repositoryName });
					},
					args: [
						item,
						`$context.${owner.context}`,
						...(known === undefined ? [] : [known]),
					],
				},
			];
		},
	};
}
