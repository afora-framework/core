import { genericUseCase } from "./catalog";
import { selectedBy } from "./derive";
import { everyStepOf } from "./nested-steps";
import type { Decl, Scope } from "./scope";
import { scopeOf } from "./scope";
import { isObject } from "./spec/field";
import type { ResolvedSpec, SpecIssue } from "./spec/types";
import { isGeneric, isImported } from "./use-case";

type Json = Record<string, unknown>;

/** The standard use cases that make the entity: they take its owner, not its id. */
const MAKING: ReadonlySet<unknown> = new Set(["create", "register"]);

/** Who owns an entity: the key that says it, and the `owner` option that names the caller. */
interface Owner {
	readonly key: string;
	/** As another use case of the entity declares it. */
	readonly option?: Json;
}

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

const declOf = (
	scope: Scope,
	name: unknown,
	kind: Decl["kind"],
): Decl | undefined => {
	const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
	return decl?.kind === kind ? decl : undefined;
};

/** The entity of the repository `name`, unless the scope of the repository is its owner. */
function entityOf(
	scope: Scope,
	name: unknown,
	owners: ReadonlyMap<string, Owner>,
): string | undefined {
	const repository = declOf(scope, name, "repository")?.spec;
	const entity = repository?.entity;
	if (repository === undefined || typeof entity !== "string") return undefined;
	const owner = owners.get(entity);
	return owner !== undefined &&
		!(isObject(repository.scope) && repository.scope.key === owner.key)
		? entity
		: undefined;
}

/** The `owner` option of a standard use case, when it declares one. */
function ownerOptionOf({ spec }: Decl): Json | undefined {
	const owner = isObject(spec.options) ? spec.options.owner : undefined;
	return isGeneric(spec) && isObject(owner) ? owner : undefined;
}

/**
 * The entities that have an owner: those with the plugin `ownable`, and those
 * a standard use case declares an `owner` for.
 */
function ownersOf(scope: Scope): Map<string, Owner> {
	const owners = new Map<string, Owner>();
	for (const decl of scope.decls.values()) {
		const option = ownerOptionOf(decl);
		if (option === undefined) continue;
		const entity = declOf(scope, decl.spec.repository, "repository")?.spec
			.entity;
		if (typeof entity !== "string" || owners.has(entity)) continue;
		const key = typeof option.key === "string" ? option.key : "ownerId";
		owners.set(entity, { key, option });
	}
	for (const { kind, name, spec } of scope.decls.values()) {
		if (kind !== "entity" || owners.has(name)) continue;
		const plugins = Array.isArray(spec.plugins) ? spec.plugins : [];
		if (
			plugins.some(
				(plugin) => (isObject(plugin) ? plugin.name : plugin) === "ownable",
			)
		) {
			owners.set(name, { key: "ownerId" });
		}
	}
	return owners;
}

/** Whether `value` refers to the context of the call, where the caller is. */
function namesContext(value: unknown): boolean {
	if (typeof value === "string") return /^\$context(\.|$)/.test(value);
	if (Array.isArray(value)) return value.some(namesContext);
	return isObject(value) && Object.values(value).some(namesContext);
}

/**
 * Whether a use case may compare the owner with the caller: a step that
 * reads, checks or calls code with something of `$context`, or that calls a
 * use case that may. What code does cannot be read, so it may.
 */
function mayCheckCaller(
	useCase: Decl,
	scope: Scope,
	seen: Set<string> = new Set(),
): boolean {
	const { name, spec } = useCase;
	if (seen.has(name)) return false;
	seen.add(name);
	if (isImported(spec)) return true;
	if (isGeneric(spec)) {
		const { owner, before } = isObject(spec.options) ? spec.options : {};
		return owner !== undefined || before !== undefined;
	}
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	return everyStepOf(spec.implementation).some(({ step }) => {
		if (step.when !== undefined && namesContext(step.when)) return true;
		if (step.cases !== undefined && namesContext(step.cases)) return true;
		// `holds` asks for a scope of the caller.
		if (step.ensure === "holds") return true;
		if (
			step.find !== undefined ||
			step.ensure !== undefined ||
			step.run !== undefined
		) {
			return namesContext(step);
		}
		if (typeof step.call !== "string") return false;
		const called = declOf(scope, dependencies[step.call], "useCase");
		// A service is code.
		return called === undefined || mayCheckCaller(called, scope, seen);
	});
}

/** What a use case reaches of another owner, and how to say who may. */
interface Reached {
	readonly entity: string;
	readonly key: string;
	readonly fix: string;
}

/** What a standard use case reaches, when it could take an `owner` and has none. */
function reachedByGeneric(
	{ spec }: Decl,
	scope: Scope,
	owners: ReadonlyMap<string, Owner>,
): Reached | undefined {
	const taken = genericUseCase(String(spec.generic))?.options ?? [];
	const entity = entityOf(scope, spec.repository, owners);
	if (!taken.includes("owner") || entity === undefined) return undefined;
	const { key, option } = owners.get(entity) as Owner;
	if (MAKING.has(spec.generic)) {
		// One that is its own owner has none to give; the others may set it.
		const { omit, computed, values } = isObject(spec.options)
			? spec.options
			: ({} as Json);
		const set = [omit, computed].some((keys) => stringsOf(keys).includes(key));
		if (key === "id" || set || (isObject(values) && key in values)) {
			return undefined;
		}
	}
	const owner = JSON.stringify(option ?? { context: "userId" });
	return { entity, key, fix: `"owner": ${owner} to its options` };
}

/** What the steps of a use case find by an id the input gives. */
function reachedBySteps(
	{ spec }: Decl,
	scope: Scope,
	owners: ReadonlyMap<string, Owner>,
): Reached | undefined {
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	for (const { step } of everyStepOf(spec.implementation)) {
		if (typeof step.find !== "string") continue;
		const [dependency = "", action] = step.find.split(".");
		const [id] = Array.isArray(step.args) ? step.args : [];
		if (action !== "findById" || !/^\$input\./.test(String(id))) continue;
		const entity = entityOf(scope, dependencies[dependency], owners);
		if (entity === undefined) continue;
		const { key } = owners.get(entity) as Owner;
		const found = `$${String(step.as ?? "found")}.${key}`;
		return {
			entity,
			key,
			fix: `an ensure that compares "${found}" with the caller in "$context"`,
		};
	}
	return undefined;
}

/** Whether `access` asks for a caller and for nothing else of it. */
const takesAnyCaller = (access: unknown): boolean =>
	isObject(access) &&
	access.public !== true &&
	access.owner === undefined &&
	stringsOf(access.scopes).length === 0;

/**
 * `owner_not_declared`: an output serves to any authenticated caller a use
 * case that reaches an entity with an owner by what the input says, and
 * nothing in the spec compares the two. An operation for administrators is
 * right so, and says it with the `scopes` it asks for. It never makes a spec
 * invalid, and never throws.
 */
export function ownerNotesOf(
	input: unknown,
	extended: Readonly<Record<string, ResolvedSpec>>,
): SpecIssue[] {
	if (!isObject(input) || !isObject(input.outputs)) return [];
	const notes = new Map<string, SpecIssue>();
	try {
		const scope = scopeOf(input, extended, []);
		const owners = ownersOf(scope);
		if (owners.size === 0) return [];
		for (const [output, spec] of Object.entries(input.outputs)) {
			if (!isObject(spec)) continue;
			const served = stringsOf(spec.commands).flatMap((name, index) => {
				const command = declOf(scope, name, "command")?.spec;
				return Object.entries(
					isObject(command?.useCases) ? command.useCases : {},
				).flatMap(([operation, held]) => {
					const useCase = declOf(scope, held, "useCase");
					return useCase === undefined
						? []
						: {
								id: `${name}.${operation}`,
								tags: [
									...stringsOf(command?.tags),
									...stringsOf(useCase.spec.tags),
								],
								useCase,
								index,
							};
				});
			});
			const kept = new Set(
				selectedBy(spec.pipe, served, true)?.map(({ id }) => id),
			);
			for (const { id, useCase, index } of served) {
				const { name, spec: declared, via } = useCase;
				if (notes.has(name) || !kept.has(id)) continue;
				if (!takesAnyCaller(declared.access)) continue;
				if (mayCheckCaller(useCase, scope)) continue;
				const reached = isGeneric(declared)
					? reachedByGeneric(useCase, scope, owners)
					: reachedBySteps(useCase, scope, owners);
				if (reached === undefined) continue;
				const { entity, key, fix } = reached;
				notes.set(name, {
					path:
						via === undefined
							? ["useCases", name]
							: ["outputs", output, "commands", index],
					code: "owner_not_declared",
					message: `"${name}" lets any signed-in caller reach a ${entity} of another owner ("${key}"). Add ${fix}, or, if that is meant, "scopes" to its access.`,
				});
			}
		}
	} catch {
		// A note is advice: a spec it cannot read gets none.
	}
	return [...notes.values()];
}
