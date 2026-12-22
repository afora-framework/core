import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { isLimitMax, windowMsOf } from "../limits/limit";
import { parseField } from "../parse/parse";
import { sensitivePathOf } from "../record/sensitive";
import { isPublicAccess } from "./access";
import { isScalarKey } from "./route";
import type { AccessDeclaration } from "./types/access.interface";
import type { UseCaseLimit, UseCaseLimitKey } from "./types/limits.interface";

const PER = /^(?:subject|(?:claims|context|input)\.[^.]+)$/;

/** The paths of the `per` of a limit, in the order it gives them. @internal */
export const limitPathsOf = (
	per: UseCaseLimit["per"],
): readonly UseCaseLimitKey[] =>
	typeof per === "string" ? [per] : (per as readonly UseCaseLimitKey[]);

/**
 * Why `key` of `blueprint`, the `side` of a use case, cannot tell the calls
 * of a limit apart: it is no scalar key, it may be absent, or its value is
 * a secret, of which a digest is stored. @internal
 */
export function limitKeyIssue(
	blueprint: AnyBlueprint | undefined,
	key: string,
	side: "input" | "context",
): string | undefined {
	const path = `limits count per "${side}.${key}"`;
	if (blueprint === undefined || !isScalarKey(blueprint, key)) {
		return `${path}, which is not a scalar key of the ${side}.`;
	}
	const field = blueprint.properties[key] as BlueprintField;
	if (parseField(field, undefined, [key], side).issues === undefined) {
		return `${path}, which may be absent: the calls without it would share one count. Make the key required.`;
	}
	return sensitivePathOf(blueprint, [key]) !== undefined
		? `${path}, which is sensitive: the store of the counts would hold a digest of it.`
		: undefined;
}

/**
 * The frozen `limits` of a use case whose input is `blueprint`, or the reason
 * they are not valid. The keys of the context, and that someone who calls is
 * known, are checked when the use case becomes an operation. @internal
 */
export function limitsDeclarationOf(
	limits: unknown,
	blueprint: AnyBlueprint,
	access: AccessDeclaration | undefined,
): readonly UseCaseLimit[] | string {
	if (!Array.isArray(limits) || limits.length === 0) {
		return "Expected limits to be a list of { max, per, window }.";
	}
	const seen = new Set<string>();
	for (const limit of limits as unknown[]) {
		if (
			typeof limit !== "object" ||
			limit === null ||
			Object.keys(limit).some((key) => !["max", "per", "window"].includes(key))
		) {
			return "Expected each of limits to be { max, per, window }.";
		}
		const { max, per, window } = limit as Record<string, unknown>;
		if (!isLimitMax(max)) {
			return "Expected the max of limits to be a whole number above 0.";
		}
		const windowMs = windowMsOf(window);
		if (windowMs === undefined) {
			return "Expected the window of limits to be a duration from 1 second to 366 days, as { minutes: 15 }.";
		}
		const paths: readonly unknown[] = Array.isArray(per) ? per : [per];
		if (
			paths.length === 0 ||
			new Set(paths).size !== paths.length ||
			paths.some((path) => typeof path !== "string" || !PER.test(path))
		) {
			return 'Expected the per of limits to be "subject", "claims.<name>", "context.<key>", "input.<key>", or a list of them, each once.';
		}
		for (const path of paths as string[]) {
			if (path.startsWith("input.")) {
				const issue = limitKeyIssue(
					blueprint,
					path.slice("input.".length),
					"input",
				);
				if (issue !== undefined) return issue;
			}
			if (
				access !== undefined &&
				isPublicAccess(access) &&
				(path === "subject" || path.startsWith("claims."))
			) {
				return `limits count per "${path}", and access.public lets in callers nobody knows: count per a key of the context or of the input.`;
			}
		}
		const same = JSON.stringify([[...paths].sort(), windowMs]);
		if (seen.has(same)) {
			return "Two of limits count the same, in the same window: keep the one with the lower max.";
		}
		seen.add(same);
	}
	return Object.freeze(
		(limits as UseCaseLimit[]).map(({ max, per, window }) =>
			Object.freeze({
				max,
				per: typeof per === "string" ? per : Object.freeze([...per]),
				window: Object.freeze({ ...window }),
			}),
		),
	);
}
