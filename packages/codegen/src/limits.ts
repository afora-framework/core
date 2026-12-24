/**
 * The `limits` of a use case: how many times it may be called in a window of
 * time. The rules are those the core holds at declaration and when an output
 * serves the use case, told before anything is generated.
 */
import { isLimitMax, windowProblem } from "./attempts";
import { canonicalDuration } from "./delivery";
import { fieldsOfDecl, flagOf, rootOf } from "./graph";
import { type Field, parseFields } from "./model";
import { isOptional } from "./repository-scope";
import { issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";

type Json = Record<string, unknown>;
type Fields = Readonly<Record<string, Field>>;

const KEYS = ["max", "per", "window"];
const PER = /^(?:subject|(?:claims|context|input)\.[^.]+)$/;

/** Whether `field` takes any JSON, which may be an object. */
function isJson(field: Field, scope: Scope): boolean {
	const root = field.kind === "type" ? rootOf(field.type, scope) : undefined;
	return root?.kind === "std" && root.info.name === "json";
}

/**
 * The contexts the calls of the use case `name` come with: that of each
 * command that has it, which is the `own` of the use case when the command
 * declares none. In no command it is the `own` one, if there is any. Those the spec does not
 * tell are left out.
 */
export function contextsOf(
	name: string,
	own: { readonly declared: boolean; readonly fields: Fields | undefined },
	scope: Scope,
): readonly Fields[] {
	const fieldsOf = (context: unknown): Fields | undefined => {
		if (isObject(context))
			return parseFields(context.fields, [], []) ?? undefined;
		const decl =
			typeof context === "string" ? scope.decls.get(context) : undefined;
		return decl && fieldsOfDecl(decl);
	};
	const ofUseCase = own.declared ? own.fields : {};
	const commands = [...scope.decls.values()].filter(
		({ kind, spec }) =>
			kind === "command" &&
			isObject(spec.useCases) &&
			Object.values(spec.useCases).includes(name),
	);
	const found =
		commands.length > 0
			? commands.map(({ spec }) =>
					spec.context === undefined ? ofUseCase : fieldsOf(spec.context),
				)
			: [own.declared ? own.fields : undefined];
	return found.filter((fields) => fields !== undefined);
}

/** Why `key` cannot tell the calls of a limit apart, or `undefined`. */
function keyProblem(
	fields: Fields,
	path: string,
	key: string,
	scope: Scope,
): string | undefined {
	const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
	if (field === undefined) {
		return `"${path}" names no key. Keys: ${Object.keys(fields).join(", ") || "(none)"}.`;
	}
	if (
		field.list !== undefined ||
		["inline", "variant", "file"].includes(field.kind) ||
		isJson(field, scope)
	) {
		return `"${path}" is not a scalar key.`;
	}
	if (isOptional(field, scope)) {
		return `"${path}" may be absent, and the calls without it would share one count: make the key required.`;
	}
	return flagOf(field, "sensitive", scope) ? sensitiveProblem(path) : undefined;
}

const sensitiveProblem = (path: string): string =>
	`"${path}" is sensitive, and the store of the counts would hold a digest of it.`;

/**
 * Checks the `limits` of a use case at `path`. The keys of the input and of
 * the context are checked when the spec tells them.
 */
export function checkLimits(
	spec: Json,
	path: readonly (string | number)[],
	scope: Scope,
	known: {
		readonly input?: Fields;
		readonly contexts?: readonly Fields[];
		/** The sensitive keys of an input the spec does not tell. */
		readonly sensitive?: { has(key: string): boolean };
	},
	issues: SpecIssue[],
): void {
	const { limits, access } = spec;
	if (limits === undefined) return;
	const bad = (at: readonly (string | number)[], message: string) =>
		issues.push(issue([...path, "limits", ...at], "invalid_limits", message));
	if (!Array.isArray(limits) || limits.length === 0) {
		bad([], '"limits" is a list of { "max", "per", "window" }.');
		return;
	}
	const seen = new Set<string>();
	for (const [index, limit] of limits.entries()) {
		if (
			!isObject(limit) ||
			Object.keys(limit).some((key) => !KEYS.includes(key))
		) {
			bad([index], 'A limit is { "max", "per", "window" }.');
			continue;
		}
		if (!isLimitMax(limit.max)) {
			bad([index, "max"], '"max" must be a whole number above 0.');
		}
		const window = windowProblem(limit.window);
		if (window !== undefined) bad([index, "window"], window);
		const paths: readonly unknown[] = Array.isArray(limit.per)
			? limit.per
			: [limit.per];
		if (
			paths.length === 0 ||
			new Set(paths).size !== paths.length ||
			paths.some((each) => typeof each !== "string" || !PER.test(each))
		) {
			bad(
				[index, "per"],
				'"per" must be "subject", "claims.<name>", "context.<key>", "input.<key>", or a list of them, each once.',
			);
			continue;
		}
		for (const each of paths as string[]) {
			const [side, key = ""] = each.split(".") as [string, string?];
			const holding =
				side === "context"
					? known.contexts
					: side === "input" && known.input !== undefined
						? [known.input]
						: undefined;
			const problem =
				holding !== undefined
					? holding
							.map((fields) => keyProblem(fields, each, key, scope))
							.find((found) => found !== undefined)
					: side === "input" && known.sensitive?.has(key)
						? sensitiveProblem(each)
						: (side === "subject" || side === "claims") &&
								(!isObject(access) || access.public === true)
							? `"${each}" needs an "access" that asks who calls, if only {}.`
							: undefined;
			if (problem !== undefined) bad([index, "per"], problem);
		}
		if (window !== undefined) continue;
		const same = JSON.stringify([
			[...paths].sort(),
			canonicalDuration(limit.window),
		]);
		if (seen.has(same)) {
			bad([index], "Another limit counts the same, in the same window.");
		}
		seen.add(same);
	}
}

/** `limits` in the form the core keeps, the keys of each in one order. */
export const canonicalLimits = (limits: unknown): unknown =>
	Array.isArray(limits)
		? limits.map((limit) =>
				isObject(limit)
					? {
							max: limit.max,
							per: limit.per,
							window: canonicalDuration(limit.window),
						}
					: limit,
			)
		: limits;
