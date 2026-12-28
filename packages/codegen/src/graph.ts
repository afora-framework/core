import { type StdPropertyInfo, stdProperty } from "./catalog";
import { declaredBy } from "./jobs";
import { type Field, parseField, parseFields } from "./model";
import { everyStepOf } from "./nested-steps";
import { caughtAs } from "./retry";
import type { Decl, Scope } from "./scope";
import { isListResponseSpec } from "./spec/field";
import type { EnumValue, SpecIssue } from "./spec/types";
import { typesOfDecl, viewsInReturn } from "./views";

/** The fields of a declaration that has them, parsed (malformed ones are left out). */
export function fieldsOfDecl(decl: Decl): Record<string, Field> | undefined {
	if (
		decl.kind !== "blueprint" &&
		decl.kind !== "record" &&
		decl.kind !== "entity" &&
		decl.kind !== "environment"
	) {
		return undefined;
	}
	// What a view past its bounds gives is unknown.
	if (decl.tooLarge !== undefined) return undefined;
	const sink: SpecIssue[] = [];
	return parseFields(decl.spec.fields, [], sink) ?? undefined;
}

/** The names of the declarations (PascalCase types) `fields` use, at any depth of inline fields and variants. */
export function typesIn(fields: Readonly<Record<string, Field>>): string[] {
	const found: string[] = [];
	const visit = (field: Field): void => {
		if (field.kind === "type") {
			if (/^[A-Z]/.test(field.type)) found.push(field.type);
		} else if (field.kind === "inline") {
			for (const inner of Object.values(field.fields)) visit(inner);
		} else if (field.kind === "variant") {
			for (const target of Object.values(field.variants)) {
				if ("type" in target) found.push(target.type);
				else for (const inner of Object.values(target.fields)) visit(inner);
			}
		}
	};
	for (const field of Object.values(fields)) visit(field);
	return found;
}

/**
 * The entities `fields` hold, at any depth (inline fields, variants,
 * blueprints and records), stopping at each entity: the ones a repository
 * needs in its `relations`.
 */
export function entitiesIn(
	fields: Readonly<Record<string, Field>>,
	scope: Scope,
): Set<string> {
	const found = new Set<string>();
	const seen = new Set<string>();
	const walk = (held: Readonly<Record<string, Field>>): void => {
		for (const name of typesIn(held)) {
			const decl = scope.decls.get(name);
			if (decl === undefined || seen.has(name)) continue;
			seen.add(name);
			if (decl.kind === "entity") found.add(name);
			else if (decl.kind === "blueprint" || decl.kind === "record") {
				walk(fieldsOfDecl(decl) ?? {});
			}
		}
	};
	walk(fields);
	return found;
}

function stringsOf(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}

/** The names of the parent repositories of a repository spec (`parents.<key>.repository`). */
export function parentRepositoriesOf(parents: unknown): string[] {
	if (typeof parents !== "object" || parents === null || Array.isArray(parents))
		return [];
	return Object.values(parents)
		.map((parent) =>
			typeof parent === "object" && parent !== null
				? (parent as { readonly repository?: unknown }).repository
				: undefined,
		)
		.filter((name): name is string => typeof name === "string");
}

/** Everything a use case declaration refers to by name: blueprints, types of inline fields, dependencies, errors and the classes of its steps. */
export function useCaseNamesOf(decl: Decl): string[] {
	const { spec } = decl;
	const names: string[] = [];
	// A standard use case: its repository and the errors of its options.
	if (typeof spec.repository === "string") names.push(spec.repository);
	const options = spec.options as
		| {
				errors?: unknown;
				dependencies?: unknown;
				throws?: unknown;
				sessions?: unknown;
				links?: unknown;
				factors?: unknown;
				identities?: unknown;
		  }
		| undefined;
	names.push(
		...stringsOf([
			options?.sessions,
			options?.links,
			options?.factors,
			options?.identities,
		]),
	);
	for (const named of [options?.errors, options?.dependencies]) {
		if (named && typeof named === "object") {
			names.push(
				...Object.values(named).filter(
					(value): value is string => typeof value === "string",
				),
			);
		}
	}
	names.push(...stringsOf(options?.throws));
	for (const key of ["input", "response", "context", "parts"]) {
		const ref = spec[key];
		if (key === "response" && isListResponseSpec(ref)) {
			const field = parseField(ref, [], []);
			if (field) names.push(...typesIn({ response: field }));
		} else if (typeof ref === "string") names.push(ref);
		else if (ref && typeof ref === "object") {
			const fields = parseFields((ref as { fields?: unknown }).fields, [], []);
			if (fields) names.push(...typesIn(fields));
		}
	}
	if (spec.dependencies && typeof spec.dependencies === "object") {
		names.push(
			...Object.values(spec.dependencies).filter(
				(value): value is string => typeof value === "string",
			),
		);
	}
	names.push(...stringsOf(spec.errors));
	for (const { step } of everyStepOf(spec.implementation)) {
		names.push(...stringsOf([step.build, step.error]), ...caughtAs(step));
	}
	return names;
}

/** The declarations (by name, in scope) that `decl` needs to be declared first. */
function dependenciesOf(decl: Decl, scope: Scope): string[] {
	let names: string[] = [];
	switch (decl.kind) {
		case "property":
			if (typeof decl.spec.base === "string") names = [decl.spec.base];
			break;
		case "repository":
			names = [
				...(typeof decl.spec.entity === "string" ? [decl.spec.entity] : []),
				...stringsOf(decl.spec.relations),
				...stringsOf(decl.spec.environments),
				...parentRepositoriesOf(decl.spec.parents),
			];
			break;
		case "exception":
			break;
		case "useCase":
			names = [
				...useCaseNamesOf(decl).map((name) => declaredBy(name, scope)),
				...everyStepOf(decl.spec.implementation).flatMap(({ step }) =>
					viewsInReturn(step.return, scope),
				),
			];
			break;
		case "command": {
			const context = decl.spec.context;
			if (typeof context === "string") names.push(context);
			else if (context && typeof context === "object") {
				const fields = parseFields(
					(context as { fields?: unknown }).fields,
					[],
					[],
				);
				if (fields) names.push(...typesIn(fields));
			}
			names.push(...stringsOf(decl.spec.environments));
			if (decl.spec.resources && typeof decl.spec.resources === "object") {
				names.push(...Object.keys(decl.spec.resources));
			}
			if (decl.spec.useCases && typeof decl.spec.useCases === "object") {
				names.push(
					...Object.values(decl.spec.useCases).filter(
						(value): value is string => typeof value === "string",
					),
				);
			}
			break;
		}
		case "output":
			names = stringsOf(decl.spec.commands);
			break;
		default: {
			names = typesOfDecl(decl);
		}
	}
	return [...new Set(names)].filter((name) => scope.decls.has(name));
}

/**
 * The cycles of a directed graph, by a depth-first walk from each of `roots`
 * in turn (skipping nodes already walked) along `next`, each as the path that
 * closes it (`[a, b, a]`). With `first`, it stops at the first cycle.
 */
export function cyclesOf(
	roots: readonly string[],
	next: (node: string) => readonly string[],
	first = false,
): string[][] {
	const cycles: string[][] = [];
	const state = new Map<string, "open" | "done">();
	const stack: string[] = [];
	const visit = (node: string): void => {
		state.set(node, "open");
		stack.push(node);
		for (const to of next(node)) {
			if (first && cycles.length > 0) break;
			if (state.get(to) === "open") {
				cycles.push([...stack.slice(stack.indexOf(to)), to]);
			} else if (!state.has(to)) visit(to);
		}
		stack.pop();
		state.set(node, "done");
	};
	for (const root of roots) {
		if (first && cycles.length > 0) break;
		if (!state.has(root)) visit(root);
	}
	return cycles;
}

/**
 * The own declarations in an order where each comes after what it needs
 * (ties by name, so the order is deterministic), and the cycles found.
 */
export function orderOf(
	own: readonly Decl[],
	scope: Scope,
): { order: Decl[]; cycles: string[][] } {
	const ownNames = new Set(own.map((decl) => decl.name));
	const needs = new Map(
		own.map((decl) => [
			decl.name,
			dependenciesOf(decl, scope).filter((name) => ownNames.has(name)),
		]),
	);
	const cycles = cyclesOf(
		[...ownNames].sort(),
		(name) => needs.get(name) ?? [],
	);

	const remaining = new Map(
		[...needs].map(([name, list]) => [name, new Set(list)]),
	);
	const order: Decl[] = [];
	const byName = new Map(own.map((decl) => [decl.name, decl]));
	while (remaining.size > 0) {
		const ready = [...remaining]
			.filter(([, list]) => list.size === 0)
			.map(([name]) => name)
			.sort();
		const next = ready[0];
		if (next === undefined) break;
		order.push(byName.get(next) as Decl);
		remaining.delete(next);
		for (const list of remaining.values()) list.delete(next);
	}
	return { order, cycles };
}

/** What a property is, once its chain of declarations is followed to the end. */
export type Root =
	| { readonly kind: "std"; readonly info: StdPropertyInfo }
	| { readonly kind: "enum"; readonly values: readonly EnumValue[] }
	| { readonly kind: "opaque" };

/** The root of a property type: a Std property, an enum or an opaque import; `undefined` if it is none. */
export function rootOf(
	type: string,
	scope: Scope,
	seen: ReadonlySet<string> = new Set(),
): Root | undefined {
	if (/^[a-z]/.test(type)) {
		const info = stdProperty(type);
		return info?.usable ? { kind: "std", info } : undefined;
	}
	const decl = scope.decls.get(type);
	if (decl?.kind !== "property" || seen.has(type)) return undefined;
	const { spec } = decl;
	if (spec.opaque === true) return { kind: "opaque" };
	if (Array.isArray(spec.enum)) {
		return { kind: "enum", values: spec.enum as EnumValue[] };
	}
	if (typeof spec.base === "string") {
		return rootOf(spec.base, scope, new Set([...seen, type]));
	}
	return undefined;
}

/** Whether `field` is an object (not a list) property with a flag of its root. */
export function flagOf(
	field: Field,
	flag: "unique" | "sensitive",
	scope: Scope,
): boolean {
	if (field.kind !== "type") return false;
	if (flag === "unique" && field.list) return false;
	const root = rootOf(field.type, scope);
	return root?.kind === "std" && root.info[flag];
}
