/** What a change of access does: `weaker` lets more callers through, `stronger` fewer, and `unknown` may do either. @experimental */
export interface AccessChange {
	readonly effect: "weaker" | "unknown" | "stronger";
	/** What changed, in one line. */
	readonly detail: string;
}

type Data = Readonly<Record<string, unknown>>;

const isData = (value: unknown): value is Data =>
	typeof value === "object" && value !== null && !Array.isArray(value);
const data = (value: unknown): Data => (isData(value) ? value : {});
const list = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];

/** JSON with sorted keys, so that the order they were written in is no change. */
const text = (value: unknown): string =>
	JSON.stringify(value, (_, item) =>
		isData(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map((key) => [key, item[key]]),
				)
			: item,
	) ?? "undefined";

const same = (before: unknown, after: unknown): boolean =>
	text(before) === text(after);

const keysOf = (before: Data, after: Data): readonly string[] =>
	[...new Set([...Object.keys(before), ...Object.keys(after)])].sort();

const kindOf = (access: unknown): "undeclared" | "public" | "restricted" =>
	!isData(access)
		? "undeclared"
		: access.public === true
			? "public"
			: "restricted";

const summaryOf = (access: unknown): string => {
	const kind = kindOf(access);
	return kind === "restricted" ? `restricted ${text(access)}` : kind;
};

type Say = (effect: AccessChange["effect"], detail: string) => void;

/** Something that restricts while it is there. */
function requirement(
	what: string,
	before: unknown,
	after: unknown,
	say: Say,
): void {
	if (same(before, after)) return;
	if (after === undefined) say("weaker", `lost ${what} ${text(before)}`);
	else if (before === undefined)
		say("stronger", `gained ${what} ${text(after)}`);
	else say("unknown", `${what}: ${text(before)} -> ${text(after)}`);
}

/** The keys of an access that `rank` compares; any other is told as unknown. */
const KNOWN = [
	"scopes",
	"owner",
	"context",
	"tenant",
	"verified",
	"secondFactor",
	"flag",
];

function rank(old: Data, next: Data, say: Say): void {
	const scopes = list(old.scopes);
	const nextScopes = list(next.scopes);
	for (const scope of scopes) {
		if (!nextScopes.includes(scope))
			say("weaker", `access lost the scope ${text(scope)}`);
	}
	for (const scope of nextScopes) {
		if (!scopes.includes(scope))
			say("stronger", `access requires the scope ${text(scope)}`);
	}
	requirement("the owner requirement", old.owner, next.owner, say);
	requirement(
		"the verified email requirement",
		old.verified,
		next.verified,
		say,
	);
	requirement(
		"the second factor requirement",
		old.secondFactor,
		next.secondFactor,
		say,
	);
	const context = data(old.context);
	const nextContext = data(next.context);
	for (const key of keysOf(context, nextContext)) {
		requirement(
			`the context key "${key}"`,
			context[key],
			nextContext[key],
			// A key asked for is not always a restriction: it may carry who calls.
			(effect, detail) =>
				say(effect === "stronger" ? "unknown" : effect, detail),
		);
	}
	// A tenant also lets scopes held in it alone count: adding one is not a restriction.
	if (!same(old.tenant, next.tenant)) {
		say(
			next.tenant === undefined ? "weaker" : "unknown",
			next.tenant === undefined
				? "access lost its tenant"
				: `access tenant: ${text(old.tenant)} -> ${text(next.tenant)}`,
		);
	}
	for (const key of keysOf(old, next)) {
		if (!KNOWN.includes(key) && !same(old[key], next[key])) {
			say(
				"unknown",
				`access "${key}": ${text(old[key])} -> ${text(next[key])}`,
			);
		}
	}
}

/**
 * What changes from the access `before` to `after`, both as `useCaseOf` takes
 * them or `describe()` gives them. Two that differ in what it cannot compare
 * give one `unknown`, never nothing. It is what `afora diff` and
 * `afora upgrade-formula` tell.
 *
 * @experimental
 *
 * @example
 * ```ts
 * import { accessChangesOf } from "@afora/core/experimental";
 *
 * accessChangesOf({ scopes: ["posts:publish"] }, { public: true })[0]?.effect; // "weaker"
 * ```
 */
export function accessChangesOf(
	before: unknown,
	after: unknown,
): readonly AccessChange[] {
	if (same(before, after)) return [];
	const changes: AccessChange[] = [];
	const say: Say = (effect, detail) => changes.push({ effect, detail });
	const [from, to] = [kindOf(before), kindOf(after)];
	const whole = `access: ${summaryOf(before)} -> ${summaryOf(after)}`;
	requirement("the flag requirement", data(before).flag, data(after).flag, say);
	if (from === "restricted" && to === "restricted") {
		rank(data(before), data(after), say);
	} else if (from !== to) {
		say(
			from === "restricted"
				? "weaker"
				: to === "restricted"
					? "stronger"
					: "unknown",
			whole,
		);
	}
	// What no rule read is still a change of who may call.
	if (changes.length === 0) say("unknown", whole);
	return changes;
}
