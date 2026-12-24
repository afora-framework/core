import { fieldOf } from "../../core/blueprint/callable";
import { isProperty } from "../../core/property/is-property";
import { recordedClassOf } from "../../core/record/name";
import { hasPlugin } from "../../core/record/plugin";
import type {
	UseCaseFieldPlan,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import { derivedNote } from "./derived";
import type { Options } from "./shared";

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
	const entity = recordedClassOf(target.entity);
	const known = other.get(entity);
	const key = keys.find((item) => known?.has(item));
	if (key !== undefined) {
		const holder = known?.get(key) ?? "";
		const [maker, link] = side === "verified" ? [holder, by] : [by, holder];
		target.unavailable(
			`${link} reads the proven email from "${key}" (verified), so ${maker} cannot take it from its input: leave it out with omit, or give it in values or computed${derivedNote(target, key)}`,
		);
	}
	// Recorded once accepted: a use case that was refused takes nothing.
	const recorded = own.get(entity) ?? new Map<string, string>();
	own.set(entity, recorded);
	for (const item of keys) if (!recorded.has(item)) recorded.set(item, by);
}

/** The property of the field of `plan`, by name. */
export function propertyNameOf(plan: UseCaseFieldPlan): string | undefined {
	const property = fieldOf(plan.field);
	return isProperty(property) ? property.type.name : undefined;
}

/** Whether the entity keeps a password, which someone else may have chosen. */
export const holdsPassword = (target: UseCaseTargetInfo): boolean =>
	hasPlugin(target.entity, "authenticatable") ||
	target.fields.some((plan) =>
		["password", "plainPassword"].includes(propertyNameOf(plan) ?? ""),
	);

/**
 * The option `verified`, checked: the key that holds the email the owner of
 * the account proved to have. It is needed when an account may be in the
 * name of an email its owner does not have: one that keeps a password, made
 * by a register anyone may call, or one whose email may change.
 */
export function verifiedOf(
	target: UseCaseTargetInfo,
	options: Options,
	by: string,
): string | undefined {
	const { verified } = options;
	if (verified === undefined) {
		if (holdsPassword(target)) {
			return target.unavailable(
				'its entity keeps a password, and whoever registered it may not have the email: name in the option verified the key that holds the proven email (verified: "verifiedEmail")',
			);
		}
		if (target.changeKeys.includes("email")) {
			return target.unavailable(
				'the email of its entity may change to one its owner does not have: name in the option verified the key that holds the proven email (verified: "verifiedEmail")',
			);
		}
		return undefined;
	}
	if (typeof verified !== "string") {
		return target.unavailable(
			"the option verified must name a key of the entity",
		);
	}
	const plan = target.field(verified);
	if (
		verified === "email" ||
		!plan.optional ||
		!plan.sensitive ||
		propertyNameOf(plan) !== "email"
	) {
		return target.unavailable(
			`verified "${verified}" must be an optional key of the email property, sensitive (sensitive: ["${verified}"]), so that update never takes it as input: it holds the email that was proven, not a yes or no`,
		);
	}
	noVerifiedInInput(target, "verified", [verified], by);
	return verified;
}
