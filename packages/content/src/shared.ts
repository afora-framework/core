import { blueprintBuilderOf, blueprintOf } from "@afora/core";
import {
	formulaPlanOf,
	joinedFormulaOptions,
	type useCaseTargetOf,
} from "@afora/core/experimental";
import { LAST } from "./tree-records";

/** A blueprint of the fields given, with no context of properties. */
export const fields = blueprintBuilderOf();

/** The properties of the inputs, with their bounds. */
export const inputs = blueprintOf((ctx) => ({
	number: ctx.integer({ min: 1 }),
	/** The place of a page among its siblings. */
	position: ctx.integer({ min: 0, max: LAST }),
	limit: ctx.integer({ min: 1, max: 100 }),
	offset: ctx.integer({ min: 0 }),
	/** An instant with its offset: one without is refused. */
	instant: ctx.dateTime,
	/** A tag, as `?lang=` of a response: one that matches none reads the default. */
	lang: ctx.string({ max: 35 }),
})).properties;

/** What `compile` of a use case plugin gets of its repository. */
export type Target = ReturnType<typeof useCaseTargetOf>;
export type Options = Readonly<Record<string, unknown>>;

/** What a function of a step gets after its arguments. */
export interface RunOptions {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** What anyone may be let call: the others write, or answer what is not published. */
const OPEN: readonly string[] = [
	"Published",
	"PublishedList",
	"Preview",
	"ScheduledPublish",
	"ScheduledUnpublish",
];

/**
 * The name and the settings a resource gives. No use case here has an owner,
 * so one an entity asks for is refused, and never ignored.
 */
export function metaOf(
	target: Target,
	{ name, owner, ...settings }: Options,
	verb: string,
) {
	if (owner !== undefined) {
		target.unavailable(
			"it takes no owner: what it writes is guarded by its access alone",
		);
	}
	const { access } = settings as { access?: { public?: boolean } };
	if (access?.public === true && !OPEN.includes(verb)) {
		target.unavailable(
			"it is not declared public: only the published revisions, a preview by its link and the jobs of a schedule are",
		);
	}
	return {
		...settings,
		name: (name as string | undefined) ?? `${verb}${target.entityName}`,
	} as never as { readonly name: string };
}

/**
 * What the formulas of the entity give its standard `create` or `update`, its
 * `omit` included: the options a resource makes that one with, but for its
 * access, which a use case that runs it inside has of its own.
 */
export function standardOptionsOf(
	target: Target,
	operation: "create" | "update",
): Options & { readonly omit?: readonly string[] } {
	const parts = formulaPlanOf(target.entity)?.parts ?? [];
	// Every option is taken: the standard use case refuses one it does not have.
	const takes = parts.flatMap((part) =>
		part.kind === "operation" ? Object.keys(part.value) : [],
	);
	const { options, problem } = joinedFormulaOptions(
		parts,
		operation,
		{},
		takes,
	);
	if (problem !== undefined) target.unavailable(problem);
	const { access: _, ...rest } = options;
	return rest;
}

/** The keys of `context` that `Child` declares, which is all it takes. */
export function narrowed(
	Child: { readonly context?: { readonly properties: object } | undefined },
	context: object | null | undefined,
): object {
	return Object.fromEntries(
		Object.entries(context ?? {}).filter(([key]) =>
			Object.hasOwn(Child.context?.properties ?? {}, key),
		),
	);
}
