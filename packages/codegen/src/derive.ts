/**
 * What a spec leaves out and its declarations already say: the actions and
 * relations of a repository, the commands of an output that names none, the
 * transaction they need and the statuses of its exceptions. A value the spec
 * gives is never changed, and a spec valid without derivation gets nothing.
 */
import { catalog, genericUseCase, KEYLESS_REPOSITORY_ACTIONS } from "./catalog";
import { fieldsOfDecl, parentRepositoriesOf, typesIn } from "./graph";
import type { Field } from "./model";
import { isImportObject } from "./provider";
import { type Decl, type Scope, scopeOf } from "./scope";
import { isObject } from "./spec/field";
import {
	COLLECTIONS,
	type CodegenOptions,
	type DeclKind,
	type DerivedSpec,
	type DerivedValue,
	KIND_OF,
	type ResolvedSpec,
	type Spec,
} from "./spec/types";
import { specWarnings } from "./spec-warnings";
import { isContractUseCase, isGeneric } from "./use-case";

type Json = Record<string, unknown>;
type Path = readonly (string | number)[];

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const stringsOf = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

/** A copy of `target` with `value` at `path`; what is beside the path is shared. */
function withValue(target: unknown, path: Path, value: unknown): unknown {
	const [key, ...rest] = path;
	if (key === undefined) return value;
	const base = isObject(target) ? target : {};
	const held = Object.hasOwn(base, key) ? base[key] : undefined;
	return { ...base, [key]: withValue(held, rest, value) };
}

/** The spec as it is filled in, and what was filled in. */
class Draft {
	readonly derived: DerivedValue[] = [];

	constructor(
		public spec: Json,
		private readonly extended: Readonly<Record<string, ResolvedSpec>>,
	) {}

	set(path: Path, value: unknown, from: readonly Path[]): void {
		this.spec = withValue(this.spec, path, value) as Json;
		this.derived.push({ path, value, from });
	}

	/** The declarations in scope, with what was filled in so far. */
	scope(): Scope {
		return scopeOf(this.spec, this.extended, []);
	}
}

const isOwn = (decl: Decl): boolean => decl.via === undefined;

const declsOf = (scope: Scope, kind: DeclKind): Decl[] =>
	[...scope.decls.values()].filter((decl) => decl.kind === kind);

/** Where `decl` is in the JSON; an inherited one, the entry of `extends` it comes through. */
function pathOf(decl: Decl, spec: Json): Path {
	if (decl.via !== undefined) {
		return ["extends", stringsOf(spec.extends).indexOf(decl.via)];
	}
	const collection = COLLECTIONS.find((key) => KIND_OF[key] === decl.kind);
	return [collection as string, decl.name];
}

const declOf = (
	scope: Scope,
	name: unknown,
	kind: DeclKind,
): Decl | undefined => {
	const decl = typeof name === "string" ? scope.decls.get(name) : undefined;
	return decl?.kind === kind ? decl : undefined;
};

/** The names of an object of `key -> declaration name` (`dependencies`, `useCases`). */
const namesIn = (value: unknown): string[] =>
	isObject(value)
		? Object.values(value).filter(
				(name): name is string => typeof name === "string",
			)
		: [];

/** The steps of a use case; none for one in code, a contract or a standard one. */
function stepsOf(useCase: Decl): readonly Json[] {
	const { implementation } = useCase.spec;
	return isObject(implementation) && Array.isArray(implementation.steps)
		? implementation.steps.filter(isObject)
		: [];
}

// ----------------------------------------------------------------- relations

/**
 * The entities `field` holds, at any depth, stopping at each entity: what
 * `missing_relation` and `extra_relation` of the validator ask for.
 */
function entitiesHeld(field: Field, scope: Scope): Set<string> {
	const found = new Set<string>();
	const seen = new Set<string>();
	const walk = (fields: Readonly<Record<string, Field>>): void => {
		for (const name of typesIn(fields)) {
			const decl = scope.decls.get(name);
			if (decl === undefined || seen.has(name)) continue;
			seen.add(name);
			if (decl.kind === "entity") found.add(name);
			else if (decl.kind === "blueprint" || decl.kind === "record") {
				walk(fieldsOfDecl(decl) ?? {});
			}
		}
	};
	walk({ field });
	return found;
}

/**
 * `relations`, for a repository whose entity holds others: the one repository
 * of each. With none, or several to choose from, it is left for the author.
 */
function deriveRelations(draft: Draft): void {
	const scope = draft.scope();
	const repositories = declsOf(scope, "repository");
	for (const repository of repositories.filter(isOwn)) {
		if (repository.spec.relations !== undefined) continue;
		const entity = declOf(scope, repository.spec.entity, "entity");
		if (entity === undefined) continue;
		const from: Path[] = [];
		const held = new Set<string>();
		for (const [key, field] of Object.entries(fieldsOfDecl(entity) ?? {})) {
			const entities = entitiesHeld(field, scope);
			if (entities.size === 0) continue;
			for (const name of entities) held.add(name);
			from.push(
				isOwn(entity)
					? [...pathOf(entity, draft.spec), "fields", key]
					: pathOf(entity, draft.spec),
			);
		}
		const related = [...held]
			.sort(byName)
			.map((name) =>
				repositories.filter((other) => other.spec.entity === name),
			);
		if (related.length === 0 || related.some((found) => found.length !== 1)) {
			continue;
		}
		const found = related.flat();
		draft.set(
			["repositories", repository.name, "relations"],
			found.map((other) => other.name),
			[...from, ...found.map((other) => pathOf(other, draft.spec))],
		);
	}
}

// ------------------------------------------------------------------- actions

/** The actions a `find` step does not take: they write, or run a function. */
const NOT_FOUND_BY_STEPS: ReadonlySet<string> = new Set([
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"forEachPage",
]);
const WRITE_STEPS = ["create", "update", "delete", "restore"] as const;
/** What the option `sessions` of a standard use case calls, as the validator asks. */
const SESSION_ACTIONS = ["create", "findById", "increment", "delete"];

const isFindAction = (action: string): boolean =>
	/^find(?:Many)?By./.test(action) ||
	(KEYLESS_REPOSITORY_ACTIONS.includes(action) &&
		!NOT_FOUND_BY_STEPS.has(action));

/** The order of the catalog; the keyed actions of one kind by name. */
function compareActions(a: string, b: string): number {
	const rank = (action: string): number =>
		action === "findById"
			? -3
			: action.startsWith("findBy")
				? -2
				: action.startsWith("findManyBy")
					? -1
					: KEYLESS_REPOSITORY_ACTIONS.indexOf(action);
	return rank(a) - rank(b) || byName(a, b);
}

/** What the spec shows of the use of each repository. */
class Uses {
	/** By repository, each action used and where. */
	readonly actions = new Map<string, Map<string, Path[]>>();
	/** The repositories given to code, whose calls the spec does not show. */
	readonly hidden = new Set<string>();

	add(repository: unknown, action: string, from: Path): void {
		if (typeof repository !== "string") return;
		const actions = this.actions.get(repository) ?? new Map<string, Path[]>();
		this.actions.set(repository, actions);
		actions.set(action, [...(actions.get(action) ?? []), from]);
	}

	hide(names: readonly string[]): void {
		for (const name of names) this.hidden.add(name);
	}
}

/** The actions a standard use case calls: those its plugin requires, and those its options add. */
function usesOfGeneric(spec: Json, path: Path, uses: Uses): void {
	const info =
		typeof spec.generic === "string" ? genericUseCase(spec.generic) : undefined;
	if (info === undefined) return;
	const own = (action: string, from = path) =>
		uses.add(spec.repository, action, from);
	for (const action of info.actions) own(action);
	const options = isObject(spec.options) ? spec.options : {};
	const { owner, token, sessions } = options;
	if (info.name === "restore" && isObject(owner) && owner.key !== "id") {
		own("exists", [...path, "options", "owner"]);
	}
	// The token version goes up by one when a session ends, or at each refresh.
	const raises =
		info.name === "refresh"
			? isObject(token) && token.rotate === true
			: (info.name === "logout" || info.name === "changePassword") &&
				isObject(token) &&
				token.versionFrom !== undefined;
	if (raises) own("increment", [...path, "options", "token"]);
	if (sessions !== undefined && info.options.includes("sessions")) {
		for (const action of SESSION_ACTIONS) {
			uses.add(sessions, action, [...path, "options", "sessions"]);
		}
	}
	// `before` and `after` are code, called with the dependencies of the options.
	uses.hide(namesIn(options.dependencies));
}

/**
 * The actions the steps of a use case call. Code is given every dependency
 * (a class written by hand, the function of a `run` step), so with it the
 * repositories among them count as hidden.
 */
function usesOfUseCase(useCase: Decl, path: Path, uses: Uses): void {
	const { dependencies, implementation } = useCase.spec;
	const steps = stepsOf(useCase);
	if (
		(isObject(implementation) && isImportObject(implementation)) ||
		steps.some((step) => Object.hasOwn(step, "run"))
	) {
		uses.hide(namesIn(dependencies));
		return;
	}
	const repositoryOf = (key: unknown): unknown =>
		typeof key === "string" &&
		isObject(dependencies) &&
		Object.hasOwn(dependencies, key)
			? dependencies[key]
			: undefined;
	for (const [index, step] of steps.entries()) {
		const here = [...path, "implementation", "steps", index];
		if (typeof step.find === "string") {
			const [key, action, ...rest] = step.find.split(".");
			if (action !== undefined && rest.length === 0 && isFindAction(action)) {
				uses.add(repositoryOf(key), action, here);
			}
		}
		for (const kind of WRITE_STEPS) {
			if (Object.hasOwn(step, kind))
				uses.add(repositoryOf(step[kind]), kind, here);
		}
	}
}

/**
 * `actions`: what the standard use cases, the steps and the repositories that
 * relate to it use. A repository code is given, or nothing uses, is left for
 * the author: `"actions" is required` says so.
 */
function deriveActions(draft: Draft): void {
	const scope = draft.scope();
	const uses = new Uses();
	for (const useCase of declsOf(scope, "useCase")) {
		const path = pathOf(useCase, draft.spec);
		if (!isOwn(useCase)) continue;
		if (isGeneric(useCase.spec)) usesOfGeneric(useCase.spec, path, uses);
		else usesOfUseCase(useCase, path, uses);
	}
	// What holds an entity, or the id of a parent, reads it by id.
	for (const repository of declsOf(scope, "repository").filter(isOwn)) {
		const path = pathOf(repository, draft.spec);
		const { relations, parents } = repository.spec;
		for (const name of stringsOf(relations)) {
			uses.add(name, "findById", [...path, "relations"]);
		}
		for (const name of parentRepositoriesOf(parents)) {
			uses.add(name, "findById", [...path, "parents"]);
		}
	}
	for (const repository of declsOf(scope, "repository").filter(isOwn)) {
		const { name, spec } = repository;
		if (spec.actions !== undefined || uses.hidden.has(name)) continue;
		const used = uses.actions.get(name);
		if (used === undefined) continue;
		const from = new Map<string, Path>();
		for (const path of [...used.values()].flat()) {
			from.set(JSON.stringify(path), path);
		}
		draft.set(
			["repositories", name, "actions"],
			[...used.keys()].sort(compareActions),
			[...from.values()],
		);
	}
}

// ------------------------------------------------------------------ commands

/**
 * The entity a use case is about: of the repository of a standard one; of the
 * first write of its steps, else of the first `find`; else, as for one in
 * code, the only entity among the repositories it declares, then among the
 * use cases it calls. `undefined` when that names none, or several.
 */
function entityOf(
	useCase: Decl,
	scope: Scope,
	seen: ReadonlySet<Decl> = new Set(),
): string | undefined {
	if (seen.has(useCase)) return undefined;
	const { spec } = useCase;
	const stored = (name: unknown): string | undefined => {
		const entity = declOf(scope, name, "repository")?.spec.entity;
		return declOf(scope, entity, "entity")?.name;
	};
	if (isGeneric(spec)) return stored(spec.repository);
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	const steps = stepsOf(useCase);
	const at = (key: unknown): string | undefined =>
		typeof key === "string" && Object.hasOwn(dependencies, key)
			? stored(dependencies[key])
			: undefined;
	for (const step of steps) {
		const kind = WRITE_STEPS.find((name) => Object.hasOwn(step, name));
		const entity = kind && at(step[kind]);
		if (entity !== undefined) return entity;
	}
	for (const step of steps) {
		if (typeof step.find !== "string") continue;
		const entity = at(step.find.split(".")[0]);
		if (entity !== undefined) return entity;
	}
	const only = (entities: readonly (string | undefined)[]) => {
		const found = new Set(entities.filter((name) => name !== undefined));
		return { count: found.size, entity: [...found][0] };
	};
	const names = namesIn(dependencies);
	const direct = only(names.map(stored));
	if (direct.count > 0) return direct.count === 1 ? direct.entity : undefined;
	const called = only(
		names.map((name) => {
			const child = declOf(scope, name, "useCase");
			return child && entityOf(child, scope, new Set([...seen, useCase]));
		}),
	);
	return called.count === 1 ? called.entity : undefined;
}

/** `"CreatePost"` is the operation `createPost`: one per use case, so two never collide. */
const operationOf = (useCase: string): string =>
	useCase.charAt(0).toLowerCase() + useCase.slice(1);

/** The use cases a use case is given (`dependencies`, and those of its options). */
const calledBy = ({ spec }: Decl): string[] => [
	...namesIn(spec.dependencies),
	...(isObject(spec.options) ? namesIn(spec.options.dependencies) : []),
];

/** Every repository a call of `useCases` reaches: through the use cases they call, relations and parents. */
function repositoriesReached(
	useCases: readonly string[],
	scope: Scope,
): Decl[] {
	const found = new Set<Decl>();
	const pending = [...useCases];
	const seen = new Set<string>();
	for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
		if (seen.has(name)) continue;
		seen.add(name);
		const decl = scope.decls.get(name);
		if (decl?.kind === "useCase") {
			const { repository, options } = decl.spec;
			pending.push(...calledBy(decl));
			if (typeof repository === "string") pending.push(repository);
			if (isObject(options) && typeof options.sessions === "string") {
				pending.push(options.sessions);
			}
		} else if (decl?.kind === "repository") {
			found.add(decl);
			pending.push(...stringsOf(decl.spec.relations));
			for (const child of declsOf(scope, "repository")) {
				if (parentRepositoriesOf(child.spec.parents).includes(name)) {
					pending.push(child.name);
				}
			}
		}
	}
	return [...found];
}

/**
 * Whether a command over `useCases` may ask for a transaction: `commandOf`
 * refuses one whose repositories name different providers, or one whose
 * provider has none (`"transactions": false` in its catalog entry).
 */
function mayTransact(
	useCases: readonly string[],
	scope: Scope,
	spec: Json,
	options: CodegenOptions,
): boolean {
	const providers = new Map<string, unknown>();
	for (const repository of repositoriesReached(useCases, scope)) {
		const provider = repository.spec.provider ?? spec.provider;
		providers.set(JSON.stringify(provider ?? null), provider);
	}
	if (providers.size > 1) return false;
	const [given] = providers.values();
	const provider =
		typeof given === "string"
			? (scope.providerKeys.get(given)?.spec ?? given)
			: given;
	const name = isObject(provider) ? provider.use : provider;
	const entry: object | undefined = options.providers?.find(
		(known) => known.name === name,
	);
	return (
		(entry as { transactions?: unknown } | undefined)?.transactions !== false
	);
}

/**
 * The commands of an output that leaves `commands` out, which no valid spec
 * did before they were derived: without such an output, use cases in no
 * command stay so. Every own use case that no command holds goes to
 * `<Entity>Commands`, or `AppCommands` when it is about no one entity. One
 * that others call and that has no `route` is internal, and a contract runs
 * nothing: both are left out.
 */
function deriveCommands(
	draft: Draft,
	extended: Readonly<Record<string, ResolvedSpec>>,
	options: CodegenOptions,
): void {
	const before = draft.scope();
	const outputs = declsOf(before, "output").filter(isOwn);
	const open = outputs.filter(({ spec }) => spec.commands === undefined);
	const { commands } = draft.spec;
	if (open.length === 0 || (commands !== undefined && !isObject(commands))) {
		return;
	}

	const useCases = declsOf(before, "useCase");
	const held = new Set(
		declsOf(before, "command").flatMap(({ spec }) => namesIn(spec.useCases)),
	);
	const internal = new Set(useCases.flatMap(calledBy));
	const groups = new Map<string, string[]>();
	for (const useCase of useCases) {
		const { name, spec } = useCase;
		if (!isOwn(useCase) || isContractUseCase(useCase) || held.has(name)) {
			continue;
		}
		if (internal.has(name) && spec.route === undefined) continue;
		// No entity is named "App": the name is reserved.
		const group = entityOf(useCase, before) ?? "App";
		groups.set(group, [...(groups.get(group) ?? []), name]);
	}

	const taken = new Set(
		[
			...before.decls.keys(),
			...before.serviceNames.keys(),
			...catalog().reservedDeclarationNames,
		].map((name) => name.toLowerCase()),
	);
	const derived = new Map<string, readonly string[]>();
	for (const group of [...groups.keys()].sort(byName)) {
		let name = `${group}Commands`;
		for (let count = 2; taken.has(name.toLowerCase()); count++) {
			name = `${group}Commands${count}`;
		}
		taken.add(name.toLowerCase());
		const names = (groups.get(group) ?? []).sort(byName);
		derived.set(name, names);
		draft.set(
			["commands", name],
			{
				useCases: Object.fromEntries(
					names.map((useCase) => [operationOf(useCase), useCase]),
				),
			},
			names.map((useCase) => ["useCases", useCase]),
		);
	}

	const scope = draft.scope();
	const unsafe = new Map<string, Path[]>();
	for (const { path, code } of specWarnings(draft.spec, extended, options)) {
		if (code !== "read_then_write_without_transaction") continue;
		const [, command, , operation] = path as string[];
		const useCase = derived
			.get(command as string)
			?.find((name) => operationOf(name) === operation);
		if (useCase === undefined) continue;
		unsafe.set(command as string, [
			...(unsafe.get(command as string) ?? []),
			["useCases", useCase, "implementation", "steps"],
		]);
	}
	for (const [command, from] of unsafe) {
		if (mayTransact(derived.get(command) ?? [], scope, draft.spec, options)) {
			draft.set(["commands", command, "transaction"], true, from);
		}
	}

	// A command another output lists is served there, and only there.
	const listed = new Set(
		outputs.flatMap(({ spec }) => stringsOf(spec.commands)),
	);
	const served = declsOf(scope, "command")
		.filter((decl) => isOwn(decl) && !listed.has(decl.name))
		.map((decl) => decl.name)
		.sort(byName);
	if (served.length === 0) return;
	for (const { name } of open) {
		draft.set(
			["outputs", name, "commands"],
			served,
			served.map((command) => ["commands", command]),
		);
	}
}

// ------------------------------------------------------------------ statuses

/**
 * `statuses`, from the `status` of the declared exceptions, name by name. The
 * core exceptions need none: the runtime gives them theirs (`statusOf`), and
 * writing it would change nothing.
 */
function deriveStatuses(draft: Draft): void {
	const scope = draft.scope();
	const exceptions = declsOf(scope, "exception")
		.filter(({ spec: { status } }) => {
			return (
				Number.isInteger(status) &&
				Number(status) >= 400 &&
				Number(status) <= 599
			);
		})
		.sort((a, b) => byName(a.name, b.name));
	for (const output of declsOf(scope, "output").filter(isOwn)) {
		const { statuses = {} } = output.spec;
		if (!isObject(statuses)) continue;
		for (const exception of exceptions) {
			if (Object.hasOwn(statuses, exception.name)) continue;
			const path = pathOf(exception, draft.spec);
			draft.set(
				["outputs", output.name, "statuses", exception.name],
				exception.spec.status,
				[isOwn(exception) ? [...path, "status"] : path],
			);
		}
	}
}

/**
 * `spec` with what it leaves out and its declarations already say filled in,
 * and each value filled in with the paths it comes from:
 *
 * - the `relations` of a repository whose entity holds others, when each has
 *   one repository;
 * - its `actions`, from the standard use cases, the steps and the
 *   repositories related to it, unless code is given the repository;
 * - the `commands` of an output that names none, one `<Entity>Commands` per
 *   entity, with `transaction: true` where
 *   `read_then_write_without_transaction` would be a warning;
 * - the `statuses` of an output, from the `status` of the exceptions.
 *
 * What the spec gives always wins. It is pure, changes nothing of its input
 * and never throws: what it cannot read stays as it was, for `validateSpec`
 * to report. The specs of `extended` are read as they are given: derive each
 * of them first.
 */
export function deriveSpec(
	spec: Spec,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
	options: CodegenOptions = {},
): DerivedSpec {
	if (!isObject(spec)) return { spec, derived: [] };
	try {
		const draft = new Draft(spec as unknown as Json, extended);
		deriveRelations(draft);
		deriveActions(draft);
		deriveCommands(draft, extended, options);
		deriveStatuses(draft);
		return { spec: draft.spec as unknown as Spec, derived: draft.derived };
	} catch {
		// A spec it cannot read is the validator's to report.
		return { spec, derived: [] };
	}
}
