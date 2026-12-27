/**
 * The two use cases of a job that must be declared alike: the one that asks,
 * and the one the job runs. Internal.
 */

/** Where a use case class holds its `JobPair`; an extension inherits it. */
const JobPair: unique symbol = Symbol.for("afora.job-pair");

export interface JobPair {
	/** What both halves are of, as `"import"`. */
	readonly kind: string;
	readonly side: "ask" | "run";
	/** For the one that asks, the job it enqueues. */
	readonly job?: string | undefined;
	/** The options both halves have, as they took effect. */
	readonly options: Readonly<Record<string, unknown>>;
}

/** The pair of a compilation, until its class is made. */
export const compiledPairs = new WeakMap<object, JobPair>();

export function setJobPair(target: object, pair: JobPair): void {
	Object.defineProperty(target, JobPair, { value: Object.freeze(pair) });
}

export const jobPairOf = (target: unknown): JobPair | undefined =>
	(target as { readonly [JobPair]?: JobPair } | undefined)?.[JobPair];

/** Whether two options say the same: data by value, the rest by identity. */
export function sameOption(left: unknown, right: unknown): boolean {
	if (Object.is(left, right)) return true;
	if (typeof left !== "object" || typeof right !== "object") return false;
	if (left === null || right === null) return false;
	const prototype = Object.getPrototypeOf(left);
	if (prototype !== Object.prototype && prototype !== Array.prototype) {
		return false;
	}
	const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
	return [...keys].every((key) =>
		sameOption(
			(left as Record<string, unknown>)[key],
			(right as Record<string, unknown>)[key],
		),
	);
}

/** The first option the two halves differ in. */
export function differingOption(
	ask: JobPair,
	run: JobPair,
): string | undefined {
	return Object.keys({ ...ask.options, ...run.options }).find(
		(name) => !sameOption(ask.options[name], run.options[name]),
	);
}
