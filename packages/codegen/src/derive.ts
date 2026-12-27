/**
 * What a spec leaves out and its declarations already say: the actions and
 * relations of a repository, the commands of an output that names none, the
 * transaction they need and the statuses of its exceptions. A value the spec
 * gives is never changed, and a spec valid without derivation gets nothing.
 */

import { repositoriesOfAuth } from "./api-key";
import { genericUseCase, KEYLESS_REPOSITORY_ACTIONS } from "./catalog";
import { LINK_ACTIONS } from "./email-link";
import { keepFormulasOf } from "./formula-installed";
import { installFormulas } from "./formula-packages";
import { expandFormulas, isExpanded, keepExpansion } from "./formulas";
import { entitiesIn, fieldsOfDecl, parentRepositoriesOf } from "./graph";
import { includesOfStep } from "./include";
import { enqueuesJobs, useCasesOfJobs } from "./jobs";
import { MANY_KINDS } from "./many-kinds";
import { readsMessages } from "./messages";
import { everyStepOf, isStepOf } from "./nested-steps";
import { identityActionsOf } from "./oauth";
import { isProbeKind } from "./probes";
import { isImportObject } from "./provider";
import { lockOf } from "./read-lock";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope, scopeOf } from "./scope";
import { factorActionsOf } from "./second-factor";
import { serviceCallOf } from "./service-step";
import { sessionActionsOf } from "./sessions";
import { isObject } from "./spec/field";
import type {
	CodegenOptions,
	DeclKind,
	DerivedSpec,
	DerivedValue,
	ResolvedSpec,
	Spec,
	SpecIssue,
} from "./spec/types";
import { warningsOf } from "./spec-warnings";
import { runBySubscriptions } from "./subscriptions";
import { TEAM_ACTIONS } from "./team";
import { isContractUseCase, isGeneric } from "./use-case";
import { collectionOfDecl } from "./views";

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
	if (typeof key === "number") {
		const list = Array.isArray(target) ? [...target] : [];
		list[key] = withValue(list[key], rest, value);
		return list;
	}
	const base = isObject(target) ? target : {};
	const held = Object.hasOwn(base, key) ? base[key] : undefined;
	return { ...base, [key]: withValue(held, rest, value) };
}

/** The spec as it is filled in, what was filled in and what the author should know of it. */
class Draft {
	readonly derived: DerivedValue[] = [];
	readonly notes: SpecIssue[] = [];

	constructor(
		public spec: Json,
		private readonly extended: Readonly<Record<string, ResolvedSpec>>,
	) {}

	set(
		path: Path,
		value: unknown,
		from: readonly Path[],
		origin?: DerivedValue["origin"],
	): void {
		const before = this.spec;
		this.spec = withValue(before, path, value) as Json;
		keepExpansion(before, this.spec);
		this.derived.push({
			path,
			value,
			from: this.resources ? this.written(from) : from,
			...(origin === undefined ? {} : { origin }),
		});
	}

	/** Whether a resource made declarations, which others may be derived from. */
	resources = false;

	/** `from` with what a resource made in the place of its own declarations. */
	private written(from: readonly Path[]): readonly Path[] {
		const paths = from.flatMap((path) => {
			const made = this.derived.find(
				(value) =>
					value.path[0] === "useCases" &&
					value.path.length === 2 &&
					value.path[0] === path[0] &&
					value.path[1] === path[1],
			);
			return made === undefined ? [path] : made.from;
		});
		return [
			...new Map(paths.map((path) => [JSON.stringify(path), path])).values(),
		];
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
	return [collectionOfDecl(decl), decl.name];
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

/** The steps of a use case, nested ones too; none for one in code, a contract or a standard one. */
const stepsOf = (useCase: Decl): readonly Json[] =>
	everyStepOf(useCase.spec.implementation).map(({ step }) => step);

// ----------------------------------------------------------------- relations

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
			const entities = entitiesIn({ field }, scope);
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
	"patch",
	...MANY_KINDS,
	"forEachPage",
]);
const WRITE_STEPS = [
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	...MANY_KINDS,
] as const;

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
	/** The repositories given to code, whose calls the spec does not show, and the use case that is. */
	readonly hidden = new Map<string, string>();
	/** The `find` steps whose action is not one, by repository. */
	readonly unread = new Map<string, { useCase: string; find: string }>();

	add(repository: unknown, action: string, from: Path): void {
		if (typeof repository !== "string") return;
		const actions = this.actions.get(repository) ?? new Map<string, Path[]>();
		this.actions.set(repository, actions);
		actions.set(action, [...(actions.get(action) ?? []), from]);
	}

	hide(names: readonly string[], [, useCase]: Path): void {
		for (const name of names) this.hidden.set(name, String(useCase));
	}
}

/** The actions a standard use case calls: those its plugin requires, and those its options add. */
function usesOfGeneric(spec: Json, path: Path, uses: Uses, scope: Scope): void {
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
	} else if (
		info.name === "restore" &&
		typeof spec.repository === "string" &&
		scopeOfRepository(scope.decls.get(spec.repository)) !== undefined
	) {
		// The deleted entity is read in its tenant first.
		own("exists");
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
		for (const action of sessionActionsOf(info.name)) {
			uses.add(sessions, action, [...path, "options", "sessions"]);
		}
	}
	const linked = LINK_ACTIONS[info.name] ?? [];
	for (const action of linked) {
		uses.add(options.links, action, [...path, "options", "links"]);
	}
	for (const action of factorActionsOf(info.name)) {
		uses.add(options.factors, action, [...path, "options", "factors"]);
	}
	for (const action of identityActionsOf(info.name)) {
		uses.add(options.identities, action, [...path, "options", "identities"]);
	}
	if (
		(info.name === "emailLinkFinish" || info.name === "oauthCallback") &&
		options.create !== undefined &&
		options.create !== false
	) {
		own("create", [...path, "options", "create"]);
		// An account whose identity was not stored is taken back.
		if (info.name === "oauthCallback") {
			own("delete", [...path, "options", "create"]);
		}
	}
	if (
		info.name === "passwordResetFinish" ||
		info.name === "emailVerifyFinish"
	) {
		own("update");
	}
	// Its `show` reads the teams of the invitations.
	if (info.name === "teamInvitations" && stringsOf(options.show).length > 0) {
		own("findMany", [...path, "options", "show"]);
	}
	// `before` and `after` are code, called with the dependencies of the options.
	uses.hide(namesIn(options.dependencies), path);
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
		uses.hide(namesIn(dependencies), path);
		return;
	}
	const repositoryOf = (key: unknown): unknown =>
		typeof key === "string" &&
		isObject(dependencies) &&
		Object.hasOwn(dependencies, key)
			? dependencies[key]
			: undefined;
	for (const { step, path: at } of everyStepOf(implementation)) {
		const here = [...path, "implementation", ...at];
		if (typeof step.find === "string") {
			const [key, action, ...rest] = step.find.split(".");
			if (action !== undefined && rest.length === 0 && isFindAction(action)) {
				uses.add(repositoryOf(key), action, here);
			} else {
				const name = repositoryOf(key);
				if (typeof name === "string") {
					uses.unread.set(name, { useCase: useCase.name, find: step.find });
				}
			}
		}
		for (const { name, action } of includesOfStep(step)) {
			uses.add(repositoryOf(name), action, [...here, "include", name]);
		}
		for (const kind of WRITE_STEPS) {
			if (isStepOf(step, kind)) uses.add(repositoryOf(step[kind]), kind, here);
		}
	}
}

/** The service dependencies the steps name: `"search.index"` calls the service `search` unless the use case says what `search` is. */
function deriveServiceDependencies(draft: Draft): void {
	const scope = draft.scope();
	for (const { name, spec } of declsOf(scope, "useCase").filter(isOwn)) {
		const { dependencies = {} } = spec;
		if (!isObject(dependencies)) continue;
		const from = new Map<string, Path[]>();
		for (const { step, path } of everyStepOf(spec.implementation)) {
			const [key] = serviceCallOf(step.service) ?? [];
			if (
				key === undefined ||
				Object.hasOwn(dependencies, key) ||
				!scope.serviceNames.has(key)
			) {
				continue;
			}
			const at = ["useCases", name, "implementation", ...path];
			from.set(key, [...(from.get(key) ?? []), at]);
		}
		for (const [key, paths] of from) {
			draft.set(["useCases", name, "dependencies", key], key, paths);
		}
	}
}

/** What the own declarations of `scope` use of each repository. */
function usesIn(scope: Scope): Uses {
	const uses = new Uses();
	for (const useCase of declsOf(scope, "useCase").filter(isOwn)) {
		const path = ["useCases", useCase.name];
		if (isGeneric(useCase.spec)) usesOfGeneric(useCase.spec, path, uses, scope);
		else usesOfUseCase(useCase, path, uses);
	}
	// What holds an entity, or the id of a parent, reads it by id.
	for (const repository of declsOf(scope, "repository").filter(isOwn)) {
		const path = ["repositories", repository.name];
		const { relations, parents } = repository.spec;
		for (const name of stringsOf(relations)) {
			uses.add(name, "findById", [...path, "relations"]);
		}
		for (const name of parentRepositoriesOf(parents)) {
			uses.add(name, "findById", [...path, "parents"]);
		}
	}
	// What the use cases of a team call, as `teamOf` asks of each repository.
	for (const { name, spec, via } of scope.teams.values()) {
		if (via !== undefined || !isObject(spec)) continue;
		for (const [key, actions] of Object.entries(TEAM_ACTIONS)) {
			for (const action of actions) {
				if (spec[key] === undefined) continue;
				uses.add(spec[key], action, ["teams", name, key]);
			}
		}
	}
	// `teamInvitations` gives them in pages.
	for (const { name, spec } of declsOf(scope, "useCase").filter(isOwn)) {
		if (spec.generic !== "teamInvitations" || !isObject(spec.options)) continue;
		const team = scope.teams.get(String(spec.options.team))?.spec;
		if (!isObject(team) || team.invitations === undefined) continue;
		uses.add(team.invitations, "findCursor", ["useCases", name]);
	}
	// `auth.check` of a sink reads the entity of each token, `auth.apiKey` each
	// key, `auth.team` each member and `auth.verified` the account.
	for (const output of declsOf(scope, "output").filter(isOwn)) {
		for (const { auth, path } of authsOf(output)) {
			for (const { option, repository, action } of repositoriesOfAuth(auth)) {
				uses.add(repository, action, [...path, option]);
			}
		}
	}
	return uses;
}

/** The `options.auth` of the stages of an output, and where each is. */
const authsOf = ({ name, spec }: Decl): { auth: unknown; path: Path }[] =>
	(Array.isArray(spec.pipe) ? spec.pipe : []).flatMap((stage, index) =>
		isObject(stage) && isObject(stage.options) && stage.options.auth != null
			? [
					{
						auth: stage.options.auth,
						path: ["outputs", name, "pipe", index, "options", "auth"],
					},
				]
			: [],
	);

/** Why the repository `name` has no `actions`, and what to do, for the one who left them out. */
export function whyNoActions(name: string, scope: Scope): string {
	const { hidden, unread } = usesIn(scope);
	const code = hidden.get(name);
	if (code !== undefined) {
		return `"${code}" is code that is given "${name}", and code does not show the methods it calls, so "actions" cannot be derived. List in "actions" every method "${name}" gets.`;
	}
	const call = unread.get(name);
	if (call !== undefined) {
		return `"${call.useCase}" calls "${call.find}", which is not a read action, so the "actions" of "${name}" cannot be derived. Fix that step, or list in "actions" the methods "${name}" gets.`;
	}
	return `Nothing in this spec uses "${name}", so no action can be derived for it. List in "actions" the methods it gets.`;
}

/**
 * `actions`: what the standard use cases, the steps, the repositories that
 * relate to it and the `auth` of a sink use. A repository code is
 * given, or nothing uses, is left for the author: `whyNoActions` says why.
 */
function deriveActions(draft: Draft): void {
	const scope = draft.scope();
	const uses = usesIn(scope);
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
 * The entity a use case names itself: of the repository of a standard one; of
 * the first write of its steps (an `increment`, which counts beside it, only
 * when there is no other), else of the first `find`; else the only one
 * among the repositories it declares. `decided` is false when it names none
 * and the use cases it calls may tell.
 */
function ownEntityOf(
	useCase: Decl,
	scope: Scope,
): { readonly decided: boolean; readonly entity?: string } {
	const { spec } = useCase;
	const stored = (name: unknown): string | undefined => {
		const entity = declOf(scope, name, "repository")?.spec.entity;
		return declOf(scope, entity, "entity")?.name;
	};
	if (isGeneric(spec)) {
		return { decided: true, entity: stored(spec.repository) };
	}
	const dependencies = isObject(spec.dependencies) ? spec.dependencies : {};
	const steps = stepsOf(useCase);
	const at = (key: unknown): string | undefined =>
		typeof key === "string" && Object.hasOwn(dependencies, key)
			? stored(dependencies[key])
			: undefined;
	const writes = steps.flatMap((step) => {
		const kind = WRITE_STEPS.find((name) => isStepOf(step, name));
		const entity = kind && at(step[kind]);
		return entity === undefined ? [] : [{ kind, entity }];
	});
	const written = writes.find(({ kind }) => kind !== "increment") ?? writes[0];
	if (written !== undefined) return { decided: true, entity: written.entity };
	for (const step of steps) {
		if (typeof step.find !== "string") continue;
		const entity = at(step.find.split(".")[0]);
		if (entity !== undefined) return { decided: true, entity };
	}
	const direct = new Set(
		namesIn(dependencies)
			.map(stored)
			.filter((name) => name !== undefined),
	);
	return { decided: direct.size > 0, entity: onlyOf(direct) };
}

const onlyOf = (names: ReadonlySet<string>): string | undefined =>
	names.size === 1 ? [...names][0] : undefined;

/**
 * The entity each use case is about: the one it names itself, else the only
 * one among the use cases it calls; `undefined` when that gives none, or
 * several. Each use case is read once, however many call it. Those that call
 * each other in a loop have one answer, from what they call outside it
 * (Tarjan's strongly connected components).
 */
function entityFinder(scope: Scope): (useCase: Decl) => string | undefined {
	const found = new Map<Decl, string | undefined>();
	const order = new Map<Decl, number>();
	const open: { decl: Decl; entities: Set<string> }[] = [];
	/** The order of the first use case of the loop `useCase` is in. */
	const visit = (useCase: Decl): number => {
		const at = order.size;
		order.set(useCase, at);
		const own = ownEntityOf(useCase, scope);
		if (own.decided) {
			found.set(useCase, own.entity);
			return at;
		}
		let first = at;
		const entities = new Set<string>();
		const start = open.push({ decl: useCase, entities }) - 1;
		for (const name of namesIn(useCase.spec.dependencies)) {
			const called = declOf(scope, name, "useCase");
			if (called === undefined) continue;
			const reached = order.get(called) ?? visit(called);
			if (found.has(called)) {
				const entity = found.get(called);
				if (entity !== undefined) entities.add(entity);
			} else first = Math.min(first, reached);
		}
		if (first === at) {
			const loop = open.splice(start);
			const entity = onlyOf(new Set(loop.flatMap((one) => [...one.entities])));
			for (const { decl } of loop) found.set(decl, entity);
		}
		return first;
	};
	return (useCase) => {
		if (!found.has(useCase)) visit(useCase);
		return found.get(useCase);
	};
}

/** `"CreatePost"` is the operation `createPost`: one per use case, so two never collide. */
const operationOf = (useCase: string): string =>
	useCase.charAt(0).toLowerCase() + useCase.slice(1);

/** The use cases a use case is given (`dependencies`, and those of its options). */
const calledBy = ({ spec }: Decl): string[] => [
	...namesIn(spec.dependencies),
	...(isObject(spec.options) ? namesIn(spec.options.dependencies) : []),
];

/** Whether a call of `useCases` reaches the repository `delivery` generates, which no declaration holds. */
function reachesDeliveries(
	useCases: readonly string[],
	scope: Scope,
	seen = new Set<string>(),
): boolean {
	return useCases.some((name) => {
		const decl = declOf(scope, name, "useCase");
		if (decl === undefined || seen.has(name)) return false;
		seen.add(name);
		const called = calledBy(decl);
		return (
			(scope.delivery && called.includes("Deliveries")) ||
			reachesDeliveries(called, scope, seen)
		);
	});
}

/** Every repository a call of `useCases` reaches: through the use cases they call, relations and parents. */
export function repositoriesReached(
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
			if (isObject(options)) {
				pending.push(
					...stringsOf([
						options.sessions,
						options.links,
						options.factors,
						options.identities,
					]),
				);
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
 * Whether `transaction: true` on a command over `useCases` holds what a use
 * case read until it writes: their repositories must share one instance of a
 * provider known to isolate its transactions (`inMemory`, or one whose
 * catalog entry says `isolatesTransactions`). The generated code makes an
 * instance per provider written in place, so only the default of the
 * application and a key of `providers` are shared. Of any other provider (an
 * import, an inherited repository) nothing is known, and the warning stays.
 */
function isolates(
	useCases: readonly string[],
	scope: Scope,
	spec: Json,
	options: CodegenOptions,
): boolean {
	// Its provider is the one of `delivery`, which may be another.
	if (reachesDeliveries(useCases, scope) || enqueuesJobs(useCases, scope)) {
		return false;
	}
	const instances = new Map<string, unknown>();
	for (const repository of repositoriesReached(useCases, scope)) {
		if (!isOwn(repository)) return false;
		const own = repository.spec.provider;
		const given = own ?? spec.provider;
		const named =
			typeof given === "string" ? scope.providerKeys.get(given) : undefined;
		const instance =
			named !== undefined
				? `providers.${named.key}`
				: own === undefined
					? "provider"
					: `repositories.${repository.name}`;
		instances.set(instance, named === undefined ? given : named.spec);
	}
	if (instances.size !== 1) return false;
	const [provider] = instances.values();
	const name = isObject(provider) ? provider.use : provider;
	return (
		name === "inMemory" ||
		options.providers?.find((entry) => entry.name === name)
			?.isolatesTransactions === true
	);
}

/**
 * The own use cases in no command, a contract aside: those an output with no
 * `commands` serves, and the `internal` ones, which others call,
 * and whose `route` does not say that they are served too.
 */
function useCasesToServe(scope: Scope): {
	served: Decl[];
	internal: string[];
} {
	const useCases = declsOf(scope, "useCase");
	const held = new Set(
		declsOf(scope, "command").flatMap(({ spec }) => namesIn(spec.useCases)),
	);
	const called = new Set(useCases.flatMap(calledBy));
	const served: Decl[] = [];
	const ofJobs = useCasesOfJobs(scope);
	const internal: string[] = [];
	for (const useCase of useCases) {
		const { name, spec } = useCase;
		if (!isOwn(useCase) || isContractUseCase(useCase) || held.has(name)) {
			continue;
		}
		if (spec.route !== undefined) served.push(useCase);
		// A job is how it runs, as the docs declare it: nothing to tell.
		else if (ofJobs.has(name)) continue;
		else if (called.has(name)) internal.push(name);
		else served.push(useCase);
	}
	return { served, internal };
}

/**
 * The commands of an output that leaves `commands` out, which no valid spec
 * did before they were derived: without such an output, use cases in no
 * command stay so. Every own use case that no command holds goes to
 * `<Entity>Commands`, or `AppCommands` when it is about no one entity, and
 * the output serves those commands only: nothing the author declared and did
 * not list. What is left out is in the notes. When every output lists its
 * commands none is derived, and the notes say what would have been served.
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
	if (commands !== undefined && !isObject(commands)) return;
	const note = (path: Path, code: string, message: string): void => {
		draft.notes.push(issue(path, code, message));
	};
	const { served, internal } = useCasesToServe(before);
	if (open.length === 0) {
		for (const { name } of outputs.length === 0 ? [] : served) {
			note(
				["useCases", name],
				"use_case_not_served",
				`"${name}" is in no command, so nothing serves it: an output that lists commands serves only those, and none is derived for it. Put "${name}" in a command that an output lists.`,
			);
		}
		return;
	}

	const listed = new Set(
		outputs.flatMap(({ spec }) => stringsOf(spec.commands)),
	);
	const subscribed = runBySubscriptions(before, draft.spec);
	for (const { name, spec } of declsOf(before, "command").filter(isOwn)) {
		if (listed.has(name)) continue;
		const operations = Object.entries(
			isObject(spec.useCases) ? spec.useCases : {},
		);
		if (
			operations.length > 0 &&
			operations.every(([operation]) => subscribed.has(`${name}.${operation}`))
		) {
			for (const useCase of new Set(operations.map(([, held]) => held))) {
				note(
					["useCases", String(useCase)],
					"internal_use_case",
					`"${useCase}" is run by a subscription, and no output lists its command "${name}", so it is not served. List "${name}" in the "commands" of an output to serve it.`,
				);
			}
			continue;
		}
		note(
			["commands", name],
			"command_not_served",
			`No output lists the command "${name}", and an output without "commands" serves only derived ones. To serve it, list it in the "commands" of an output. An output that lists commands serves only those, so put every other use case it serves in a command it lists too.`,
		);
	}

	for (const name of internal) {
		note(
			["useCases", name],
			"internal_use_case",
			`"${name}" is called by another use case and has no "route", so it is not served. Give it a "route", or put it in a command, to serve it.`,
		);
	}
	const entityOf = entityFinder(before);
	const groups = new Map<string, string[]>();
	for (const useCase of served) {
		const { name } = useCase;
		// No entity is named "App": the name is reserved.
		const command = `${entityOf(useCase) ?? "App"}Commands`;
		// Another name would move the path of its operations, so none is made up.
		if (before.decls.has(command) || before.serviceNames.has(command)) {
			note(
				["useCases", name],
				"derived_name_taken",
				before.decls.get(command)?.via === undefined
					? `"${name}" would be served by "${command}", a name the spec already uses, so it is not served. Put it in a command, or rename "${command}".`
					: `"${name}" would be served by "${command}", a name a spec it extends already uses, so it is not served. Put it in a command of another name, and list that one in the "commands" of an output.`,
			);
			continue;
		}
		groups.set(command, [...(groups.get(command) ?? []), name]);
	}
	if (groups.size === 0) return;

	const derived = [...groups.keys()].sort(byName);
	for (const command of derived) {
		const names = (groups.get(command) ?? []).sort(byName);
		draft.set(
			["commands", command],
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
	for (const { path, code } of warningsOf(draft.spec, extended)) {
		if (code !== "read_then_write_without_transaction") continue;
		const [, command, , operation] = path as string[];
		const useCase = groups
			.get(command as string)
			?.find((name) => operationOf(name) === operation);
		if (useCase === undefined) continue;
		unsafe.set(command as string, [
			...(unsafe.get(command as string) ?? []),
			["useCases", useCase, "implementation", "steps"],
		]);
	}
	for (const command of derived) {
		const names = groups.get(command) ?? [];
		const checked = unsafe.get(command);
		const from =
			checked !== undefined && isolates(names, scope, draft.spec, options)
				? checked
				: // A row is held until a transaction ends, whatever the provider.
					names
						.filter((name) => lockOf(name, scope) !== undefined)
						.map((name) => ["useCases", name, "implementation", "steps"]);
		if (from.length > 0) {
			draft.set(["commands", command, "transaction"], true, from);
		}
	}

	for (const command of derived) {
		const made = isObject(draft.spec.commands)
			? draft.spec.commands[command]
			: undefined;
		if (isObject(made)) derivedCommands.add(made);
	}

	for (const { name } of open) {
		draft.set(
			["outputs", name, "commands"],
			derived,
			derived.map((command) => ["commands", command]),
		);
		if (open.length > 1) {
			note(
				["outputs", name],
				"derived_commands_shared",
				`"${name}" and ${open.length - 1} more output(s) leave "commands" out, so each serves every derived command. List the "commands" of each to tell them apart.`,
			);
		}
	}
}

/** Whether the pipe has a stage the spec cannot read: a transform other than `select`, or an import. */
export function pipeIsCode(pipe: unknown): boolean {
	return (
		Array.isArray(pipe) &&
		pipe.some(
			(entry) =>
				!isObject(entry) ||
				"import" in entry ||
				("transform" in entry && entry.transform !== "select"),
		)
	);
}

/** The operations a pipe of `select` stages keeps, or undefined when a stage is code. */
export function selectedBy(
	pipe: unknown,
	operations: readonly { id: string; tags: readonly string[] }[],
	/** Stop at the first stage that is code, keeping what the selects before it kept. */
	untilCode = false,
): readonly { id: string }[] | undefined {
	let kept = operations;
	if (!Array.isArray(pipe)) return kept;
	for (const entry of pipe) {
		if (isObject(entry) && "sink" in entry) continue;
		if (!isObject(entry) || entry.transform !== "select") {
			if (untilCode) return kept;
			return undefined;
		}
		const { options } = entry;
		const list = (key: string): readonly string[] | undefined | null => {
			const value = isObject(options) ? options[key] : undefined;
			if (value === undefined) return undefined;
			return Array.isArray(value) && value.every((v) => typeof v === "string")
				? (value as string[])
				: null;
		};
		const [tags, ids, exclude] = [
			list("tags"),
			list("operations"),
			list("exclude"),
		];
		if (tags === null || ids === null || exclude === null) return undefined;
		kept = kept.filter(
			(operation) =>
				(tags === undefined ||
					tags.some((tag) => operation.tags.includes(tag))) &&
				(ids === undefined || ids.includes(operation.id)) &&
				!exclude?.includes(operation.id),
		);
	}
	return kept;
}

/**
 * The commands `deriveSpec` made, by identity: a spec that extends theirs gets
 * it complete, where nothing else tells them from those an author declared.
 */
const derivedCommands = new WeakSet<object>();

/** Whether `spec` is a command `deriveSpec` made. */
export const isDerivedCommand = (spec: object): boolean =>
	derivedCommands.has(spec);

/**
 * `served_without_access`, for every operation a derived command serves with
 * no `access`, which nothing checks. `"access": { "public": true }` says it is
 * meant. When some use case in scope declares an `access`, or a sink has
 * `auth`, the author decides who calls what: each is told, at its use case,
 * or where the output lists the command when a spec it extends has it. When
 * nothing speaks of either, it is told once for each output, at the output.
 */
function noteServedWithoutAccess(draft: Draft): void {
	const scope = draft.scope();
	const speaks =
		declsOf(scope, "useCase").some(({ spec }) => spec.access !== undefined) ||
		declsOf(scope, "output").some((output) => authsOf(output).length > 0);
	const told = new Set<string>();
	for (const output of declsOf(scope, "output").filter(isOwn)) {
		// Nobody calls the operation of a queue: whoever writes to it runs it.
		if (readsMessages(output.spec.pipe)) continue;
		// An output that requires an access refuses them (`access_required`),
		// unless its pipe is code, which only the generated `outputOf` reads.
		if (isObject(output.spec.access) && output.spec.access.required === true) {
			if (pipeIsCode(output.spec.pipe))
				noteAccessDecidedInCode(draft, scope, output);
			continue;
		}
		const open: string[] = [];
		for (const [index, name] of stringsOf(output.spec.commands).entries()) {
			const command = declOf(scope, name, "command");
			if (command === undefined || !derivedCommands.has(command.spec)) continue;
			const { useCases } = command.spec;
			for (const [operation, held] of Object.entries(
				isObject(useCases) ? useCases : {},
			)) {
				const useCase = declOf(scope, held, "useCase");
				if (useCase === undefined || useCase.spec.access !== undefined)
					continue;
				const id = `${name}.${operation}`;
				open.push(id);
				const path = isOwn(command)
					? ["useCases", useCase.name]
					: ["outputs", output.name, "commands", index];
				const key = JSON.stringify([path, id]);
				if (!speaks || told.has(key)) continue;
				told.add(key);
				draft.notes.push(
					issue(
						path,
						"served_without_access",
						`"${useCase.name}" is served as "${id}" and has no "access", so nothing checks who calls it. Say who may call it in its "access", { "public": true } for anyone.`,
					),
				);
			}
		}
		if (speaks || open.length === 0) continue;
		draft.notes.push(
			issue(
				["outputs", output.name],
				"served_without_access",
				`Nothing checks who calls ${open.map((id) => `"${id}"`).join(", ")}: no use case has an "access". Say it in each, { "public": true } for anyone.`,
			),
		);
	}
}

/**
 * `access_decided_in_code`: an output with `access: { "required": true }`
 * whose pipe has a stage the spec cannot read serves a use case with no
 * `access`; the generated `outputOf` decides when the application loads.
 */
function noteAccessDecidedInCode(
	draft: Draft,
	scope: Scope,
	output: Decl,
): void {
	const served: { id: string; tags: string[]; open: boolean }[] = [];
	for (const name of stringsOf(output.spec.commands)) {
		const command = declOf(scope, name, "command");
		if (command === undefined || !isObject(command.spec.useCases)) continue;
		for (const [operation, held] of Object.entries(command.spec.useCases)) {
			const useCase = declOf(scope, held, "useCase");
			if (useCase === undefined) continue;
			const tagsOf = (spec: Json) =>
				Array.isArray(spec.tags) ? (spec.tags as string[]) : [];
			served.push({
				id: `${name}.${operation}`,
				tags: [...tagsOf(command.spec), ...tagsOf(useCase.spec)],
				open:
					useCase.spec.access === undefined &&
					!isProbeKind(useCase.spec.generic),
			});
		}
	}
	// What a `select` before the first stage that is code removes is not served.
	const kept = new Set(
		(selectedBy(output.spec.pipe, served, true) ?? served).map(({ id }) => id),
	);
	const open = served
		.filter(({ id, open }) => open && kept.has(id))
		.map(({ id }) => `"${id}"`);
	if (open.length === 0) return;
	draft.notes.push(
		issue(
			["outputs", output.name],
			"access_decided_in_code",
			`The output requires an access and its pipe has a stage the spec cannot read, so ${open.join(", ")} (no "access") are checked when the application loads, which throws if the stage keeps them. Say their "access" to be sure.`,
		),
	);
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
 * - what the `formulas` of the entities and the `resources` of the commands
 *   give, as the plugins, indexes, use cases and operations they stand for;
 * - the `relations` of a repository whose entity holds others, when each has
 *   one repository;
 * - its `actions`, from the standard use cases, the steps and the
 *   repositories related to it, unless code is given the repository;
 * - the `commands` of an output that names none, one `<Entity>Commands` per
 *   entity, with `transaction: true` where
 *   `read_then_write_without_transaction` would be a warning and the provider
 *   is known to isolate;
 * - the `statuses` of an output, from the `status` of the exceptions.
 *
 * `notes` says what the author should know of what is served: what the derived
 * commands leave out or serve with no `access`, and, when every output
 * lists its commands, a use case that no command holds.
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
	if (!isObject(spec)) return { spec, derived: [], notes: [] };
	try {
		// One that is complete is read again with the formulas it was completed with.
		installFormulas(spec, isExpanded(spec) ? undefined : options.formulas);
		const draft = new Draft(spec as unknown as Json, extended);
		if (!isExpanded(spec)) expandFormulas(draft, extended);
		keepFormulasOf(draft.spec);
		draft.resources = isExpanded(draft.spec);
		deriveServiceDependencies(draft);
		deriveRelations(draft);
		deriveActions(draft);
		deriveCommands(draft, extended, options);
		noteServedWithoutAccess(draft);
		deriveStatuses(draft);
		const { derived, notes } = draft;
		keepFormulasOf(draft.spec);
		return { spec: draft.spec as unknown as Spec, derived, notes };
	} catch {
		// A spec it cannot read is the validator's to report.
		return { spec, derived: [], notes: [] };
	}
}
