// The note of one upgrade. It is public text, so it holds versions, names of
// the spec, issue codes with counts and a duration: never a message, a value,
// a path of the host or an address.

export type Outcome = "deployed" | "refused" | "failed";

export interface UpgradeNote {
	readonly at: string;
	readonly from: string | null;
	readonly to: string;
	readonly outcome: Outcome;
	/** Where the spec differs: `added /useCases/X`. */
	readonly spec: readonly string[];
	/** What `afora check` said: issues by `severity code`. */
	readonly check: Readonly<Record<string, number>>;
	/** The changes of the schema, as `Entity.key: change`. */
	readonly schema: readonly string[];
	readonly seconds: number;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The paths where two specs differ, without their values. */
export function specDiffOf(
	before: unknown,
	after: unknown,
	path = "",
): string[] {
	if (!isObject(before) || !isObject(after)) {
		return JSON.stringify(before) === JSON.stringify(after)
			? []
			: [`changed ${path || "/"}`];
	}
	const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
	return [...keys].sort().flatMap((key) => {
		const at = `${path}/${key}`;
		if (!Object.hasOwn(before, key)) return [`added ${at}`];
		if (!Object.hasOwn(after, key)) return [`removed ${at}`];
		return specDiffOf(before[key], after[key], at);
	});
}

/** The issues `afora check` printed, counted by severity and code. */
export function checkCountsOf(output: string): Record<string, number> {
	const counts: Record<string, number> = {};
	for (const [, severity, code] of output.matchAll(
		/^(error|warning|info) [^:\n]*: \[([A-Za-z0-9_-]+)\]/gm,
	)) {
		const key = `${severity} ${code}`;
		counts[key] = (counts[key] ?? 0) + 1;
	}
	return counts;
}

/** A change of the schema, as `diffSchemas` gives it. */
interface Change {
	readonly entity: string;
	readonly key?: string;
	readonly change: string;
}

/**
 * The changes that only add: the version that ran before can still read and
 * write after them, so it can be started again.
 */
const ADDITIONS = new Set(["entity-added", "added-optional", "metadata"]);

export const changeOf = ({ entity, key, change }: Change) =>
	`${key === undefined ? entity : `${entity}.${key}`}: ${change}`;

/** Those of `changes` a deploy refuses: anything but an addition. */
export const refusedOf = (changes: readonly Change[]) =>
	changes.filter((each) => !ADDITIONS.has(each.change));
