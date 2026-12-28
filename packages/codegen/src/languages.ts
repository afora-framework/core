/**
 * The languages of a spec (`languages`) and its localized fields
 * (`{ "localized": ... }`), checked as `localizedPluginOf` checks them.
 */
import { localizedPluginOf } from "@afora/core/experimental";
import type { Field } from "./model";
import { issue } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

/** The top-level `languages` of a spec that passed `checkLanguages`. */
export interface Languages {
	readonly default: string;
	readonly others: readonly string[];
	readonly fallback?: Readonly<Record<string, readonly string[]>>;
}

/** The module of the generated code that holds the localized `blueprintOf`. */
export const LOCALIZED_FILE = "localized.ts";

/** The `blueprintOf` whose `ctx` has `localizedOf`. */
export const LOCALIZED_BLUEPRINT = "localizedBlueprintOf";

export const languagesOf = (value: unknown): Languages | undefined =>
	isObject(value) && typeof value.default === "string"
		? {
				default: value.default,
				others: Array.isArray(value.others) ? value.others.map(String) : [],
				...(isObject(value.fallback)
					? { fallback: value.fallback as Languages["fallback"] }
					: {}),
			}
		: undefined;

/** The reason `localizedPluginOf` refuses `languages`, as an issue. */
export function checkLanguages(value: unknown, issues: SpecIssue[]): void {
	if (value === undefined) return;
	const fail = (message: string) =>
		issues.push(issue(["languages"], "invalid_languages", message));
	if (!isObject(value) || typeof value.default !== "string") {
		fail(
			'"languages" must be { "default": "pt", "others": ["en"], "fallback"?: { "es": ["en"] } }.',
		);
		return;
	}
	for (const key of Object.keys(value)) {
		if (!["default", "others", "fallback"].includes(key)) {
			fail(
				`"${key}" is not valid here. Valid keys: default, others, fallback.`,
			);
		}
	}
	try {
		localizedPluginOf(value as never);
	} catch (error) {
		const reason = (error as { details?: { reason?: unknown } }).details
			?.reason;
		fail(typeof reason === "string" ? reason : (error as Error).message);
	}
}

/**
 * The object a localized field is: one key per language, the default required
 * and the others optional.
 */
export function localizedFields(
	of: Field,
	languages: Languages,
): Record<string, Field> {
	return Object.fromEntries(
		[languages.default, ...languages.others].map((tag) => [
			tag,
			tag === languages.default ? of : { ...of, optional: true },
		]),
	);
}
