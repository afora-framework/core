import type { UseCaseCompilation } from "@afora/core";
import {
	blueprintBuilderOf,
	UseCaseEntityNotFound,
	type useCasePluginOf,
} from "@afora/core";

/** A blueprint of the fields given, with no context of properties. */
export const fields = blueprintBuilderOf();

type Settings = Parameters<typeof useCasePluginOf>[1];
export type Target = Parameters<Settings["compile"]>[0];
export type Options = Parameters<Settings["compile"]>[1];
export type Step = UseCaseCompilation["steps"][number];

/** What a function of a step gets last. */
export interface RunOptions {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** The name and the rest of the options a resource gives, which are settings of the use case. */
export function metaOf(
	target: Target,
	{ name, ...settings }: Options,
	verb: string,
): Omit<UseCaseCompilation, "steps" | "blueprint" | "response"> {
	return {
		...settings,
		name: (name as string | undefined) ?? `${verb}${target.entityName}`,
	} as never;
}

/**
 * The context key that says the tenant of a call. The access has to ask for
 * a scope in that tenant: what a caller has in another one gives nothing here.
 */
export function tenantKeyOf(target: Target, { access }: Options): string {
	const { scopes, tenant } = (access ?? {}) as {
		readonly scopes?: readonly string[];
		readonly tenant?: { readonly context?: string };
	};
	if (
		!Array.isArray(scopes) ||
		scopes.length === 0 ||
		typeof tenant?.context !== "string"
	) {
		target.unavailable(
			'its access must ask for a scope in the tenant, as { "scopes": ["billing:manage"], "tenant": { "context": "workspaceId" } }',
		);
	}
	return String(tenant?.context);
}

/** Loads the tenant `id` names, and refuses one that is not there. */
export const loadTenant = (
	repository: string,
	id: string,
	lock: boolean,
): Step[] => [
	{
		find: `${repository}.findById`,
		args: [id],
		...(lock ? { lock: true } : {}),
		as: "tenant",
	} as Step,
	{ ensure: "exists", value: "$tenant", error: UseCaseEntityNotFound } as Step,
];

export type { UseCaseCompilation };
