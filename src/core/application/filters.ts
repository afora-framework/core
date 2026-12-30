/**
 * The filters of a presentation against the repositories of its entity, which
 * only an application knows: the check `validateSpec` makes of a spec.
 */
import { EntityUniqueKeys } from "../entity/abstract-entity";
import { declaredPresentationOf } from "../presentation/presentation";
import type { EntityPresentation } from "../presentation/types/presentation.interface";
import type { RepositoryInspection } from "../repository/state";
import { InvalidApplicationDeclaration } from "./exceptions";

/**
 * Throws `InvalidApplicationDeclaration` for a filter of a presentation that no
 * repository of its entity can serve: each refuses a scan (`scans: "reject"`),
 * and the key is not unique, nor of an index or a parent.
 */
export function assertServedFilters(
	source: string,
	name: string,
	entity: object,
	repositories: readonly RepositoryInspection[],
): void {
	const filters = (
		declaredPresentationOf(entity) as EntityPresentation | undefined
	)?.filters;
	if (
		filters === undefined ||
		repositories.length === 0 ||
		repositories.some(({ scans }) => scans !== "reject")
	) {
		return;
	}
	const served = new Set<string>([
		"id",
		...((entity as { readonly [EntityUniqueKeys]?: readonly string[] })[
			EntityUniqueKeys
		] ?? []),
	]);
	for (const { indexes, parents } of repositories) {
		for (const index of Object.values(indexes)) {
			const { where, orderBy, startsWith } = index as {
				readonly where?: readonly string[];
				readonly orderBy?: string;
				readonly startsWith?: string;
			};
			for (const key of [...(where ?? []), orderBy, startsWith]) {
				if (key !== undefined) served.add(key);
			}
		}
		for (const key of Object.keys(parents)) served.add(key);
	}
	for (const [at, key] of filters.entries()) {
		if (served.has(key)) continue;
		throw new InvalidApplicationDeclaration({
			source,
			details: {
				reason: `entities.${name}.presentation.filters.${at}: The repository cannot filter by "${key}".`,
			},
		});
	}
}
