import { everyStepOf } from "./nested-steps";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { isOfTeam, namesTeam } from "./team";
import { isComputedValue, isLiteralEscape } from "./use-case";

/** Why the `lock` of a `find` step that calls `action` cannot be, if so. */
export function lockRefusal(
	lock: unknown,
	action: string | undefined,
	args: unknown,
): string | undefined {
	if (lock !== true) return "find.lock must be true.";
	if (action === undefined) return undefined;
	if (!/^findBy.+/.test(action)) {
		return `"${action}" cannot lock: only a find of one row, by findBy<Key>, holds it.`;
	}
	return Array.isArray(args) && args.length === 1
		? undefined
		: `"${action}" with lock takes one value in args, that of its key.`;
}

/** Whether the second of the `args` of `findById` or `findBy<Key>` is no option of it: the repository takes only `lock`. */
export function hasWrongOption(
	action: string | undefined,
	args: unknown,
): boolean {
	if (!/^findBy.+/.test(action ?? "") || !Array.isArray(args)) return false;
	const [, option] = args;
	// What a reference gives is known when the step runs.
	if (
		option === undefined ||
		typeof option === "number" ||
		(typeof option === "string" && option.startsWith("$")) ||
		isComputedValue(option)
	) {
		return false;
	}
	const given =
		isObject(option) && isLiteralEscape(option) ? option.literal : option;
	return !isObject(given) || Object.keys(given).some((key) => key !== "lock");
}

/** Whether the `args` of a `find` that calls `action` give `lock` as options, which only its own key declares. */
export function locksInArgs(
	action: string | undefined,
	args: unknown,
): boolean {
	return (
		/^findBy.+/.test(action ?? "") &&
		Array.isArray(args) &&
		args.slice(1).some((arg) => {
			const given =
				isObject(arg) && Object.hasOwn(arg, "literal") ? arg.literal : arg;
			return isObject(given) && Object.hasOwn(given, "lock");
		})
	);
}

/** A `find` step with `lock`, and the use case that declares it. */
interface Lock {
	readonly useCase: string;
	readonly find: string;
}

/** The first `find` with `lock` that a call of the use case `name` may run, its own or of one it calls. */
export function lockOf(
	name: unknown,
	scope: Scope,
	seen = new Set<unknown>(),
): Lock | undefined {
	const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
	if (decl?.kind !== "useCase" || seen.has(name)) return undefined;
	seen.add(name);
	const { generic, implementation, dependencies, options } = decl.spec;
	// The use cases of a team hold its row, but for the two that change nobody.
	if (isOfTeam(generic)) {
		return ["teamInviteSend", "teamInvitations"].includes(generic)
			? undefined
			: { useCase: decl.name, find: "repository.findById" };
	}
	if (namesTeam(generic) && isObject(options) && options.team !== undefined) {
		return { useCase: decl.name, find: "teams.findById" };
	}
	for (const { step } of everyStepOf(implementation)) {
		if (step.lock === true && typeof step.find === "string") {
			return { useCase: decl.name, find: step.find };
		}
	}
	for (const held of [
		dependencies,
		isObject(options) ? options.dependencies : undefined,
	]) {
		for (const dependency of isObject(held) ? Object.values(held) : []) {
			const found = lockOf(dependency, scope, seen);
			if (found !== undefined) return found;
		}
	}
	return undefined;
}

/**
 * `lock_without_transaction`: an operation of `command`, which has no
 * `transaction: true`, that may hold a row.
 */
export function checkCommandLocks(
	command: Decl,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const { transaction, useCases } = command.spec;
	if (transaction === true || !isObject(useCases)) return;
	for (const [operation, name] of Object.entries(useCases)) {
		const lock = lockOf(name, scope);
		if (lock === undefined) continue;
		issues.push(
			issue(
				["commands", command.name, "useCases", operation],
				"lock_without_transaction",
				`The lock of "${lock.find}" in "${lock.useCase}" holds a row until the transaction ends, and the command "${command.name}" has none: set "transaction": true on "${command.name}".`,
			),
		);
	}
}
