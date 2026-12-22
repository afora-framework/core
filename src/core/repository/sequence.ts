import { isIdValue } from "../entity/id";
import { sequencesOf } from "../entity/sequence";
import type { IdValue } from "../entity/types/id.interface";
import { InvalidRepositoryDeclaration } from "./exceptions";
import type { RepositoryInspection } from "./state";
import type { RepositoryContext } from "./types/repository.interface";

/** What a number of a sequence is counted by, as `sequenceCounterOf` gives it. */
export interface SequenceCounter {
	/**
	 * The name of the counter among those of the repository: a JSON text with
	 * the key of the sequence and each value of `where`, by its key and type.
	 */
	readonly id: string;
	/**
	 * The keys whose values the numbers are counted by, the tenant of a scoped
	 * repository first: the rows holding them share the counter. A value the
	 * row lacks is `null`.
	 */
	readonly where: Readonly<Record<string, IdValue | null>>;
}

/**
 * The counter of the sequence `key` of `context` (one of
 * `context.sequences`) that the row `data` takes its number from: for a
 * provider with `capabilities.sequences`. In a row stored before a key was
 * renamed (`renamedFrom`), the value is read from the old key.
 */
export function sequenceCounterOf(
	context: RepositoryContext,
	key: string,
	data: Readonly<Record<string, unknown>>,
): SequenceCounter {
	const keys = new Set<string>();
	if (context.scope !== undefined) keys.add(context.scope.key);
	const { per, renamedFrom } = context.sequences?.[key] ?? {};
	if (per !== undefined) keys.add(per);
	const values = [...keys].map((name) => {
		// A row stored before the key was renamed holds it under the old one.
		const value = data[name] ?? data[renamedFrom?.[name] ?? name];
		return [name, isIdValue(value) ? value : null] as const;
	});
	return {
		id: JSON.stringify([key, values]),
		where: Object.fromEntries(values),
	};
}

/**
 * Throws `InvalidRepositoryDeclaration` when two of `repositories` create one
 * entity over one provider and count a sequence of it by other keys, as one
 * with a `scope` and one without: each has counters of its own, so a number
 * would repeat. Counted `per` the key of the scope, both have the same ones.
 * @internal
 */
export function assertSharedCounters(
	source: string,
	repositories: Iterable<{
		readonly name: string;
		readonly inspection: RepositoryInspection;
		readonly provider: unknown;
	}>,
): void {
	const creating = [...repositories].filter(
		({ inspection }) =>
			inspection.actions.includes("create") &&
			sequencesOf(inspection.entity) !== undefined,
	);
	for (const [index, one] of creating.entries()) {
		const sequences = sequencesOf(one.inspection.entity) ?? {};
		for (const other of creating.slice(0, index)) {
			if (
				other.inspection.entity !== one.inspection.entity ||
				other.provider !== one.provider
			) {
				continue;
			}
			const [scope, before] = [one, other].map(
				({ inspection }) => inspection.scope?.key,
			);
			if (scope === before) continue;
			const single = scope === undefined ? before : scope;
			for (const [key, { per }] of Object.entries(sequences)) {
				const alone = scope === undefined || before === undefined;
				if (alone && per === single) continue;
				throw new InvalidRepositoryDeclaration({
					source,
					details: {
						reason: `"${other.name}" and "${one.name}" create the same entity with other scopes (${before ?? "none"}, ${scope ?? "none"}), so each counts "${key}" apart and a number may repeat: ${alone ? `count it per the key of the scope, ctx.sequence({ per: "${single}" }), or ` : ""}give both the same scope, or leave create to one of them.`,
					},
				});
			}
		}
	}
}

/**
 * `context` to insert `row` as it is, one `app.migrate` moves: with only the
 * sequences it holds a number of, since a row from before one keeps none. A
 * new number could be that of a row still to be moved. @internal
 */
export function asNumbered(
	context: RepositoryContext,
	row: Readonly<Record<string, unknown>>,
): RepositoryContext {
	if (context.sequences === undefined) return context;
	const { sequences, ...rest } = context;
	const held = Object.entries(sequences).filter(
		([key]) => sequenceNumberOf(row[key]) !== undefined,
	);
	return held.length === 0
		? rest
		: { ...rest, sequences: Object.fromEntries(held) };
}

/**
 * The number `value` holds, when it is one a sequence can hold (a positive
 * integer); a store may give it as a `bigint` or as text.
 */
export function sequenceNumberOf(value: unknown): number | undefined {
	const number =
		typeof value === "bigint" ||
		(typeof value === "string" && /^[0-9]+$/.test(value))
			? Number(value)
			: value;
	return Number.isSafeInteger(number) && (number as number) > 0
		? (number as number)
		: undefined;
}
