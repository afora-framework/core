import { isObject, objects } from "./receipt";

type Json = Record<string, unknown>;

/** What a use case, or a team, reaches the rows of entities by. */
export interface Reach {
	/** The repositories, use cases and teams it names itself. */
	readonly named: ReadonlySet<string>;
	/** By entity, the scope of each repository of it; `""` for one with none. */
	readonly scopes: ReadonlyMap<string, ReadonlySet<string>>;
}

const own = (holder: unknown, name: string): Json | undefined =>
	isObject(holder) && Object.hasOwn(holder, name) && isObject(holder[name])
		? holder[name]
		: undefined;

/** The texts among the values of `holder`: those a declaration names others with. */
const textsIn = (holder: unknown): string[] =>
	Object.values(isObject(holder) ? holder : {}).filter(
		(value) => typeof value === "string",
	);

/**
 * What each use case and each team of `spec` reaches, by its name: by its
 * repository, its dependencies, what its options name, and the use cases it
 * calls.
 */
export function reachesOf(
	spec: Json,
	useCases: readonly (readonly [string, Json])[],
): ReadonlyMap<string, Reach> {
	const declared = new Map(useCases);
	const reaches = new Map<string, Reach>();
	const reachOf = (id: string, names: readonly string[]): Reach => {
		const known = reaches.get(id);
		if (known !== undefined) return known;
		const scopes = new Map<string, Set<string>>();
		const reach: Reach = { named: new Set(names), scopes };
		// Before what it names is read: one that names itself adds nothing.
		reaches.set(id, reach);
		const add = (entity: string, held: Iterable<string>) =>
			scopes.set(entity, new Set([...(scopes.get(entity) ?? []), ...held]));
		for (const name of reach.named) {
			const repository = own(spec.repositories, name);
			if (repository !== undefined) {
				const { entity, scope } = repository;
				add(String(entity), [
					isObject(scope) ? `${scope.key} = ${scope.context}` : "",
				]);
				continue;
			}
			const useCase = declared.get(name);
			const team = own(spec.teams, name);
			const other =
				useCase !== undefined
					? reachOf(name, namesOf(useCase))
					: team !== undefined
						? reachOf(name, textsIn(team))
						: undefined;
			for (const [entity, held] of other?.scopes ?? []) add(entity, held);
		}
		return reach;
	};
	const namesOf = ({ repository, dependencies, options }: Json): string[] => [
		...(typeof repository === "string" ? [repository] : []),
		...textsIn(dependencies),
		...textsIn(options),
	];
	for (const [name, useCase] of useCases) reachOf(name, namesOf(useCase));
	for (const [name, team] of objects(spec.teams)) reachOf(name, textsIn(team));
	return reaches;
}

/** The scopes an entity is reached by, when every repository of it has one. */
const scopedBy = (scopes: ReadonlySet<string>): string | undefined =>
	scopes.has("") ? undefined : [...scopes].sort().join(" or ");

/** What `reach` is held to, one line per entity it reaches by a scope only. */
export const scopeLines = (reach: Reach | undefined): string[] =>
	[...(reach?.scopes ?? [])].flatMap(([entity, scopes]) => {
		const by = scopedBy(scopes);
		return by === undefined ? [] : [`tenant: ${entity} by ${by}`];
	});

/**
 * The entities a use case reaches by a scope only, and by another or by none
 * in `other`. One it no longer reaches is no loss. A repository that changes
 * its own scope, and a use case called that names another, have a line of
 * their own, so what only names them has none.
 */
export const reachBeyond = (
	held: ReadonlyMap<string, Reach>,
	other: ReadonlyMap<string, Reach>,
): string[] =>
	[...held].flatMap(([name, { named, scopes }]) => {
		const theirs = other.get(name);
		if (theirs === undefined || [...theirs.named].every((to) => named.has(to)))
			return [];
		return [...scopes].flatMap(([entity, held]) => {
			const by = scopedBy(held);
			const now = theirs.scopes.get(entity);
			return by === undefined ||
				now === undefined ||
				[...now].every((scope) => held.has(scope))
				? []
				: [`tenant: ${name} reaches ${entity} only by ${by}`];
		});
	});
