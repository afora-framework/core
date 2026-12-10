import { inMemoryProvider, providerOf } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";

/** One write that went through the provider. */
export interface Write {
	readonly op: "insert" | "update" | "remove";
	readonly repository: string;
}

/** What the package takes besides its JSON options: code, so it is not part of the spec. */
export interface AuditHooks {
	readonly onWrite?: (write: Write) => void;
}

/**
 * `auditProvider` is the export the `"afora"` field of the package names.
 * `providerOf` gives the provider a name and JSON options, so `app.describe()`
 * says `{ kind: "provider", name: "audit" }` instead of `{ kind: "opaque" }`.
 */
export function auditProvider(
	options: { readonly label?: string } = {},
	hooks: AuditHooks = {},
) {
	return providerOf({
		name: "audit",
		options,
		create: (): IRepositoryProvider => {
			// A real provider turns each method into a query of its store; this one
			// keeps the rows in memory and tells `onWrite` what was written.
			const store = inMemoryProvider();
			return {
				...store, // reads, count, capabilities, increment, transaction, close
				insert: async (context, data) => {
					const given = await store.insert(context, data);
					hooks.onWrite?.({ op: "insert", repository: context.name });
					return given;
				},
				update: async (context, data, updateOptions) => {
					await store.update(context, data, updateOptions);
					hooks.onWrite?.({ op: "update", repository: context.name });
				},
				remove: async (context, id) => {
					await store.remove(context, id);
					hooks.onWrite?.({ op: "remove", repository: context.name });
				},
			};
		},
	});
}
