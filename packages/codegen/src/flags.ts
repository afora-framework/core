/** The top-level `flags`, `access.flag` and the `flags` of a use case. */
import { rootOf } from "./graph";
import { checkValues } from "./message-values";
import { type Field, parseField } from "./model";
import { canonicalField } from "./normalize";
import { issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { ResolvedSpec, SpecIssue } from "./spec/types";
import type { InlineChecker } from "./use-case";

type Json = Readonly<Record<string, unknown>>;

const FLAG_KEYS = ["field", "default", "visible"];

/** A flag a use case may name: its spec, and the extended spec it comes through. */
export interface DeclaredFlag {
	readonly spec: Json;
	/** The reference of the extended spec that brings it; absent for its own. */
	readonly via?: string;
}

/** The export of the generated flag `name`: `newCheckout` is `NewCheckoutFlag`. */
export const flagExportOf = (name: string): string =>
	`${name.charAt(0).toUpperCase()}${name.slice(1)}Flag`;

/** The flags in scope, by name: those of the extended specs, then its own. */
export function declaredFlags(
	spec: Json,
	extended: ReadonlyMap<string, ResolvedSpec>,
): ReadonlyMap<string, DeclaredFlag> {
	const found = new Map<string, DeclaredFlag>();
	const add = (flags: unknown, via?: string) => {
		if (!isObject(flags)) return;
		for (const [name, flag] of Object.entries(flags)) {
			if (!isObject(flag)) continue;
			found.set(name, { spec: flag, ...(via === undefined ? {} : { via }) });
		}
	};
	const seen = new Set<ResolvedSpec>();
	const walk = (resolved: ResolvedSpec, via: string) => {
		if (seen.has(resolved)) return;
		seen.add(resolved);
		for (const child of Object.values(resolved.extends ?? {})) walk(child, via);
		add((resolved.spec as unknown as Json).flags, via);
	};
	for (const [ref, resolved] of extended) walk(resolved, ref);
	add(spec.flags);
	return found;
}

/** Whether the field of `flag` is a required boolean, by itself or by its property. */
function isBoolean(flag: DeclaredFlag, scope: Scope): boolean {
	const field = parseField(flag.spec.field, [], []);
	if (field?.kind !== "type" || field.list || field.optional) return false;
	const root = rootOf(field.type, scope);
	return root?.kind === "std" && root.info.name === "boolean";
}

/** The fields of the flags a use case declares, by name; `undefined` without any. */
export function flagFieldsOf(
	useCase: Json,
	scope: Scope,
): Record<string, Field> | undefined {
	if (!Array.isArray(useCase.flags)) return undefined;
	return Object.fromEntries(
		useCase.flags.flatMap((name) => {
			const flag = scope.flags.get(name as string);
			const field = flag && parseField(flag.spec.field, [], []);
			return field ? [[name as string, field]] : [];
		}),
	);
}

/** Checks the default of a flag by its field, as far as the spec tells it. */
function checkDefault(
	name: string,
	field: Field,
	value: unknown,
	scope: Scope,
	issues: SpecIssue[],
): void {
	checkValues(
		"input",
		// A constant: a text that starts with `$` is one here.
		{ default: { literal: value } },
		{ default: field },
		{},
		scope,
		(at, code) => {
			// A flag no client reads may hold a sensitive value.
			if (code === "sensitive_message_value") return;
			const where = at.slice(1).filter((key) => key !== "literal");
			issues.push(
				issue(
					["flags", name, ...where],
					"invalid_flag",
					`The default of "${name}" does not pass its field at "${where.join(".")}".`,
				),
			);
		},
	);
}

/** Checks `flags`, and every place that names one. */
export function checkFlags(
	spec: Json,
	scope: Scope,
	inline: InlineChecker,
	issues: SpecIssue[],
): void {
	const { flags } = spec;
	if (flags !== undefined && !isObject(flags)) {
		issues.push(
			issue(
				["flags"],
				"invalid_flag",
				'"flags" is flags by name: { "newCheckout": { "field": "boolean", "default": false } }.',
			),
		);
		return;
	}
	const exports = new Map<string, string>();
	for (const [name, flag] of Object.entries(isObject(flags) ? flags : {})) {
		const path = ["flags", name];
		if (!isIdentifier(name)) {
			issues.push(
				issue(
					path,
					"invalid_name",
					`"${name}" is not a valid flag name: use an identifier.`,
				),
			);
			continue;
		}
		if (!isObject(flag)) {
			issues.push(
				issue(
					path,
					"invalid_flag",
					'A flag is { "field", "default", "visible"? }.',
				),
			);
			continue;
		}
		const local = flagExportOf(name);
		const other = exports.get(local) ?? (scope.decls.has(local) ? local : "");
		if (other !== "") {
			issues.push(
				issue(
					path,
					"flag_conflict",
					`The flag "${name}" is generated as "${local}", which "${other}" already is: rename one of them.`,
				),
			);
		}
		exports.set(local, name);
		for (const key of Object.keys(flag)) {
			if (FLAG_KEYS.includes(key)) continue;
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: ${FLAG_KEYS.join(", ")}.`,
					{ name: key, among: FLAG_KEYS },
				),
			);
		}
		if (flag.visible !== undefined && typeof flag.visible !== "boolean") {
			issues.push(
				issue(
					[...path, "visible"],
					"invalid_flag",
					'"visible" must be a boolean.',
				),
			);
		}
		const field =
			flag.field === undefined ? undefined : parseField(flag.field, [], []);
		// An optional flag may have no value without a rule.
		if (
			flag.field === undefined ||
			(flag.default === undefined && !field?.optional)
		) {
			issues.push(
				issue(
					path,
					"invalid_flag",
					'A flag needs "field", what its value is, and "default", its value when no rule gives one.',
				),
			);
			continue;
		}
		inline({ field: flag.field }, path);
		if (field !== undefined && flag.default !== undefined) {
			checkDefault(name, field, flag.default, scope, issues);
		}
	}
	checkFlagReferences(scope, issues);
}

/** Checks `access.flag` and `flags` of each use case of the spec. */
function checkFlagReferences(scope: Scope, issues: SpecIssue[]): void {
	const declared = scope.flags;
	const unknown = (path: readonly (string | number)[], name: unknown) =>
		issues.push(
			issue(
				path,
				"unknown_flag",
				`"${String(name)}" is not a key of "flags".`,
				{ name, among: [...declared.keys()] },
			),
		);
	for (const decl of scope.decls.values()) {
		if (decl.kind !== "useCase" || decl.via !== undefined) continue;
		const { access, flags } = decl.spec;
		const at = ["useCases", decl.name];
		if (flags !== undefined) {
			if (
				!Array.isArray(flags) ||
				flags.length === 0 ||
				new Set(flags).size !== flags.length
			) {
				issues.push(
					issue(
						[...at, "flags"],
						"invalid_flag",
						'"flags" is a list of the names of flags, each once.',
					),
				);
			} else {
				for (const [index, name] of flags.entries()) {
					if (!declared.has(name as string)) {
						unknown([...at, "flags", index], name);
					}
				}
			}
		}
		if (!isObject(access) || access.flag === undefined) continue;
		const flag = declared.get(access.flag as string);
		if (flag === undefined) unknown([...at, "access", "flag"], access.flag);
		else if (!isBoolean(flag, scope)) {
			issues.push(
				issue(
					[...at, "access", "flag"],
					"invalid_access",
					`"${String(access.flag)}" is not a boolean flag: only one can open or close an operation.`,
				),
			);
		}
	}
}

/** `flags` in its canonical form: by name, the field as any field is written. */
export function canonicalFlags(spec: Json): {
	flags?: Record<string, Json>;
} {
	const { flags } = spec;
	if (!isObject(flags) || Object.keys(flags).length === 0) return {};
	return {
		flags: Object.fromEntries(
			Object.keys(flags)
				.sort()
				.map((name) => {
					const flag = flags[name] as Json;
					const field = parseField(flag.field, [], []);
					return [
						name,
						{
							field: field ? canonicalField(field) : flag.field,
							...(flag.default === undefined
								? {}
								: { default: structuredClone(flag.default) }),
							...(flag.visible === true ? { visible: true } : {}),
						},
					];
				}),
		),
	};
}
