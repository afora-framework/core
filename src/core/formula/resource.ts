import type { AnyRepository } from "../repository/types/repository.interface";
import type { AccessDeclaration } from "../use-case/types/access.interface";
import type { AnyUseCaseClass } from "../use-case/use-case";
import { FormulaConflict, InvalidFormula } from "./exceptions";
import type { FormulaOrigin } from "./types/formula.interface";

/**
 * What a call of `resourceOf` gave a command, over an entity with formulas:
 * the command checks that nothing replaced it, and `describe()` shows it.
 * @internal
 */
export interface ResourceBatch {
	readonly repository: AnyRepository;
	readonly path: string;
	readonly actions: readonly string[];
	readonly access?:
		| AccessDeclaration
		| Readonly<Record<string, AccessDeclaration | undefined>>;
	/** Every use case it gave, by operation. */
	readonly made: Readonly<Record<string, AnyUseCaseClass>>;
	/** The use cases it gave that come from a formula, or that one added to, by operation. */
	readonly given: Readonly<
		Record<
			string,
			{
				readonly useCase: AnyUseCaseClass;
				readonly origins: readonly FormulaOrigin[];
				/** Whether it is a standard operation a formula added to. */
				readonly added: boolean;
			}
		>
	>;
}

const batches = new WeakSet<object>();

/**
 * Adds `batch` to `useCases` under a key of its own, which spreading them into
 * those of a command copies with them. @internal
 */
export function withResourceBatch<UseCases extends object>(
	useCases: UseCases,
	batch: ResourceBatch,
): UseCases {
	const kept = Object.freeze(batch);
	batches.add(kept);
	return Object.assign(useCases, { [Symbol("resource")]: kept });
}

/** `useCases` without what `withResourceBatch` added, and that apart. @internal */
export function resourceBatchesIn(useCases: unknown): {
	readonly useCases: unknown;
	readonly batches: readonly ResourceBatch[];
} {
	const found: ResourceBatch[] = [];
	if (typeof useCases !== "object" || useCases === null) {
		return { useCases, batches: found };
	}
	const rest: Record<PropertyKey, unknown> = {};
	for (const key of Reflect.ownKeys(useCases)) {
		const value = (useCases as Record<PropertyKey, unknown>)[key];
		if (typeof key === "symbol" && batches.has(Object(value))) {
			found.push(value as ResourceBatch);
		} else rest[key] = value;
	}
	return found.length === 0
		? { useCases, batches: found }
		: { useCases: rest, batches: found };
}

/** The method and the path of a route, its parameters whatever their names. */
function routeKeyOf(UseCase: AnyUseCaseClass): string | undefined {
	const { route } = UseCase;
	return route?.path === undefined
		? undefined
		: `${route.method.toUpperCase()} ${route.path.replace(/\{[^}]*\}/g, "{}")}`;
}

/** Who gives `UseCase`, for a message. */
function ownerOf(
	operation: string,
	UseCase: AnyUseCaseClass,
	all: readonly ResourceBatch[],
): string {
	for (const { given } of all) {
		const entry = given[operation];
		if (entry?.useCase === UseCase && !entry.added) {
			return `the formula "${entry.origins[0]?.formula}"`;
		}
	}
	return "the command";
}

/**
 * Refuses the `useCases` of the command `source` where one replaces, leaves
 * out or shares the route of what a formula gives through a resource: spreading
 * an object over another hides it otherwise. @internal
 */
export function checkResourceBatches(
	source: string,
	useCases: Readonly<Record<string, AnyUseCaseClass>>,
	all: readonly ResourceBatch[],
): void {
	const twice = all.find(({ repository }, index) =>
		all.slice(0, index).some((other) => other.repository === repository),
	);
	if (twice !== undefined) {
		throw new InvalidFormula({
			source,
			details: {
				reason: `"${twice.path}" is another resource of a repository whose entity has formulas: give a command one for each repository`,
			},
		});
	}
	for (const { given } of all) {
		for (const [operation, { useCase, origins, added }] of Object.entries(
			given,
		)) {
			const formula = origins[0]?.formula as string;
			const current = Object.hasOwn(useCases, operation)
				? useCases[operation]
				: undefined;
			if (current === undefined) {
				if (added) continue;
				throw new InvalidFormula({
					source,
					details: {
						reason: `the use case "${operation}" of the formula "${formula}" was taken out of what resourceOf gave: leave it out of the entity, with { use, without: ["${operation}"] }`,
					},
				});
			}
			if (current !== useCase) {
				throw new FormulaConflict({
					source,
					details: {
						formula,
						part: added ? "options of the operation" : "use case",
						name: operation,
						owner: ownerOf(operation, current, all),
					},
				});
			}
			if (added) continue;
			const route = routeKeyOf(useCase);
			if (route === undefined) continue;
			for (const [other, UseCase] of Object.entries(useCases)) {
				if (other === operation || routeKeyOf(UseCase) !== route) continue;
				throw new FormulaConflict({
					source,
					details: {
						formula,
						part: "route",
						name: `${useCase.route?.method.toUpperCase()} ${useCase.route?.path}`,
						owner: `the operation "${other}"`,
					},
				});
			}
		}
	}
}

const resources = new WeakMap<object, readonly ResourceBatch[]>();

/** Keeps what the resources of `command` gave it. @internal */
export function setResourceBatches(
	command: object,
	all: readonly ResourceBatch[],
): void {
	if (all.length > 0) resources.set(command, all);
}

/** The resources of `command` over entities with formulas; none for any other. @internal */
export const resourceBatchesOf = (command: object): readonly ResourceBatch[] =>
	resources.get(command) ?? [];
