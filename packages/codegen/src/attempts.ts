/**
 * The option `attempts` of `login` and of the use cases that send an email or
 * take a code: how many a caller may make in a window of time. The rules are those the core holds at
 * declaration, told before anything is generated.
 */
import { durationProblem } from "./delivery";
import { isObject } from "./spec/field";

const UNITS: Readonly<Record<string, number>> = {
	days: 86_400,
	hours: 3_600,
	minutes: 60,
	seconds: 1,
};
const LONGEST = 366 * 86_400;
const KEYS = ["max", "window", "by"];
const BY = /^(?:email|context\.[A-Za-z_][A-Za-z0-9_]*)$/;

/** Whether `max` can be the `max` of a limit. */
export const isLimitMax = (max: unknown): boolean =>
	Number.isSafeInteger(max) && (max as number) > 0;

/** Why `window` cannot be the window of a limit, or `undefined`. */
export function windowProblem(window: unknown): string | undefined {
	const problem = durationProblem(window, '{ "minutes": 15 }');
	if (problem !== undefined) return problem;
	const seconds = Object.entries(window as Record<string, number>).reduce(
		(sum, [unit, amount]) => sum + amount * (UNITS[unit] ?? 0),
		0,
	);
	return seconds < 1 || seconds > LONGEST
		? "A window lasts from 1 second to 366 days."
		: undefined;
}

/** Why the `attempts` of `changePassword`, or of what takes the code of a second factor, is refused, or `undefined`: it counts by the account alone. */
export function accountAttemptsProblem(
	generic: string,
	attempts: unknown,
): string | undefined {
	return isObject(attempts) && Object.hasOwn(attempts, "by")
		? `"attempts" of "${generic}" is { "max", "window" }: it counts by account.`
		: attemptsProblem(
				isObject(attempts) ? { ...attempts, by: "email" } : attempts,
				undefined,
			);
}

/** Why `attempts` is refused, or `undefined`; `tenant` is the context key of the scope of the repository. */
export function attemptsProblem(
	attempts: unknown,
	tenant: string | undefined,
): string | undefined {
	if (
		!isObject(attempts) ||
		Object.keys(attempts).some((key) => !KEYS.includes(key))
	) {
		return '"attempts" is { "max", "window", "by" }.';
	}
	if (!isLimitMax(attempts.max)) {
		return '"max" must be a whole number above 0.';
	}
	const window = windowProblem(attempts.window);
	if (window !== undefined) return `"window": ${window}`;
	const by: readonly unknown[] = Array.isArray(attempts.by)
		? attempts.by
		: [attempts.by];
	if (
		by.length === 0 ||
		new Set(by).size !== by.length ||
		by.some((path) => typeof path !== "string" || !BY.test(path))
	) {
		return '"by" must be "email", "context.<key>" (the context key that holds the address of the caller), or a list of them, each once.';
	}
	return tenant !== undefined && by.includes(`context.${tenant}`)
		? `"by" names "context.${tenant}", the tenant of the repository, which everyone in it shares.`
		: undefined;
}
