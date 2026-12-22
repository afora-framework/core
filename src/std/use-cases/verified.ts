import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { derivedNote } from "./derived";

/**
 * By entity, the key that holds its proven email (the option `verified` of
 * the email link), and the keys `create` and `register` take from their
 * input, each with the use case that declared it first: a caller never says
 * that an email is proven. Apart from the maps of the token keys, whose rules
 * are not those of `create`.
 */
const verifiedKeys = new WeakMap<object, Map<string, string>>();
const takenKeys = new WeakMap<object, Map<string, string>>();

/**
 * Throws `UseCaseUnavailable` when a `create` or a `register` takes the key
 * of the proven email from its input, whichever is declared first.
 */
export function noVerifiedInInput(
	target: UseCaseTargetInfo,
	side: "verified" | "input",
	keys: readonly string[],
	by: string,
): void {
	const [own, other] =
		side === "verified" ? [verifiedKeys, takenKeys] : [takenKeys, verifiedKeys];
	const known = other.get(target.entity);
	const key = keys.find((item) => known?.has(item));
	if (key !== undefined) {
		const holder = known?.get(key) ?? "";
		const [maker, link] = side === "verified" ? [holder, by] : [by, holder];
		target.unavailable(
			`${link} reads the proven email from "${key}" (verified), so ${maker} cannot take it from its input: leave it out with omit, or give it in values or computed${derivedNote(target, key)}`,
		);
	}
	// Recorded once accepted: a use case that was refused takes nothing.
	const recorded = own.get(target.entity) ?? new Map<string, string>();
	own.set(target.entity, recorded);
	for (const item of keys) if (!recorded.has(item)) recorded.set(item, by);
}
