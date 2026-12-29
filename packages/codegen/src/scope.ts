import { auditDeclarations } from "./audit";
import { catalog } from "./catalog";
import { type DeclaredFlag, declaredFlags } from "./flags";
import { resumeFormulasOf } from "./formula-installed";
import { type JobDecl, jobsInScope } from "./jobs";
import { type Languages, languagesOf } from "./languages";
import type { Field } from "./model";
import { notificationDeclarations } from "./notifications";
import { repositoryRenameFix } from "./repair";
import { isServiceMethods, type ServiceMethods } from "./service-methods";
import { isDeclarationName, isObject } from "./spec/field";
import {
	COLLECTIONS,
	type DeclKind,
	KIND_OF,
	type ResolvedSpec,
	type SpecIssue,
} from "./spec/types";
import { suggestionOf } from "./suggest";
import { type TeamDecl, teamsInScope } from "./team";
import { resolveViews, type TooLargeView } from "./views";

/** A declaration of the spec, or of one it extends. */
export interface Decl {
	readonly kind: DeclKind;
	readonly name: string;
	/** The declaration as written; of a view, the blueprint it is, with the fields of what it gives. */
	readonly spec: Record<string, unknown>;
	/** A view as written. */
	readonly view?: Record<string, unknown>;
	/** The fields of what a view gives, parsed, with what `spec` cannot say (a key that is masked). */
	readonly viewFields?: Readonly<Record<string, Field>>;
	/** Why a view gives more than can be checked: what it gives is then unknown. */
	readonly tooLarge?: TooLargeView;
	/** The label of the spec that declares it. */
	readonly origin: string;
	/** For an inherited declaration: the reference of the extended spec it comes through. */
	readonly via?: string;
	/** For what a setting of the spec gives, with no declaration: whether the core has it or the generated `repositories.ts`. */
	readonly builtIn?: "core" | "generated";
	/** The generated file that exports a `"generated"` one; `repositories.ts` without it. */
	readonly file?: string;
	/** For a generated use case: the context key its callers must declare. */
	readonly contextKey?: string;
}

/** A key of the top-level `providers`, of the spec or of one it extends. */
interface ProviderKey {
	readonly key: string;
	/** The provider as written (compared by identity). */
	readonly spec: unknown;
	/** The label of the spec that declares it. */
	readonly origin: string;
	/** For an inherited key: the reference of the extended spec it comes through. */
	readonly via?: string;
	/** Declared by a spec the extended one extends: not importable from here. */
	readonly nested?: boolean;
}

export interface Scope {
	readonly decls: ReadonlyMap<string, Decl>;
	/** The keys of `providers`, its own and inherited ones. */
	readonly providerKeys: ReadonlyMap<string, ProviderKey>;
	/** The extended specs, by reference, in order. */
	readonly extended: ReadonlyMap<string, ResolvedSpec>;
	/** The keys of `publishers`, its own and inherited ones (at any depth, as an application inherits them). */
	readonly publisherKeys: ReadonlySet<string>;
	/**
	 * The names of `services`, its own and inherited ones (at any depth, as an
	 * application inherits them): the import of the factory for its own,
	 * `undefined` for an inherited one.
	 */
	readonly serviceNames: ReadonlyMap<string, unknown>;
	/** The `methods` written beside `import`, by service, its own and inherited ones. */
	readonly serviceMethods: ReadonlyMap<string, ServiceMethods>;
	/** The top-level `languages` of the spec, which its localized fields have. */
	readonly languages?: Languages;
	/** Whether the spec has a `delivery` of its own, which generates the repository `Deliveries`. */
	readonly delivery: boolean;
	/** The `jobs`, its own and inherited ones (at any depth, as an application inherits them). */
	readonly jobs: ReadonlyMap<string, JobDecl>;
	/** The `teams`, its own and inherited ones (at any depth). */
	readonly teams: ReadonlyMap<string, TeamDecl>;
	/** The `flags`, its own and inherited ones (at any depth). */
	readonly flags: ReadonlyMap<string, DeclaredFlag>;
}

/** Keeps the `methods` a factory written by hand declares; a redeclaration without them drops them. */
function keepMethods(
	name: string,
	declaration: unknown,
	methods: Map<string, ServiceMethods>,
): void {
	const given = isObject(declaration) ? declaration.methods : undefined;
	if (isServiceMethods(given)) methods.set(name, given as ServiceMethods);
	else methods.delete(name);
}

/** Every name of `services` that `resolved` declares or inherits. */
function serviceNamesOf(
	resolved: ResolvedSpec,
	seen: Set<ResolvedSpec>,
	found: Map<string, unknown>,
	methods: Map<string, ServiceMethods>,
): void {
	if (seen.has(resolved)) return;
	seen.add(resolved);
	for (const child of Object.values(resolved.extends ?? {})) {
		serviceNamesOf(child, seen, found, methods);
	}
	const services = (resolved.spec as unknown as Record<string, unknown>)
		?.services;
	if (isObject(services)) {
		for (const [key, value] of Object.entries(services)) {
			found.set(key, undefined);
			keepMethods(key, value, methods);
		}
	}
	// A remote is a service of the application that declares it.
	const remotes = (resolved.spec as unknown as Record<string, unknown>)
		?.remotes;
	if (isObject(remotes)) {
		for (const key of Object.keys(remotes)) {
			found.set(key, undefined);
			methods.delete(key);
		}
	}
}

/** Every key of `publishers` that `resolved` declares or inherits. */
function publisherKeysOf(
	resolved: ResolvedSpec,
	seen: Set<ResolvedSpec>,
	found: Set<string>,
): void {
	if (seen.has(resolved)) return;
	seen.add(resolved);
	for (const child of Object.values(resolved.extends ?? {})) {
		publisherKeysOf(child, seen, found);
	}
	const publishers = (resolved.spec as unknown as Record<string, unknown>)
		?.publishers;
	if (isObject(publishers)) {
		for (const key of Object.keys(publishers)) found.add(key);
	}
}

export function issue(
	path: readonly (string | number)[],
	code: string,
	message: string,
	/**
	 * The name that was given and the names it could have meant: when one of
	 * them is the only close one, the issue carries it as `suggestion` and the
	 * message ends with it.
	 */
	meant?: { readonly name: unknown; readonly among: Iterable<string> },
): SpecIssue {
	const suggestion =
		meant && typeof meant.name === "string"
			? suggestionOf(meant.name, meant.among)
			: undefined;
	return suggestion === undefined
		? { path, code, message }
		: {
				path,
				code,
				message: `${message} Did you mean "${suggestion}"?`,
				suggestion,
			};
}

function labelOf(resolved: ResolvedSpec, ref: string): string {
	return typeof resolved.spec?.name === "string" ? resolved.spec.name : ref;
}

/** Every declaration `resolved` declares or inherits, in order. */
function declarationsOf(
	resolved: ResolvedSpec,
	ref: string,
	seen: Set<ResolvedSpec>,
): Decl[] {
	if (seen.has(resolved)) return [];
	seen.add(resolved);
	const found: Decl[] = [];
	for (const [childRef, child] of Object.entries(resolved.extends ?? {})) {
		found.push(...declarationsOf(child, childRef, seen));
	}
	const spec = resolved.spec as unknown as Record<string, unknown>;
	for (const collection of COLLECTIONS) {
		const declared = spec?.[collection];
		if (!isObject(declared)) continue;
		for (const [name, value] of Object.entries(declared)) {
			if (!isObject(value)) continue;
			found.push({
				kind: KIND_OF[collection],
				name,
				spec: value,
				...(collection === "views" ? { view: value } : {}),
				origin: labelOf(resolved, ref),
			});
		}
	}
	return found;
}

/** Every key of `providers` that `resolved` declares or inherits, in order. */
function providerKeysOf(
	resolved: ResolvedSpec,
	ref: string,
	seen: Set<ResolvedSpec>,
): ProviderKey[] {
	if (seen.has(resolved)) return [];
	seen.add(resolved);
	const found: ProviderKey[] = [];
	for (const [childRef, child] of Object.entries(resolved.extends ?? {})) {
		for (const key of providerKeysOf(child, childRef, seen)) {
			found.push({ ...key, nested: true });
		}
	}
	const providers = (resolved.spec as unknown as Record<string, unknown>)
		?.providers;
	if (isObject(providers)) {
		for (const [key, value] of Object.entries(providers)) {
			found.push({ key, spec: value, origin: labelOf(resolved, ref) });
		}
	}
	return found;
}

/** The keys of `providers` a `provider` of the spec can name: its own and those of the specs it extends directly. */
export const usableProviderKeys = (scope: Scope): string[] =>
	[...scope.providerKeys.values()]
		.filter((found) => found.nested !== true)
		.map((found) => found.key);

/**
 * The declarations in scope: those of `spec` and of the specs it extends.
 * Reports what `applicationOf` would throw for: a name taken twice, or by
 * different declarations of different specs.
 */
export function scopeOf(
	spec: Record<string, unknown>,
	extended: Readonly<Record<string, ResolvedSpec>>,
	issues: SpecIssue[],
): Scope {
	resumeFormulasOf(spec);
	const decls = new Map<string, Decl>();
	const byObject = new Map<object, Decl>();
	const extendedRefs = new Map<string, ResolvedSpec>();
	const reserved = new Set(catalog().reservedDeclarationNames);

	const refs = Array.isArray(spec.extends) ? spec.extends : [];
	const seen = new Set<ResolvedSpec>();
	for (const [index, ref] of refs.entries()) {
		if (typeof ref !== "string") continue;
		const resolved = Object.hasOwn(extended, ref) ? extended[ref] : undefined;
		if (!resolved) {
			issues.push(
				issue(
					["extends", index],
					"unresolved_extends",
					`The spec "${ref}" that this one extends was not loaded. Give a relative path to its afora.json or a package that ships one.`,
				),
			);
			continue;
		}
		extendedRefs.set(ref, resolved);
		for (const decl of declarationsOf(resolved, ref, seen)) {
			const same = decls.get(decl.name);
			if (same) {
				if (same.spec === decl.spec) continue;
				issues.push(
					issue(
						["extends", index],
						"extends_conflict",
						`${decl.kind} "${decl.name}" of "${decl.origin}" is a different declaration from the ${same.kind} "${same.name}" of "${same.origin}". Rename one of them.`,
					),
				);
				continue;
			}
			const other = byObject.get(decl.spec);
			if (other) {
				issues.push(
					issue(
						["extends", index],
						"extends_conflict",
						`The same ${decl.kind} is "${other.name}" in "${other.origin}" and "${decl.name}" in "${decl.origin}".`,
					),
				);
				continue;
			}
			const inherited: Decl = { ...decl, via: ref };
			decls.set(decl.name, inherited);
			byObject.set(decl.spec, inherited);
		}
	}

	const serviceNames = new Map<string, unknown>();
	const serviceMethods = new Map<string, ServiceMethods>();
	const serviceSeen = new Set<ResolvedSpec>();
	for (const resolved of extendedRefs.values()) {
		serviceNamesOf(resolved, serviceSeen, serviceNames, serviceMethods);
	}
	if (isObject(spec.services)) {
		for (const [key, value] of Object.entries(spec.services)) {
			serviceNames.set(key, value);
			keepMethods(key, value, serviceMethods);
		}
	}
	if (isObject(spec.remotes)) {
		for (const [key, value] of Object.entries(spec.remotes)) {
			if (!serviceNames.has(key)) serviceNames.set(key, { remote: value });
		}
	}
	const teams = teamsInScope(spec, extendedRefs);
	/** Whether a declaration cannot be given the name: it is one already, reserved, or a service a dependency names. */
	const isTaken = (name: string): boolean =>
		reserved.has(name) ||
		decls.has(name) ||
		serviceNames.has(name) ||
		teams.has(name) ||
		COLLECTIONS.some((collection) => {
			const declared = spec[collection];
			return isObject(declared) && Object.hasOwn(declared, name);
		});

	/** The names a fix already frees: only the collision it resolves carries it, once. */
	const freed = new Set<string>();
	for (const collection of COLLECTIONS) {
		const declared = spec[collection];
		if (declared === undefined) continue;
		if (!isObject(declared)) {
			issues.push(
				issue(
					[collection],
					"invalid_collection",
					`"${collection}" must be an object of declarations by name.`,
				),
			);
			continue;
		}
		for (const [name, value] of Object.entries(declared)) {
			const path = [collection, name];
			if (!isDeclarationName(name)) {
				issues.push(
					issue(
						path,
						"invalid_name",
						`"${name}" is not a valid declaration name: use PascalCase (letters and digits, starting with a capital), as Std properties are lowercase.`,
					),
				);
				continue;
			}
			if (reserved.has(name)) {
				issues.push(
					issue(
						path,
						"reserved_name",
						`"${name}" is exported by @afora/core (or is "App" or "Providers") and the generated code imports or exports it. Pick another name.`,
					),
				);
				continue;
			}
			if (!isObject(value)) {
				issues.push(
					issue(path, "invalid_declaration", `"${name}" must be an object.`),
				);
				continue;
			}
			const same = decls.get(name);
			if (same) {
				// Renaming the repository resolves this collision only when one of
				// the two is it: the one here, or the one that took the name.
				const resolves =
					collection === "repositories" ||
					(same.via === undefined && same.kind === "repository");
				const rename =
					resolves && !freed.has(name)
						? repositoryRenameFix(
								spec,
								name,
								same.via === undefined ? undefined : same.kind,
								isTaken,
							)
						: undefined;
				if (rename) freed.add(name);
				const found = issue(
					path,
					"name_collision",
					`${
						same.via === undefined
							? `"${name}" is already declared as a ${same.kind}; names are shared by every kind of declaration.`
							: `"${name}" is already declared by "${same.origin}" (extended); rename it.`
					}${rename ? ` Rename the repository to "${rename.name}".` : ""}`,
				);
				issues.push(rename ? { ...found, fix: rename.fix } : found);
				continue;
			}
			const decl: Decl = {
				kind: KIND_OF[collection],
				name,
				spec: value,
				...(collection === "views" ? { view: value } : {}),
				origin: typeof spec.name === "string" ? spec.name : "this spec",
			};
			decls.set(name, decl);
			byObject.set(value, decl);
		}
	}
	for (const decl of auditDeclarations(spec, extendedRefs)) {
		if (!decls.has(decl.name)) decls.set(decl.name, decl);
	}
	for (const decl of notificationDeclarations(spec)) {
		if (!decls.has(decl.name)) decls.set(decl.name, decl);
	}
	// Every declaration is known: a view is read from its source.
	resolveViews(decls);
	const providerKeys = new Map<string, ProviderKey>();
	const keySeen = new Set<ResolvedSpec>();
	const addKey = (found: ProviderKey, path: readonly (string | number)[]) => {
		const same = providerKeys.get(found.key);
		if (same === undefined) {
			providerKeys.set(found.key, found);
			return;
		}
		if (same.spec === found.spec) return;
		issues.push(
			issue(
				path,
				"provider_conflict",
				`The provider "${found.key}" of "${found.origin}" is a different provider from the "${found.key}" of "${same.origin}". Rename one of them.`,
			),
		);
	};
	for (const [index, ref] of refs.entries()) {
		const resolved = extendedRefs.get(ref);
		if (resolved === undefined) continue;
		for (const found of providerKeysOf(resolved, ref, keySeen)) {
			addKey({ ...found, via: ref }, ["extends", index]);
		}
	}
	if (isObject(spec.providers)) {
		for (const [key, value] of Object.entries(spec.providers)) {
			addKey(
				{
					key,
					spec: value,
					origin: typeof spec.name === "string" ? spec.name : "this spec",
				},
				["providers", key],
			);
		}
	}
	const publisherKeys = new Set<string>();
	const publisherSeen = new Set<ResolvedSpec>();
	for (const resolved of extendedRefs.values()) {
		publisherKeysOf(resolved, publisherSeen, publisherKeys);
	}
	if (isObject(spec.publishers)) {
		for (const key of Object.keys(spec.publishers)) publisherKeys.add(key);
	}
	return {
		decls,
		providerKeys,
		extended: extendedRefs,
		publisherKeys,
		serviceNames,
		serviceMethods,
		delivery: spec.delivery !== undefined,
		languages: languagesOf(spec.languages),
		jobs: jobsInScope(spec, extendedRefs),
		teams,
		flags: declaredFlags(spec, extendedRefs),
	};
}

/**
 * Checks `value` as the `environments` of a declaration at `path`: a list of
 * distinct names of declared environments. Gives the names, when a list.
 */
export function checkEnvironmentNames(
	value: unknown,
	path: readonly (string | number)[],
	scope: Scope,
	issues: SpecIssue[],
): string[] {
	if (value === undefined) return [];
	if (
		!Array.isArray(value) ||
		!value.every((item) => typeof item === "string")
	) {
		issues.push(issue(path, "invalid_option", "Must be an array of strings."));
		return [];
	}
	for (const [index, name] of value.entries()) {
		const here = [...path, index];
		const other = scope.decls.get(name);
		if (other?.kind !== "environment") {
			issues.push(
				issue(
					here,
					"unknown_environment",
					`"${name}" is not a declared environment.`,
				),
			);
		} else if (value.indexOf(name) !== index) {
			issues.push(
				issue(here, "duplicate_environment", `"${name}" is listed twice.`),
			);
		}
	}
	return value;
}
