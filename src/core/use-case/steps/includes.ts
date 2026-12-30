import { isEntity } from "../../entity/is-entity";
import {
	cannotInclude,
	INCLUDED_ENTITY,
	includeRefusal,
	lacksCapability,
} from "../../repository/include";
import { keyReaderOf } from "../../repository/key-reader";
import { findState, type RepositoryState } from "../../repository/state";
import type { AnyUseCaseClass } from "../use-case";
import type { Step } from "./actions";
import type { ExpressionPath } from "./expression";
import { everyStep } from "./nested";
import { isPlain, isStepName } from "./references";
import { interpretedStepsOf } from "./run";
import { resolvedQuery, type WhereResolver } from "./where";

/** Why the `include` of a `find` cannot be, with where in the step it is. */
export interface IncludeProblem {
	readonly code: "invalid_include" | "unknown_dependency";
	readonly reason: string;
	readonly path: ExpressionPath;
}

/** The reads that give entities; the others have nothing to include in. */
const INCLUDING = /\.(?:findBy.+|findManyBy.+|findMany|findPage|findCursor)$/;

/**
 * What is wrong with the `include` of the `find` step `step`, if anything:
 * each one is named by a repository dependency whose `parents` name the
 * repository read.
 */
export function includeProblem(
	step: Step,
	dependencies: Readonly<Record<string, unknown>>,
): IncludeProblem | undefined {
	const { find, include } = step as { find: string; include: unknown };
	const problem = (
		reason: string,
		path: ExpressionPath = [],
		code: IncludeProblem["code"] = "invalid_include",
	): IncludeProblem => ({ code, reason, path: ["include", ...path] });
	if (!isPlain(include) || Object.keys(include).length === 0) {
		return problem("include must hold the children to load, by name.");
	}
	if (!INCLUDING.test(find)) {
		return problem(`"${find}" gives no entity to include in.`);
	}
	const parent = findState(
		dependencies[find.split(".")[0] as string],
	) as RepositoryState;
	for (const [name, options] of Object.entries(include)) {
		if (!isStepName(name) || name === INCLUDED_ENTITY) {
			return problem(
				`"${name}" cannot name an include: "${INCLUDED_ENTITY}" is the entity read, and the others are repository dependencies.`,
				[name],
			);
		}
		const child = Object.hasOwn(dependencies, name)
			? findState(dependencies[name])
			: undefined;
		if (child === undefined) {
			return problem(
				`"${name}" is not a repository dependency.`,
				[name],
				"unknown_dependency",
			);
		}
		if (!isPlain(options)) {
			return problem(`The options of "${name}" must be an object.`, [name]);
		}
		const refused = includeRefusal(parent, child, options, true);
		if (refused !== undefined) return problem(refused, [name]);
		const aggregates = options.give !== undefined;
		if (cannotInclude(child, false, aggregates)) {
			return problem(lacksCapability(child.name, aggregates), [name]);
		}
	}
	return undefined;
}

/** `include` without the `give` of each one, which holds names and no value of the call. */
export const includeValues = (
	include: unknown,
): Readonly<Record<string, unknown>> =>
	Object.fromEntries(
		Object.entries(include as object).map(([name, options]) => {
			const { give: _give, ...values } = options as Readonly<
				Record<string, unknown>
			>;
			return [name, values];
		}),
	);

/** The options of the read of a `find` with `include`, over the dependencies of the call. */
export function includeOptionsOf(
	include: unknown,
	dependencies: Readonly<Record<string, unknown>>,
	resolver: WhereResolver,
): { readonly include: Readonly<Record<string, unknown>> } {
	return {
		include: Object.fromEntries(
			Object.entries(include as object).map(([name, options]) => {
				// `give` is data: nothing in it is a reference.
				const { give, ...query } = options as Readonly<Record<string, unknown>>;
				return [
					name,
					{
						...(resolvedQuery(
							keyReaderOf(dependencies[name]),
							query,
							resolver,
						) as object),
						...(give === undefined ? {} : { give }),
						repository: dependencies[name],
					},
				];
			}),
		),
	};
}

/** Whether `result`, of a read with `include`, has no includes: what answered it did not load them. */
export function lacksIncludes(result: unknown): boolean {
	const found =
		isPlain(result) && Array.isArray(result.items) ? result.items : result;
	return isEntity(Array.isArray(found) ? found[0] : found);
}

/** An include of a step, with the repository of its children as the use case has it. */
export interface StepInclude {
	readonly useCase: string;
	readonly name: string;
	readonly repository: RepositoryState;
	/** Whether it has `give`, which needs a provider that adds up. */
	readonly aggregates: boolean;
}

/** The includes of the steps of `UseCases`. */
export function includesOf(
	UseCases: readonly AnyUseCaseClass[],
): StepInclude[] {
	return UseCases.flatMap((UseCase) =>
		everyStep(interpretedStepsOf(UseCase) ?? []).flatMap(([, { include }]) =>
			Object.entries((include as object | undefined) ?? {}).flatMap(
				([name, options]) => {
					const repository = findState(UseCase.dependencies[name]);
					const aggregates =
						(options as { readonly give?: unknown }).give !== undefined;
					return repository === undefined
						? []
						: [
								{
									useCase: UseCase.useCaseName,
									name,
									repository,
									aggregates,
								},
							];
				},
			),
		),
	);
}

/** Why the provider of an include of `UseCases` cannot read it, once an application bound them. */
export function boundIncludeRefusal(
	UseCases: readonly AnyUseCaseClass[],
): string | undefined {
	const refused = includesOf(UseCases).find(({ repository, aggregates }) =>
		cannotInclude(repository, true, aggregates),
	);
	return (
		refused &&
		`The include "${refused.name}" of ${refused.useCase} cannot run. ${lacksCapability(refused.repository.name, refused.aggregates)}`
	);
}
