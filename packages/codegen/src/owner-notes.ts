import { genericUseCase } from "./catalog";
import { selectedBy } from "./derive";
import { fieldsOfDecl } from "./graph";
import { derivedFromInput, keptOut } from "./input-keys";
import { manyOf } from "./many-kinds";
import { everyStepOf } from "./nested-steps";
import { comparesCaller, referencesOf } from "./owner-checks";
import type { Decl, Scope } from "./scope";
import { scopeOf } from "./scope";
import { isObject } from "./spec/field";
import type { ResolvedSpec, SpecIssue } from "./spec/types";
import { isGeneric, isImported } from "./use-case";

type Json = Record<string, unknown>;

/** The standard use cases that make the entity: they take its owner, not its id. */
const MAKING: ReadonlySet<unknown> = new Set([
	"create",
	"register",
	"apiKeyCreate",
	"import",
	"importRun",
]);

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

/** Whether a standard use case checks the caller, or runs code before it that may. */
function genericChecksCaller({ spec }: Decl): boolean {
	const { owner, before } = isObject(spec.options) ? spec.options : {};
	return owner !== undefined || before !== undefined;
}

/** The claims that name a person; any other may say only where they belong. */
const PERSONAL = /^(subject|claims\.(sub|email|username|user_?id))$/i;

/**
 * Whether a context key of `useCase` says who the caller is. The key of a
 * tenant does not, nor one filled from a claim that names no person, unless a
 * standard use case takes it as the `owner`.
 */
function callerKeyOf(
	{ spec }: Decl,
	scope: Scope,
	owners: ReadonlyMap<string, Owner>,
): (key: string) => boolean {
	const tenants = new Set<unknown>();
	for (const { kind, spec: declared } of scope.decls.values()) {
		const { scope: held, access } = declared;
		if (kind === "repository" && isObject(held)) tenants.add(held.context);
		if (kind === "useCase" && isObject(access) && isObject(access.tenant)) {
			tenants.add(access.tenant.context);
		}
	}
	const named = new Set(
		[...owners.values()].map(({ option }) => option?.context),
	);
	const { access } = spec;
	const filled =
		isObject(access) && isObject(access.context) ? access.context : {};
	return (key) =>
		!tenants.has(key) &&
		(named.has(key) ||
			!Object.hasOwn(filled, key) ||
			PERSONAL.test(String(filled[key])));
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
		// One it leaves out may still be derived from what the input gives.
		const made = declOf(scope, entity, "entity");
		const derived =
			made !== undefined && derivedFromInput(spec, made, scope).has(key);
		if (key === "id" || (!derived && keptOut(spec).includes(key))) {
			return undefined;
		}
	}
	const owner = JSON.stringify(option ?? { context: "userId" });
	return { entity, key, fix: `"owner": ${owner} to its options` };
}

const isReference = (value: unknown): value is string =>
	typeof value === "string" && value.startsWith("$");

/**
 * Whether every row a `where` lets through is held by an equality that `holds`
 * tells of: beside its `or`, or in each branch of it. An `in` is one
 * when each of its items would be. Another operator holds none: what a `not`
 * leaves out says nothing of whose rows they are.
 */
function heldBy(
	where: unknown,
	hasOr: boolean,
	holds: (equal: ReadonlyMap<string, string>) => boolean,
): boolean {
	if (!isObject(where)) return false;
	const equal = new Map(
		Object.entries(where).filter((entry): entry is [string, string] =>
			isReference(entry[1]),
		),
	);
	if (holds(equal)) return true;
	for (const [key, value] of Object.entries(where)) {
		const items = isObject(value) && Array.isArray(value.in) ? value.in : [];
		if (
			items.length > 0 &&
			items.every((item) => isReference(item) && holds(new Map([[key, item]])))
		)
			return true;
	}
	return (
		!hasOr &&
		Array.isArray(where.or) &&
		where.or.length > 0 &&
		where.or.every((branch) => heldBy(branch, true, holds))
	);
}

/** The repository a step reaches by an id, the id, and whether it writes at once. */
function byIdOf(
	step: Json,
): { repository: string; id: unknown; writes: boolean } | undefined {
	if (typeof step.increment === "string") {
		return { repository: step.increment, id: step.id, writes: true };
	}
	if (typeof step.patch === "string") {
		return { repository: step.patch, id: step.id, writes: true };
	}
	const many = manyOf(step);
	if (many !== undefined) {
		return { repository: many.repository, id: step.where, writes: true };
	}
	for (const kind of ["delete", "restore"]) {
		const repository = step[kind];
		if (typeof repository === "string") {
			return { repository, id: step.value, writes: true };
		}
	}
	if (typeof step.find !== "string") return undefined;
	const [repository = "", action] = step.find.split(".");
	const [id] = Array.isArray(step.args) ? step.args : [];
	return action === "findById" ? { repository, id, writes: false } : undefined;
}

/**
 * What the steps of a use case find, or write, by an id the input gives and
 * never compare with the caller. An `access.owner` says that an input key
 * holds the caller, not that the row is theirs.
 */
function reachedBySteps(
	useCase: Decl,
	scope: Scope,
	owners: ReadonlyMap<string, Owner>,
): Reached | undefined {
	const { spec } = useCase;
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	const callerKey = callerKeyOf(useCase, scope, owners);
	const given =
		isObject(spec.access) && isObject(spec.access.owner)
			? spec.access.owner.input
			: undefined;
	const callerInputs = new Set(typeof given === "string" ? [given] : []);
	const isCaller = (reference: string) => {
		const [name, key = ""] = reference.split(".");
		return name === "$input"
			? callerInputs.has(key)
			: name === "$context" && callerKey(key);
	};
	for (const { step, path: at } of everyStepOf(spec.implementation)) {
		const reached = byIdOf(step);
		if (reached === undefined) continue;
		const ids = referencesOf(reached.id);
		const inputs = ids.filter((id) => id.startsWith("$input."));
		const many = manyOf(step) !== undefined;
		// An id made of the caller finds only what is theirs. Many rows are
		// those of every owner, unless the `where` asks for one.
		if (!many && (inputs.length === 0 || ids.some(isCaller))) continue;
		const repository = dependencies[reached.repository];
		const entity = entityOf(scope, repository, owners);
		if (entity === undefined) continue;
		const { key } = owners.get(entity) as Owner;
		// A write whose `where` asks for the caller writes only what is theirs.
		const asksCaller = (equal: ReadonlyMap<string, string>) =>
			isCaller(equal.get(key) ?? "");
		// The rows of a scoped repository are those of the tenant of the call.
		const held = declOf(scope, repository, "repository")?.spec.scope;
		const compares = (found: readonly string[]) => {
			const row = new Set(
				found.map((id) => id.split(".").slice(0, 2).join(".")),
			);
			if (typeof step.as === "string") row.add(`$${step.as}`);
			if (isObject(held)) row.add(`$context.${String(held.context)}`);
			return comparesCaller(useCase, scope, {
				...{ row, key, at, callerKey, callerInputs },
			});
		};
		// A key named `or` is one of the entity, and no operator.
		const made = declOf(scope, entity, "entity");
		const hasOr =
			made !== undefined && Object.hasOwn(fieldsOfDecl(made) ?? {}, "or");
		const checked = many
			? heldBy(
					step.where,
					hasOr,
					(equal) =>
						asksCaller(equal) ||
						compares(
							[...equal.values()].filter((id) => id.startsWith("$input.")),
						),
				)
			: (typeof step.patch === "string" &&
					heldBy(step.where, true, asksCaller)) ||
				compares(inputs);
		if (checked) continue;
		const caller =
			typeof given === "string"
				? `"$input.${given}"`
				: 'the caller in "$context"';
		return {
			entity,
			key,
			fix:
				many || typeof step.patch === "string"
					? `"${key}": ${typeof given === "string" ? caller : "the caller"} to the "where" of its ${manyOf(step)?.kind ?? "patch"}`
					: reached.writes
						? typeof step.restore === "string"
							? `a findMany with "where": { "id": ${JSON.stringify(step.value)} } and "withDeleted": true, since the row is deleted, and an ensure before the write that compare the "${key}" of its first item with ${caller}`
							: `a find and an ensure before the write that compare its "${key}" with ${caller}`
						: `an ensure that compares "$${String(step.as ?? "found")}${step.include === undefined ? "" : ".entity"}.${key}" with ${caller}`,
		};
	}
	return undefined;
}

/** Whether `access` asks for a caller and for no scope. */
const takesAnyCaller = (access: unknown): access is Json =>
	isObject(access) &&
	access.public !== true &&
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
				const reached = isImported(declared)
					? // What code does cannot be read.
						undefined
					: !isGeneric(declared)
						? reachedBySteps(useCase, scope, owners)
						: declared.access.owner !== undefined ||
								genericChecksCaller(useCase)
							? undefined
							: reachedByGeneric(useCase, scope, owners);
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
