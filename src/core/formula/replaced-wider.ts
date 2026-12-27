import { isBlueprint } from "../blueprint/is-blueprint";
import { isBlueprintList } from "../blueprint/list";
import { recordFieldOf } from "../blueprint/record-field";
import type {
	AnyBlueprint,
	BlueprintField,
	BlueprintVariants,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { isBlueprintVariant } from "../blueprint/variant";
import { sensitivePathOf } from "../record/sensitive";
import { inspectRepository } from "../repository/state";
import type { AnyRepository } from "../repository/types/repository.interface";
import type { AnyUseCaseClass } from "../use-case/use-case";
import { isUseCaseLike } from "./around";

/** A key and whether it is sensitive where it is, by its path. */
type Leaf = readonly [path: string, key: string, sensitive: boolean];

/** The keys `field` holds, at any depth of blueprints, lists, variants and records. */
function leavesOf(field: unknown): readonly Leaf[] {
	const found: Leaf[] = [];
	const seen = new Set<unknown>();
	const visit = (held: BlueprintField, path: readonly string[]): void => {
		if (isBlueprintList(held)) {
			visit(held.item, path);
			return;
		}
		if (isBlueprintVariant(held)) {
			for (const variant of Object.values(held.variants as BlueprintVariants)) {
				visit(variant as BlueprintField, path);
			}
			return;
		}
		const record = recordFieldOf(held)?.record;
		const blueprint = record === undefined ? held : record.blueprint;
		if (!isBlueprint(blueprint) || seen.has(record ?? blueprint)) return;
		seen.add(record ?? blueprint);
		for (const [key, child] of Object.entries(
			blueprint.properties as IBlueprintCollection,
		)) {
			const here = [...path, key];
			const sensitive =
				sensitivePathOf((record ?? blueprint) as AnyBlueprint, [key]) === key;
			found.push([here.join("."), key, sensitive]);
			if (!sensitive) visit(child, here);
		}
	};
	visit(field as BlueprintField, []);
	return found;
}

/**
 * The paths of `answer` that show a key which is sensitive in the entity, or
 * in what the part answers, and is not there. @internal
 */
export function shownKeysOf(
	answer: unknown,
	...hidden: readonly unknown[]
): readonly string[] {
	const names = new Set(
		hidden.flatMap((field) =>
			leavesOf(field).flatMap(([, key, sensitive]) => (sensitive ? [key] : [])),
		),
	);
	return leavesOf(answer).flatMap(([path, key, sensitive]) =>
		!sensitive && names.has(key) ? [path] : [],
	);
}

/**
 * Whether `UseCase`, or a use case it calls, depends on a repository of the
 * entity of `repository` that does not keep its tenants apart as it does. @internal
 */
export function losesScope(
	UseCase: AnyUseCaseClass,
	repository: AnyRepository,
): boolean {
	const own = inspectRepository(repository);
	const scope = own?.scope;
	if (scope === undefined) return false;
	const seen = new Set<unknown>();
	const loses = (Class: AnyUseCaseClass): boolean => {
		if (seen.has(Class)) return false;
		seen.add(Class);
		return Object.values(Class.dependencies ?? {}).some((dependency) => {
			if (isUseCaseLike(dependency)) return loses(dependency);
			const other = inspectRepository(dependency);
			return (
				other !== undefined &&
				other.entity === own?.entity &&
				(other.scope?.key !== scope.key ||
					other.scope.context !== scope.context)
			);
		});
	};
	return loses(UseCase);
}
