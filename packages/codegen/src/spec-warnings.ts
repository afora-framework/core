/**
 * Warnings of a spec: what is valid, runs and type-checks, but most likely
 * does not do what its author meant. They never make a spec invalid:
 * `validateSpec` and its exit codes ignore them.
 */

import { genericUseCase } from "./catalog";
import { changeKeysLeftOut } from "./change-key-warnings";
import { ENSURE_KINDS } from "./ensure-kinds";
import { previousNamesInUse } from "./entity-schema";
import { comparedReadOf } from "./expression";
import { loginsWithoutRefresh } from "./generic-token";
import { jsonConditionsOf } from "./json-where";
import { MANY_KINDS } from "./many-kinds";
import { everyStepOf, isStepOf, listsOf } from "./nested-steps";
import { unreadableTokenChecks } from "./output";
import { tenantContextsOf } from "./repository-scope";
import { scopeOf } from "./scope";
import type { ResolvedSpec, SpecIssue } from "./spec/types";
import { undeclaredEventsOf } from "./subscriptions";
import { teamAuthWarnings } from "./team";
import { invitesWithoutLimits } from "./team-invitations";
import {
	checkedByTeam,
	rolesNotRead,
	scopesWithoutRole,
} from "./team-warnings";
import { wideSearchesOf } from "./text";
import { unknownHandledOf } from "./try";
import { unverifiedOutputs } from "./verify-email";
import { optionalBoundsOf } from "./where-operators";

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The `ensure` kinds that check what a value is against something else, as
 * a limit or a state: `exists` and `absent` are left out, since a unique key
 * or the identity of an entity already holds what they check.
 */
const CHECK_KINDS: ReadonlySet<string> = new Set(
	ENSURE_KINDS.map((info) => info.kind).filter(
		(kind) => kind !== "exists" && kind !== "absent",
	),
);

/**
 * The kinds that, against `$context`, check who calls (an owner) and not a
 * value a concurrent call changes. A limit from `$context` (`lessThan`,
 * `atMost`, ...) is still checked against what was read.
 */
const OWNER_KINDS: ReadonlySet<string> = new Set(["equals", "notEquals"]);

/** The steps that write through a repository. */
const WRITE_STEPS = [
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	...MANY_KINDS,
] as const;

/** The roots of the references in `value` (`$sold.total` gives `sold`). */
function rootsOf(value: unknown, roots: Set<string> = new Set()): Set<string> {
	if (typeof value === "string") {
		if (value.startsWith("$")) {
			const root = value.slice(1).split(".")[0];
			if (root) roots.add(root);
		}
		return roots;
	}
	if (Array.isArray(value)) {
		for (const item of value) rootsOf(item, roots);
		return roots;
	}
	if (isObject(value)) {
		// `{ "literal": x }` is a value as it is, never a reference.
		if (Object.keys(value).length === 1 && Object.hasOwn(value, "literal")) {
			return roots;
		}
		for (const item of Object.values(value)) rootsOf(item, roots);
	}
	return roots;
}

/** The use case `name`, in the spec or in a spec it extends. */
function useCaseOf(
	spec: Json,
	extended: Readonly<Record<string, ResolvedSpec>>,
	name: string,
): Json | undefined {
	const own = isObject(spec.useCases) ? spec.useCases[name] : undefined;
	if (isObject(own)) return own;
	for (const resolved of Object.values(extended)) {
		if (!isObject(resolved) || !isObject(resolved.spec)) continue;
		const found = useCaseOf(
			resolved.spec as unknown as Json,
			isObject(resolved.extends) ? resolved.extends : {},
			name,
		);
		if (found) return found;
	}
	return undefined;
}

/** What a call of a use case does, as far as its steps show it. */
interface Effects {
	/** Whether what it answers may come from a `find`. */
	readonly reads: boolean;
	/** Whether what it answers may come from an `increment`, and from no `find`. */
	readonly counts?: boolean;
	/** The first write, with the use case called for it when it is another. */
	readonly write?: string;
	/** The first check on a value a `find` read that a write follows. */
	readonly race?: { readonly ensure: string; readonly write: string };
}

/**
 * The effects of each use case, read once however many call it, following
 * each `call` to a use case of steps or a standard one. What code does is
 * not known, and a use case that calls itself adds nothing.
 */
function effectsFinder(
	find: (name: string) => Json | undefined,
): (name: string) => Effects {
	const known = new Map<string, Effects>();
	const effectsOf = (name: string): Effects => {
		const found = known.get(name);
		if (found !== undefined) return found;
		known.set(name, { reads: false });
		const useCase = find(name);
		const { implementation, dependencies, generic } = useCase ?? {};
		let effects: Effects = { reads: false };
		if (typeof generic === "string") {
			const actions = genericUseCase(generic)?.actions ?? [];
			const write = WRITE_STEPS.find((kind) => actions.includes(kind));
			effects = {
				reads: actions.some((action) => action.startsWith("find")),
				...(write === undefined ? {} : { write }),
			};
		} else if (
			isObject(implementation) &&
			Array.isArray(implementation.steps)
		) {
			effects = effectsOfSteps(implementation.steps, (key) => {
				const called = isObject(dependencies) ? dependencies[key] : undefined;
				return typeof called === "string"
					? { name: called, ...effectsOf(called) }
					: undefined;
			});
		}
		known.set(name, effects);
		return effects;
	};
	return effectsOf;
}

/** The effects of `steps`; `callOf` gives those of the dependency a `call` names. */
function effectsOfSteps(
	steps: readonly unknown[],
	callOf: (key: string) => (Effects & { readonly name: string }) | undefined,
): Effects {
	// The names bound to what a find read, or to a value made from it.
	const read = new Set<string>();
	// Those bound to what an increment gave, or to a value made from it: the
	// count of this call, which no concurrent one changes.
	const counted = new Set<string>();
	let check: string | undefined;
	let first: string | undefined;
	let race: Effects["race"];
	const wrote = (write: string): void => {
		first ??= write;
		if (check !== undefined) race ??= { ensure: check, write };
	};
	const isRead = (reference: string) =>
		[...rootsOf(reference)].some((root) => read.has(root));
	const isCounted = (value: unknown) =>
		[...rootsOf(value)].some((root) => counted.has(root));
	/** Reads a list in order, and gives whether it always returns. */
	const visit = (list: readonly unknown[]): boolean => {
		for (const step of list) {
			if (!isObject(step)) continue;
			// What a condition compares decides the steps after it, as an ensure does.
			if (step.when !== undefined)
				check ??= comparedReadOf(step.when, isRead, isCounted);
			if (Object.hasOwn(step, "return") && step.when === undefined) return true;
			if (Object.hasOwn(step, "cases")) {
				if (
					isObject(step.of) &&
					typeof step.cases === "string" &&
					isRead(step.cases)
				) {
					check ??= "cases";
				}
				// Only one of the lists runs: what one checked says nothing of another.
				const before = check;
				const after: (string | undefined)[] = [];
				for (const [, nested] of listsOf(step)) {
					check = before;
					if (!visit(nested)) after.push(check);
				}
				check = before ?? after.find((found) => found !== undefined);
				continue;
			}
			if (Object.hasOwn(step, "try")) {
				// It may fail after what it checked, which then decides the steps that follow.
				const before = check;
				const [tried, ...handlers] = listsOf(step).map(([, nested]) => nested);
				const after: (string | undefined)[] = [];
				if (!visit(tried ?? [])) after.push(check);
				const checked = check;
				for (const nested of handlers) {
					check = checked;
					if (!visit(nested)) after.push(check);
				}
				check = before ?? after.find((found) => found !== undefined);
				continue;
			}
			if (Object.hasOwn(step, "each")) {
				// An item of what was read was read too.
				const items = typeof step.each === "string" && isRead(step.each);
				if (items && typeof step.item === "string") read.add(step.item);
				const before = check;
				for (const [, nested] of listsOf(step)) {
					visit(nested);
					// The next item runs the steps above the check after it.
					if (before === undefined && check !== undefined) visit(nested);
				}
				const collected =
					typeof step.collect === "string" && isRead(step.collect);
				if (collected && typeof step.as === "string") read.add(step.as);
				continue;
			}
			if (typeof step.find === "string") {
				if (typeof step.as === "string") read.add(step.as);
				continue;
			}
			if (typeof step.ensure === "string") {
				const roots = rootsOf([step.value, step.other]);
				if (
					check === undefined &&
					CHECK_KINDS.has(step.ensure) &&
					// A check against the caller (an owner) is not one a concurrent call changes.
					!(OWNER_KINDS.has(step.ensure) && roots.has("context")) &&
					!isCounted([step.value, step.other]) &&
					[...roots].some((root) => read.has(root))
				) {
					check = step.ensure;
				}
				continue;
			}
			if (isObject(step.ensure)) {
				check ??= comparedReadOf(step.ensure, isRead, isCounted);
				continue;
			}
			const write = WRITE_STEPS.find((kind) => isStepOf(step, kind));
			if (write !== undefined) {
				wrote(write);
				if (write === "increment" && typeof step.as === "string") {
					counted.add(step.as);
				}
				continue;
			}
			const called =
				typeof step.call === "string" ? callOf(step.call) : undefined;
			if (called !== undefined) {
				const through = (what: string) =>
					what.includes(" in ") ? what : `${what} in "${called.name}"`;
				if (called.race !== undefined) {
					race ??= { ...called.race, write: through(called.race.write) };
				}
				if (called.write !== undefined) wrote(through(called.write));
				if (called.reads && typeof step.as === "string") read.add(step.as);
				if (called.counts && typeof step.as === "string") {
					counted.add(step.as);
				}
			}
			// A value made from what was read is still what was read.
			if (typeof step.as === "string") {
				const { as: _as, ...rest } = step;
				if ([...rootsOf(rest)].some((root) => read.has(root))) {
					read.add(step.as);
				}
				if (isCounted(rest)) counted.add(step.as);
			}
		}
		return false;
	};
	visit(steps);
	return {
		reads: read.size > 0,
		counts: counted.size > 0 && read.size === 0,
		...(first === undefined ? {} : { write: first }),
		...(race === undefined ? {} : { race }),
	};
}

/** The context key whose tenant the caller must hold scopes in, when `access` asks for it. */
function checkedTenantOf(access: unknown): unknown {
	return isObject(access) &&
		access.public !== true &&
		Array.isArray(access.scopes) &&
		access.scopes.length > 0 &&
		isObject(access.tenant)
		? access.tenant.context
		: undefined;
}

/**
 * `tenant_from_header`: an operation that reaches a scoped repository, served
 * by a sink whose `context.headers` gives the context key of the scope, when
 * the `access.context` of the use case does not give it from the caller and
 * its `access.tenant` does not ask for scopes held in that tenant.
 * Whoever sends the request then chooses the tenant, unchecked. It is right behind a
 * gateway that sets the header, so it is a warning.
 */
function tenantsFromHeaders(
	input: Json,
	extended: Readonly<Record<string, ResolvedSpec>>,
): SpecIssue[] {
	if (!isObject(input.outputs)) return [];
	const scope = scopeOf(input, extended, []);
	const warnings = new Map<string, SpecIssue>();
	for (const [output, spec] of Object.entries(input.outputs)) {
		if (!isObject(spec) || !Array.isArray(spec.pipe)) continue;
		const headers = new Map<string, unknown>();
		for (const stage of spec.pipe) {
			const options = isObject(stage) ? stage.options : undefined;
			const context = isObject(options) ? options.context : undefined;
			if (!isObject(context) || !isObject(context.headers)) continue;
			for (const entry of Object.entries(context.headers))
				headers.set(...entry);
		}
		if (headers.size === 0 || !Array.isArray(spec.commands)) continue;
		for (const command of spec.commands) {
			const held = scope.decls.get(String(command));
			if (held?.kind !== "command" || !isObject(held.spec.useCases)) continue;
			for (const [operation, name] of Object.entries(held.spec.useCases)) {
				const useCase = scope.decls.get(String(name));
				if (useCase?.kind !== "useCase") continue;
				const { access } = useCase.spec;
				const filled =
					isObject(access) && isObject(access.context) ? access.context : {};
				const checked =
					checkedTenantOf(access) ?? checkedByTeam(useCase.spec, scope);
				const key = [...tenantContextsOf(useCase, scope)].find(
					(found) =>
						headers.has(found) &&
						!Object.hasOwn(filled, found) &&
						found !== checked,
				);
				const path = ["commands", held.name, "useCases", operation];
				if (key === undefined || warnings.has(path.join("."))) continue;
				warnings.set(path.join("."), {
					path,
					code: "tenant_from_header",
					message: `"${useCase.name}" works in the tenant of the context key "${key}", which "${output}" takes from the header "${headers.get(key)}", so whoever sends the request chooses the tenant. Take it from the token: set "access": { "context": { "${key}": "claims.${key}" } } on "${useCase.name}", with the claim that holds it, or check the caller in it with "scopes" and "tenant": { "context": "${key}" }. Keep the header only behind a gateway that always sets it.`,
				});
			}
		}
	}
	return [...warnings.values()];
}

/**
 * `holds_without_caller`: an operation an output serves whose own steps ask
 * for a scope of the caller (`ensure: "holds"`), when its use case has no
 * `access` or a public one. The sinks authenticate only what declares an
 * access, so the step never has a caller and always fails.
 */
function holdsWithoutCaller(
	input: Json,
	extended: Readonly<Record<string, ResolvedSpec>>,
): SpecIssue[] {
	if (!isObject(input.outputs)) return [];
	const scope = scopeOf(input, extended, []);
	const warnings = new Map<string, SpecIssue>();
	for (const spec of Object.values(input.outputs)) {
		if (!isObject(spec) || !Array.isArray(spec.commands)) continue;
		for (const command of spec.commands) {
			const held = scope.decls.get(String(command));
			if (held?.kind !== "command" || !isObject(held.spec.useCases)) continue;
			for (const [operation, name] of Object.entries(held.spec.useCases)) {
				const useCase = scope.decls.get(String(name));
				if (useCase?.kind !== "useCase") continue;
				const { access, implementation } = useCase.spec;
				if (isObject(access) && access.public !== true) continue;
				if (
					!everyStepOf(implementation).some(
						({ step }) => step.ensure === "holds",
					)
				) {
					continue;
				}
				const path = ["commands", held.name, "useCases", operation];
				warnings.set(path.join("."), {
					path,
					code: "holds_without_caller",
					message: `"${useCase.name}" asks for a scope of the caller (ensure holds), and ${isObject(access) ? "its access is public" : "it has no access"}, so no output authenticates the call and the step always fails. Set "access": {} on "${useCase.name}", which asks for any authenticated caller, or list the "scopes" it needs.`,
				});
			}
		}
	}
	return [...warnings.values()];
}

/** The warnings of a complete spec, as `specWarnings` documents them; never throws. */
export function warningsOf(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
): SpecIssue[] {
	const warnings: SpecIssue[] = [];
	try {
		if (isObject(input)) {
			warnings.push(
				...tenantsFromHeaders(input, extended),
				...holdsWithoutCaller(input, extended),
			);
		}
	} catch {
		// As below.
	}
	try {
		if (isObject(input)) {
			const scope = scopeOf(input, extended, []);
			warnings.push(
				...changeKeysLeftOut(scope),
				...previousNamesInUse(input, scope),
				...loginsWithoutRefresh(scope),
				...unreadableTokenChecks(scope),
				...teamAuthWarnings(scope),
				...unverifiedOutputs(scope),
				...invitesWithoutLimits(scope),
				...scopesWithoutRole(scope),
				...rolesNotRead(scope),
				...unknownHandledOf(scope),
				...optionalBoundsOf(scope),
				...wideSearchesOf(scope),
				...jsonConditionsOf(scope),
			);
		}
	} catch {
		// As below.
	}
	try {
		if (isObject(input)) {
			warnings.push(...undeclaredEventsOf(input, scopeOf(input, extended, [])));
		}
	} catch {
		// As below.
	}
	try {
		if (!isObject(input) || !isObject(input.commands)) return warnings;
		const effectsOf = effectsFinder((name) => useCaseOf(input, extended, name));
		for (const [command, spec] of Object.entries(input.commands)) {
			if (!isObject(spec) || spec.transaction === true) continue;
			if (!isObject(spec.useCases)) continue;
			for (const [operation, name] of Object.entries(spec.useCases)) {
				if (typeof name !== "string") continue;
				const found = effectsOf(name).race;
				if (found === undefined) continue;
				warnings.push({
					path: ["commands", command, "useCases", operation],
					code: "read_then_write_without_transaction",
					message: `"${name}" checks a value it read (ensure ${found.ensure}) and then writes (${found.write}), and the command "${command}" does not set "transaction": true, so two concurrent calls can both pass the check. Set "transaction": true on "${command}": in memory and on a synchronous SQLite driver its calls then run one at a time. On Postgres also hold the row the check depends on (the parent of what is counted) with "lock": true on its find, by findBy<Key>; without it, a limit needs a unique key. An output that lists commands serves only those: if you write "${command}" for this, put every other use case it serves in a command it lists too.`,
				});
			}
		}
	} catch {
		// A warning is advice: a spec it cannot read gets none.
	}
	return warnings;
}
