import { currentTime } from "../clock";
import { EntitySettings, EntityUniqueKeys } from "../entity/abstract-entity";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import { recordNameOf } from "../record/name";
import { grantsLeftUnder, migrateRepository } from "../repository/migrate";
import {
	contextOf,
	findState,
	type RepositoryState,
} from "../repository/state";
import type { RelatedRepository } from "../repository/types/repository.interface";
import type {
	EntityMigrationReport,
	MigrationJournal,
	SchemaLock,
	SchemaLockEntity,
	SchemaMigrationOptions,
	SchemaMigrationReport,
	SchemaPlan,
} from "../repository/types/schema.interface";
import { InvalidSchemaMigration } from "./exceptions";
import { diffSchemas, schemaLockOf } from "./schema";
import type { ApplicationDescription } from "./types/application.interface";

/** What `app.migrate` reads from its application. */
export interface MigrationSource {
	readonly name: string;
	/** Its entities, by name. */
	readonly entities: ReadonlyMap<string, object>;
	/** Its bound repositories. */
	readonly repositories: readonly object[];
	describe(): ApplicationDescription;
}

/**
 * `app.migrate(options)`: for each entity with a repository (or those of
 * `options.entities`), the backfill of `migrateRepository` through the
 * provider of its first repository (the first with a `scope`, if any has one;
 * scopes with different keys throw), one entity after the other. In `apply`,
 * a provider with a `journal` is asked whether a plan with changes was
 * applied (by its checksum), and records it once applied and not deferred.
 */
export async function migrateApplication(
	source: MigrationSource,
	options: SchemaMigrationOptions,
): Promise<SchemaMigrationReport> {
	const fail = (reason: string): never => {
		throw new InvalidSchemaMigration({
			source: source.name,
			details: { reason },
		});
	};
	if (typeof options !== "object" || options === null) {
		fail('Expected the options of migrate, e.g. { mode: "check" }.');
	}
	const { mode, destructive = false, pageSize = 100, lock } = options;
	if (mode !== "check" && mode !== "apply") {
		fail('Expected mode to be "check" or "apply".');
	}
	if (typeof destructive !== "boolean") {
		fail("Expected destructive to be a boolean.");
	}
	if (!Number.isSafeInteger(pageSize) || pageSize < 1) {
		fail("Expected pageSize to be a positive integer.");
	}
	if (lock !== undefined && !isLock(lock)) {
		fail("Expected lock to be a schema lock ({ lockVersion: 1, entities }).");
	}

	const byEntity = new Map<object, RepositoryState>();
	const disagreeing = new Map<object, readonly [string, string]>();
	for (const repository of source.repositories) {
		const state = findState(repository);
		if (state === undefined) continue;
		const known = byEntity.get(state.entity);
		// The scoped one, when there is one: its unique keys are those of a
		// tenant, which an unscoped one would make unique in every tenant.
		if (known?.scope === undefined) {
			if (known === undefined || state.scope !== undefined) {
				byEntity.set(state.entity, state);
			}
		} else if (
			state.scope !== undefined &&
			state.scope.key !== known.scope.key
		) {
			disagreeing.set(state.entity, [known.scope.key, state.scope.key]);
		}
	}
	const names =
		options.entities ??
		[...source.entities]
			.filter(([, entity]) => byEntity.has(entity))
			.map(([name]) => name);
	if (!Array.isArray(names)) fail("Expected entities to be a list of names.");
	const targets: [string, RepositoryState][] = [];
	for (const name of names) {
		const entity = source.entities.get(name);
		if (entity === undefined) {
			fail(`"${name}" is not an entity of the application.`);
		}
		const state = byEntity.get(entity as object);
		if (state === undefined) {
			fail(`The entity "${name}" has no repository to migrate it through.`);
		}
		const keys = disagreeing.get(entity as object);
		if (keys !== undefined) {
			fail(
				`Two repositories of the entity "${name}" have scopes with different keys, "${keys[0]}" and "${keys[1]}", so its unique keys cannot hold for both: give them the same key.`,
			);
		}
		targets.push([name, state as RepositoryState]);
	}

	// The rows of another entity are not a previous name's to move.
	const states = source.repositories.flatMap(
		(repository) => findState(repository) ?? [],
	);
	const taken = new Map<string, string>();
	for (const [name, state] of targets) {
		const problem = previousNameProblemOf(state, states);
		if (problem === undefined) continue;
		if (mode === "apply") fail(problem);
		taken.set(name, problem);
	}

	// What is moved and left behind comes back.
	const reasonOf = (name: string, previous: string): string =>
		`"${name}" has rows under its previous name "${previous}", and each says what someone may do: moved without destructive, they stay there too, and one deleted later comes back with the next migration. Pass destructive: true, which removes them from "${previous}" once they are moved.`;
	const staying = new Map<string, string>();
	for (const [name, state] of destructive ? [] : targets) {
		// Before anything is written. A store that has no table of the previous
		// name yet fails to read it: `migrateRepository` asks again once it does.
		const previous = await grantsLeftUnder(state).catch(() => undefined);
		if (previous === undefined) continue;
		if (mode === "apply") fail(reasonOf(name, previous));
		staying.set(name, reasonOf(name, previous));
	}

	const current =
		lock === undefined ? undefined : schemaLockOf(source.describe());
	const changes =
		lock === undefined || current === undefined
			? []
			: diffSchemas(lock, current);
	const related = [...byEntity.values()]
		.filter((state) => !disagreeing.has(state.entity))
		.map(relatedOf);
	const entities: Record<string, EntityMigrationReport> = {};
	for (const [name, state] of targets) {
		const plan: SchemaPlan = Object.freeze({
			entity: name,
			changes: changes.filter((change) => change.entity === name),
			destructive,
		});
		const journal =
			mode === "apply" && plan.changes.length > 0
				? journalOf(state.provider, fail)
				: undefined;
		const checksum = journal
			? await checksumOf(plan, startingEntryOf(lock, current, name))
			: "";
		const alreadyApplied = journal
			? (await journal.applied(name, checksum, contextOf(state))) === true
			: false;
		const report = await migrateRepository(state, {
			mode,
			destructive,
			pageSize,
			plan,
			related,
			alreadyApplied,
			refuseLeft: (previous) => fail(reasonOf(name, previous)),
		});
		if (journal && !alreadyApplied && !report.deferred) {
			await journal.record(
				Object.freeze({
					entity: name,
					plan,
					checksum,
					appliedAt: new Date(currentTime()).toISOString(),
				}),
			);
		}
		const notes = [taken.get(name), staying.get(name)].flatMap(
			(note) => note ?? [],
		);
		entities[name] =
			notes.length === 0
				? report
				: { ...report, notes: [...(report.notes ?? []), ...notes] };
	}
	return { mode, destructive, entities };
}

/** What a provider reads of the repository of `state` to create its table, with no environment. */
const relatedOf = (state: RepositoryState): RelatedRepository =>
	Object.freeze({
		entity: state.entity,
		name: state.name,
		unique: state.entity[EntityUniqueKeys],
		...(state.scope === undefined
			? {}
			: { scope: Object.freeze({ key: state.scope.key }) }),
	});

/**
 * Why the rows under the previous names of the entity of `target` cannot be
 * moved, if they cannot: one of `states` stores a live entity under that
 * name through the same provider, so they are the rows of that entity.
 */
function previousNameProblemOf(
	target: RepositoryState,
	states: readonly RepositoryState[],
): string | undefined {
	const { [EntitySettings]: settings } = target.entity as {
		readonly [EntitySettings]?: EntityStorageSettings;
	};
	const name = recordNameOf(target.entity);
	const taken = settings?.previousNames.find(
		(previous) =>
			previous !== name &&
			states.some(
				(state) =>
					state.provider === target.provider &&
					recordNameOf(state.entity) === previous,
			),
	);
	return taken === undefined
		? undefined
		: `"${taken}" is an entity of the application and a previous name of "${name}", stored through the same provider: its rows would move to "${name}". In a rename, remove "${taken}" from the application, migrate, then remove the name from previousNames; if they are two entities, remove the name from previousNames.`;
}

/** The journal of `provider`, when it has one. */
function journalOf(
	provider: object,
	fail: (reason: string) => never,
): MigrationJournal | undefined {
	const journal = (provider as { readonly journal?: unknown }).journal;
	if (journal === undefined || journal === null) return undefined;
	const { applied, record } = journal as Partial<MigrationJournal>;
	if (typeof applied !== "function" || typeof record !== "function") {
		return fail(
			"Expected the journal of the provider to have applied and record.",
		);
	}
	return journal as MigrationJournal;
}

/** `value` as JSON with the keys of every object sorted. */
function canonicalJsonOf(value: unknown): string {
	const sorted = (item: unknown): unknown => {
		if (Array.isArray(item)) return item.map(sorted);
		if (typeof item !== "object" || item === null) return item;
		return Object.fromEntries(
			Object.keys(item)
				.sort()
				.map((key) => [key, sorted((item as Record<string, unknown>)[key])]),
		);
	};
	return JSON.stringify(sorted(value));
}

/**
 * The entry of the lock a plan of `name` starts from: the entity under its
 * name, or under the first of its previous names the lock holds; `null`
 * when the lock has neither.
 */
function startingEntryOf(
	lock: SchemaLock | undefined,
	current: SchemaLock | undefined,
	name: string,
): SchemaLockEntity | null {
	if (lock === undefined) return null;
	const names = [name, ...(current?.entities[name]?.previousNames ?? [])];
	for (const candidate of names) {
		if (Object.hasOwn(lock.entities, candidate)) {
			return lock.entities[candidate] as SchemaLockEntity;
		}
	}
	return null;
}

/**
 * The checksum of `plan` in a journal: the SHA-256, in lowercase hex and
 * through `crypto.subtle` (Bun, Node >= 22, browsers), of the canonical
 * JSON (keys sorted) of `{ from, plan }`, `from` being the entry of the
 * lock the plan was diffed from (`null` for none): the same changes from
 * another starting shape are another plan.
 */
export async function checksumOf(
	plan: SchemaPlan,
	from: SchemaLockEntity | null = null,
): Promise<string> {
	const bytes = new TextEncoder().encode(canonicalJsonOf({ from, plan }));
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return [...new Uint8Array(digest)]
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

/** Whether `value` has the shape of a schema lock. */
export function isLock(value: unknown): value is SchemaLock {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { lockVersion?: unknown }).lockVersion === 1 &&
		typeof (value as { entities?: unknown }).entities === "object" &&
		(value as { entities?: unknown }).entities !== null
	);
}
