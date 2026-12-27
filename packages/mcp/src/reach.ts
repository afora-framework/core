import { everyStepOf } from "@afora/codegen";
import { isObject, objects, strings } from "./receipt";

type Json = Record<string, unknown>;

/** What a use case, an operation, a repository, a team, a job or a subscription reaches the rows of entities by. */
export interface Reach {
	/** How it is told. */
	readonly told: string;
	/** What it names itself. */
	readonly named: ReadonlySet<string>;
	/** By entity, the scope of each repository of it; `""` for one with none. */
	readonly scopes: () => ReadonlyMap<string, ReadonlySet<string>>;
}

/** What goes before the name of a declaration whose name another kind may have too. */
const TEAM = "team ";
const JOB = "job ";
const SUBSCRIPTION = "subscription ";

/** The options of a standard use case that name a repository. */
const REPOSITORY_OPTIONS = [
	"sessions",
	"links",
	"factors",
	"identities",
] as const;
/** The keys of a team that name a repository. */
const TEAM_REPOSITORIES = [
	"teams",
	"members",
	"accounts",
	"invitations",
	"keys",
] as const;

const textsOf = (values: readonly unknown[]): string[] =>
	values.filter((value) => typeof value === "string");

/** A name or a key as a line shows it, whatever a spec that is not valid has there. */
export const shown = (value: unknown): string =>
	typeof value === "string" ? value : (JSON.stringify(value) ?? "nothing");

/** What dependencies name: a job by `jobs.<name>`, the rest as it is. */
const dependenciesOf = (dependencies: unknown): string[] =>
	textsOf(isObject(dependencies) ? Object.values(dependencies) : []).map(
		(name) =>
			name.startsWith("jobs.") ? `${JOB}${name.slice("jobs.".length)}` : name,
	);

/** What a use case names: its repository, dependencies, the jobs it enqueues, and what its options name. */
function namesOf(useCase: Json): string[] {
	const options = isObject(useCase.options) ? useCase.options : {};
	return [
		...textsOf([useCase.repository]),
		...dependenciesOf(useCase.dependencies),
		...dependenciesOf(options.dependencies),
		...textsOf(REPOSITORY_OPTIONS.map((key) => options[key])),
		...textsOf([options.team]).map((name) => TEAM + name),
		...textsOf([
			options.job,
			...everyStepOf(useCase.implementation).map(({ step }) => step.enqueue),
		]).map((name) => JOB + name),
	];
}

/**
 * What each declaration of `spec` that names repositories reaches: a use case
 * by its repository, its dependencies, its options, the jobs it enqueues and
 * the use cases it calls; a repository by its `relations` too; one of
 * `operations`, and so a job or a subscription that runs it, by its use case.
 */
export function reachesOf(
	spec: Json,
	useCases: readonly (readonly [string, Json])[],
	operations: ReadonlyMap<string, string>,
): ReadonlyMap<string, Reach> {
	const repositories = new Map(objects(spec.repositories));
	const reaches = new Map<string, Reach>();
	const declare = (id: string, told: string, names: readonly string[]) => {
		let scopes: ReadonlyMap<string, ReadonlySet<string>> | undefined;
		reaches.set(id, {
			told,
			named: new Set(names),
			scopes: () => {
				scopes ??= scopesFrom(id);
				return scopes;
			},
		});
	};
	/** The scopes of every repository found from `id`, however it is named: repositories may name each other. */
	const scopesFrom = (id: string) => {
		const scopes = new Map<string, Set<string>>();
		const found = new Set([id]);
		// A set gives what is added to it while it is read.
		for (const name of found) {
			for (const next of reaches.get(name)?.named ?? []) found.add(next);
			const repository = repositories.get(name);
			if (repository === undefined) continue;
			const { entity, scope } = repository;
			const held = scopes.get(shown(entity)) ?? new Set();
			scopes.set(shown(entity), held);
			held.add(
				isObject(scope) ? `${shown(scope.key)} = ${shown(scope.context)}` : "",
			);
		}
		return scopes;
	};
	for (const [name, useCase] of useCases) declare(name, name, namesOf(useCase));
	for (const [name, useCase] of operations) declare(name, name, [useCase]);
	for (const [name, { relations }] of repositories) {
		declare(name, name, strings(relations));
	}
	for (const [name, team] of objects(spec.teams)) {
		const names = TEAM_REPOSITORIES.map((key) => team[key]);
		declare(TEAM + name, name, textsOf(names));
	}
	for (const [name, { run }] of objects(spec.jobs)) {
		declare(JOB + name, `jobs.${name}`, textsOf([run]));
	}
	for (const [name, { run }] of objects(spec.subscriptions)) {
		declare(SUBSCRIPTION + name, `subscriptions.${name}`, textsOf([run]));
	}
	return reaches;
}

/**
 * The entities `held` reaches by a scope only, and `theirs` by another or by
 * none, told of `who`. One it no longer reaches is no loss.
 */
const scopesBeyond = (
	who: string,
	held: Reach | undefined,
	theirs: Reach | undefined,
): string[] =>
	[...(held?.scopes() ?? [])].flatMap(([entity, scopes]) =>
		scopes.has("") ||
		[...(theirs?.scopes().get(entity) ?? [])].every((scope) =>
			scopes.has(scope),
		)
			? []
			: [
					`tenant: ${who} reaches ${entity} only by ${[...scopes].sort().join(" or ")}`,
				],
	);

/**
 * The same for each declaration of both. A repository that changes its own
 * scope, and a use case called that names another, have a line of their own,
 * so what only names them has none.
 */
export const reachBeyond = (
	held: ReadonlyMap<string, Reach>,
	other: ReadonlyMap<string, Reach>,
): string[] =>
	[...held].flatMap(([id, reach]) => {
		const theirs = other.get(id);
		return theirs === undefined ||
			[...theirs.named].every((name) => reach.named.has(name))
			? []
			: scopesBeyond(reach.told, reach, theirs);
	});
