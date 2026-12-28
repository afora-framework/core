import { holdsScope } from "../use-case/access";
import type { Principal } from "../use-case/types/access.interface";
import { ruleSetOf } from "./rules";
import { flagBucket } from "./sha256";
import type { AnyFlag, FlagCondition } from "./types/flags.interface";

/** Who a flag is evaluated for. */
export interface FlagCaller {
	readonly principal?: Principal | null;
	readonly tenant?: string | number;
}

function matches(
	{ subjects, scopes, tenants, claims }: FlagCondition,
	{ principal, tenant }: FlagCaller,
): boolean {
	if (subjects && !(principal && subjects.includes(principal.subject))) {
		return false;
	}
	if (
		scopes &&
		!(
			principal &&
			scopes.some((scope) =>
				holdsScope(
					principal,
					scope,
					tenant === undefined ? undefined : { value: tenant },
				),
			)
		)
	) {
		return false;
	}
	if (
		tenants &&
		!(tenant !== undefined && tenants.map(String).includes(String(tenant)))
	) {
		return false;
	}
	return Object.entries(claims ?? {}).every(([claim, expected]) => {
		const held = principal?.claims;
		if (!held || !Object.hasOwn(held, claim)) return false;
		return ([] as unknown[]).concat(expected).includes(held[claim]);
	});
}

/**
 * The value `stored` gives `caller` for `flag`: that of the first rule that
 * matches, else the default. Without rules it is the default; with rules that
 * no longer pass the flag, the default too, and `stale` says so.
 */
export function evaluateFlag(
	flag: AnyFlag,
	stored: unknown,
	caller: FlagCaller,
): { readonly value: unknown; readonly stale?: true } {
	if (stored === undefined) return { value: flag.default };
	const parsed = ruleSetOf(flag).safeParse(stored);
	if (parsed.issues) return { value: flag.default, stale: true };
	const { rules, salt = "" } = parsed.value;
	const subject = caller.principal?.subject;
	const rule = rules.find(
		({ when, percent }) =>
			(when === undefined || matches(when, caller)) &&
			(percent === undefined ||
				(subject !== undefined &&
					flagBucket(flag.name, salt, subject) < Math.round(percent * 100))),
	);
	return { value: rule === undefined ? flag.default : rule.value };
}
