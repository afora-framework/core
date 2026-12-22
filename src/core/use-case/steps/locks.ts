import { findState, type RepositoryState } from "../../repository/state";
import { Kind } from "../../symbols/kind";
import { type AnyUseCaseClass, isUseCaseClass } from "../use-case";
import type { Step } from "./actions";
import { everyStep } from "./nested";
import { isLiteralEscape, isPlain } from "./references";
import { interpretedStepsOf } from "./run";

/** A `find` step with `lock`. */
export interface StepLock {
	/** The name of the use case that declares it. */
	readonly useCase: string;
	/** What it calls, as written: `"projects.findById"`. */
	readonly find: string;
	readonly repository: RepositoryState;
}

/** The `find` steps with `lock` of `UseCases` and of every use case they depend on. */
export function locksOf(UseCases: readonly AnyUseCaseClass[]): StepLock[] {
	const found: StepLock[] = [];
	const seen = new Set<unknown>();
	const visit = (UseCase: AnyUseCaseClass): void => {
		if (seen.has(UseCase)) return;
		seen.add(UseCase);
		for (const [, { find, lock }] of everyStep(
			interpretedStepsOf(UseCase) ?? [],
		)) {
			if (lock !== true) continue;
			const [key] = (find as string).split(".") as [string];
			const repository = findState(UseCase.dependencies[key]);
			if (repository === undefined) continue;
			found.push({
				useCase: UseCase.useCaseName,
				find: find as string,
				repository,
			});
		}
		for (const dependency of Object.values(UseCase.dependencies)) {
			if (isUseCaseClass(dependency)) visit(dependency);
		}
	};
	for (const UseCase of UseCases) visit(UseCase);
	return found;
}

/** Why the `find` step `step`, over the dependency `repository`, cannot have its `lock`, if so. */
export function lockRefusal(
	step: Step,
	repository: unknown,
): string | undefined {
	if (step.lock !== true) return "lock must be true.";
	const find = step.find as string;
	if (!/\.findBy.+$/.test(find)) {
		return `"${find}" cannot lock: only a find of one row, by findBy<Key>, holds it.`;
	}
	if (!Array.isArray(step.args) || step.args.length !== 1) {
		return `"${find}" with lock takes one value in args, that of its key.`;
	}
	const state = findState(repository);
	return state !== undefined && cannotLock(state)
		? `"${find}" cannot lock: the provider of ${state.name} does not hold a row until the transaction ends (capabilities.locks).`
		: undefined;
}

/** Whether the `args` of a `find` give `lock` as options, which only its own key declares. */
export function locksInArgs({ find, args }: Step): boolean {
	return (
		/\.findBy.+$/.test(find as string) &&
		Array.isArray(args) &&
		args.slice(1).some((arg) => {
			const given = isLiteralEscape(arg) ? arg.literal : arg;
			return isPlain(given) && Object.hasOwn(given, "lock");
		})
	);
}

/**
 * Whether `repository` is known not to hold a row: its provider exists and
 * lacks `capabilities.locks`. One made when an application starts is not known
 * yet, nor, unless `bound`, the default one, which an application may replace.
 */
export function cannotLock(
	{ provider, explicitProvider }: RepositoryState,
	bound = false,
): boolean {
	if (!(explicitProvider || bound)) return false;
	const kind = (provider as { readonly [Kind]?: unknown })[Kind];
	return (
		kind !== "provider-slot" &&
		kind !== "provider-deferred" &&
		provider.capabilities?.locks !== true
	);
}
