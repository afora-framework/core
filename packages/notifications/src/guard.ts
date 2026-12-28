/** What keeps the rows of a box, or of preferences, their owner's. */
import {
	type AnyRepository,
	hasPlugin,
	UseCaseEntityNotFound,
} from "@afora/core";
import { formulaPlanOf, useCaseTargetOf } from "@afora/core/experimental";

type Target = ReturnType<typeof useCaseTargetOf>;

/** The parts of a formula that reach rows: what runs, or what shows them. */
const REACHES: readonly string[] = ["useCase", "job", "subscription", "view"];

/**
 * Refuses what another formula gives over the entity and `own` cannot hold to
 * its owner: it is closed to any formula it does not know. The entity takes
 * the standard use cases `own` adds its owner to.
 */
export function checkFormulas(target: Target, own: string): void {
	const parts = formulaPlanOf(target.entity)?.parts ?? [];
	// The standard use cases `own` gives options to, the owner among them: a
	// use case of one of these names, made by that standard one, has it.
	const guarded = new Set(
		parts.flatMap(({ kind, name, origin }) =>
			kind === "operation" && origin.formula === own ? [name] : [],
		),
	);
	const open = parts.find(
		(part) =>
			REACHES.includes(part.kind) &&
			part.origin.formula !== own &&
			!(
				part.kind === "useCase" &&
				guarded.has(part.name) &&
				(part.value as { readonly plugin?: unknown }).plugin === part.name
			),
	);
	if (open === undefined) return;
	target.unavailable(
		`the formula "${open.origin.formula}" gives ${target.entityName} the ${open.kind} "${open.name}", which "${own}" cannot hold to its owner: it would reach a row whoever it belongs to, so ${target.entityName} takes no such formula`,
	);
}

/** The standard use cases of a formula here act for the owner of the row only. */
export const OWNED = {
	owner: { key: "owner", context: "userId" },
	access: { context: { userId: "subject" } },
} as const;

/** Why no operation is left out: `formulaOf` reads it as data. */
const GUARD = "it is what keeps a row its owner's";

/** Each operation carries the owner: `without` would serve it to anyone. */
export const KEPT = {
	create: GUARD,
	get: GUARD,
	list: GUARD,
	update: GUARD,
	delete: GUARD,
	restore: GUARD,
	publish: GUARD,
	unpublish: GUARD,
	archive: GUARD,
	unarchive: GUARD,
	tag: GUARD,
	untag: GUARD,
	register: GUARD,
	apiKeyCreate: GUARD,
	apiKeyRevoke: GUARD,
	search: GUARD,
} as const;

/** The standard use cases of other formulas, for the owner only. */
export const OTHERS = {
	restore: OWNED,
	publish: OWNED,
	unpublish: OWNED,
	archive: OWNED,
	unarchive: OWNED,
	tag: OWNED,
	untag: OWNED,
	register: OWNED,
	apiKeyCreate: OWNED,
	apiKeyRevoke: OWNED,
	search: OWNED,
} as const;

/** The key of the tenant of what a use case makes, from the context its repository takes it from. */
export const tenantOf = ({ scope }: Target): Record<string, string> =>
	scope === undefined ? {} : { [scope.key]: `$context.${scope.context}` };

/** `row` when it is of `owner`; another's is one that is not there. */
export function ownedBy<Row extends { readonly owner: string }>(
	row: Row | undefined,
	owner: string,
	source: string,
): Row {
	if (row !== undefined && row.owner === owner) return row;
	throw new UseCaseEntityNotFound({ source });
}

/** Whether the entity of `repository` has `plugin`, for who is not a use case plugin. */
export function targetWith(
	repository: AnyRepository,
	plugin: string,
	actions: readonly string[],
	fail: (reason: string) => never,
): Target {
	const target = useCaseTargetOf(repository, "notifierOf");
	if (!hasPlugin(target.entity, plugin)) {
		fail(
			`${target.entityName} is not an entity of the plugin "${plugin}": give it the formula that has it.`,
		);
	}
	const missing = actions.filter((action) => !target.actions.includes(action));
	if (missing.length > 0) {
		fail(
			`The repository of ${target.entityName} needs the actions ${missing.join(", ")}.`,
		);
	}
	return target;
}
