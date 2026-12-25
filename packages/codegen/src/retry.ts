import * as core from "@afora/core";
import { catalog, genericUseCase } from "./catalog";
import { MANY_KINDS } from "./many-kinds";
import { isStepOf, listsOf, MAX_LISTS } from "./nested-steps";
import { MAX_RETRIES, MAX_RETRY_DELAY } from "./retry-bounds";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { errorNameOf } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

/** The kinds of the steps that call something, which may add `catch` and `retry`. */
export const CALLING_STEPS: ReadonlySet<string> = new Set([
	"find",
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	...MANY_KINDS,
	"call",
	"service",
	"run",
]);

const WRITE_STEPS = [
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	...MANY_KINDS,
	"enqueue",
];

/** Whether the message of an exception of the core reads its details, which a `catch` does not give. */
function readsDetails(name: string): boolean {
	const Thrown = (core as unknown as Record<string, unknown>)[name] as new (
		init: object,
	) => Error;
	try {
		new Thrown({ source: name });
		return false;
	} catch {
		return true;
	}
}

/** What the check of a step gives to the ones of its fields. */
interface StepReport {
	/** The names the use case lists in `errors`. */
	readonly errors: readonly string[];
	readonly isKnown: (exception: string) => boolean;
	readonly fail: (
		code: string,
		message: string,
		at: Path,
		meant?: Parameters<typeof issue>[3],
	) => void;
}

/** Checks the `catch` of a step: each exception it maps to is known, in `errors` and made with no details. */
export function checkCatch(
	targets: unknown,
	{ errors, isKnown, fail }: StepReport,
): void {
	if (!isObject(targets) || Object.keys(targets).length === 0) {
		fail(
			"invalid_step",
			'catch must be an object of "<exception name>": <exception of errors>.',
			["catch"],
		);
		return;
	}
	for (const [caught, target] of Object.entries(targets)) {
		const at = ["catch", caught];
		if (caught === "__proto__" || caught === "") {
			fail("invalid_step", `"${caught}" is not the name of an exception.`, [
				"catch",
			]);
			continue;
		}
		const name = errorNameOf(target);
		if (name === undefined || !isKnown(name)) {
			fail(
				"unknown_exception",
				'catch must map to a declared exception or a core one (a string, or { "core": "Name" }).',
				at,
				{ name, among: errors },
			);
		} else if (!errors.includes(name)) {
			fail(
				"undeclared_error",
				`The "${name}" of a catch must be listed in the use case's errors.`,
				at,
			);
		} else if (catalog().coreExceptions.includes(name) && readsDetails(name)) {
			fail(
				"invalid_step",
				`The message of "${name}" reads its details, which a catch does not give: declare an exception for it.`,
				at,
			);
		}
	}
}

/** Checks the `retry` of a step. */
export function checkRetry(retry: unknown, { fail }: StepReport): void {
	if (!isObject(retry)) {
		fail("invalid_step", 'retry must be { "times", "delay"?, "when" }.', [
			"retry",
		]);
		return;
	}
	const { times, delay, when, ...others } = retry;
	for (const key of Object.keys(others)) {
		fail("invalid_step", `retry has no "${key}".`, ["retry", key], {
			name: key,
			among: ["times", "delay", "when"],
		});
	}
	const within = (value: unknown, least: number, most: number) =>
		Number.isInteger(value) &&
		(value as number) >= least &&
		(value as number) <= most;
	if (!within(times, 1, MAX_RETRIES)) {
		fail(
			"invalid_step",
			`retry.times must be an integer from 1 to ${MAX_RETRIES}: how many times more the step may run.`,
			["retry", "times"],
		);
	}
	if (delay !== undefined && !within(delay, 0, MAX_RETRY_DELAY)) {
		fail(
			"invalid_step",
			`retry.delay must be a whole number of milliseconds from 0 to ${MAX_RETRY_DELAY}.`,
			["retry", "delay"],
		);
	}
	if (
		!Array.isArray(when) ||
		when.length === 0 ||
		when.some((name) => typeof name !== "string" || name === "")
	) {
		fail(
			"invalid_step",
			"retry.when must list the names of the exceptions to retry.",
			["retry", "when"],
		);
	}
}

/** Whether no step after `steps` runs: every way through them reaches a `return` that has no `when`. */
function alwaysReturns(steps: readonly unknown[]): boolean {
	return steps.some((step) => {
		if (!isObject(step) || step.when !== undefined) return false;
		if (Object.hasOwn(step, "return")) return true;
		if (Object.hasOwn(step, "try")) {
			// An error that no entry is for ends the use case too.
			return listsOf(step).every(([, list]) => alwaysReturns(list));
		}
		if (!Object.hasOwn(step, "cases")) return false;
		const whole =
			step.of === undefined
				? step.present !== undefined && step.absent !== undefined
				: step.default !== undefined;
		return whole && listsOf(step).every(([, list]) => alwaysReturns(list));
	});
}

/**
 * Reports each step with `retry` that a command with a transaction may reach
 * after a write, which is refused when it runs. A `call` is followed into a
 * use case of steps or a standard one; what code writes is not known.
 */
export function checkRetriesInTransactions(
	scope: Scope,
	issues: SpecIssue[],
): void {
	const reported = new Set<string>();
	for (const command of scope.decls.values()) {
		if (command.kind !== "command" || command.via !== undefined) continue;
		const { transaction, useCases } = command.spec;
		if (transaction !== true || !isObject(useCases)) continue;
		/** Whether a use case has written once it ran, by its name and whether a write came before. */
		const known = new Map<string, boolean>();
		const report = (useCase: Decl, path: Path): void => {
			const at = ["useCases", useCase.name, "implementation", ...path];
			const key = JSON.stringify(at);
			if (useCase.via !== undefined || reported.has(key)) return;
			reported.add(key);
			issues.push(
				issue(
					[...at, "retry"],
					"retry_after_write",
					`The command "${command.name}" runs this step in a transaction after a write, where a step cannot run again: put it before the writes, or run the use case in a command without "transaction".`,
				),
			);
		};
		const visitUseCase = (name: unknown, before: boolean): boolean => {
			const useCase =
				typeof name === "string" ? scope.decls.get(name) : undefined;
			if (useCase?.kind !== "useCase") return before;
			const { generic, implementation, dependencies } = useCase.spec;
			if (typeof generic === "string") {
				const actions = genericUseCase(generic)?.actions ?? [];
				return before || WRITE_STEPS.some((kind) => actions.includes(kind));
			}
			if (!isObject(implementation) || !Array.isArray(implementation.steps)) {
				return before;
			}
			const key = `${before} ${useCase.name}`;
			const found = known.get(key);
			if (found !== undefined) return found;
			// One that calls itself adds nothing.
			known.set(key, before);
			/** Whether a list that ends the use case wrote: a write for what calls it, and not for its next steps. */
			let wroteAndReturned = false;
			const visit = (
				steps: readonly unknown[],
				within: Path,
				start: boolean,
			): boolean => {
				let wrote = start;
				for (const [index, step] of steps.entries()) {
					if (!isObject(step)) continue;
					const at = [...within, index];
					if (wrote && step.retry !== undefined) report(useCase, at);
					// Each list adds three keys to the path at most.
					const lists = at.length > MAX_LISTS * 3 ? [] : listsOf(step);
					const from = wrote;
					for (const [list, nested] of lists) {
						const after = visit(nested, [...at, ...list], from);
						if (alwaysReturns(nested)) {
							wroteAndReturned ||= after;
							continue;
						}
						// The next item runs after what the one before it wrote.
						if (after && !from && Object.hasOwn(step, "each")) {
							visit(nested, [...at, ...list], true);
						}
						wrote ||= after;
					}
					if (typeof step.call === "string" && isObject(dependencies)) {
						wrote = visitUseCase(dependencies[step.call], wrote);
					}
					wrote ||= WRITE_STEPS.some((kind) => isStepOf(step, kind));
				}
				return wrote;
			};
			const wrote =
				visit(implementation.steps, ["steps"], before) || wroteAndReturned;
			known.set(key, wrote);
			return wrote;
		};
		for (const name of Object.values(useCases)) visitUseCase(name, false);
	}
}

/** The names of the exceptions the `catch` of a step maps to; that of a `try` is a list, and maps to none. */
export function caughtAs(step: Json): string[] {
	return Object.values(isObject(step.catch) ? step.catch : {})
		.map(errorNameOf)
		.filter((name): name is string => name !== undefined);
}
