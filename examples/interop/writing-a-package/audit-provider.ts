import { inMemoryProvider, providerOf } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";

/** One write that went through the provider. */
export interface Write {
	readonly op: "insert" | "update" | "remove" | "increment";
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
			// keeps the rows in memory and tells `onWrite` what was written. A write
			// is `insert`, `update`, `remove` and `increment`, also inside a
			// transaction, whose callback gets a provider of its own.
			const heard = (op: Write["op"], context: { readonly name: string }) =>
				hooks.onWrite?.({ op, repository: context.name });
			const audited = (store: IRepositoryProvider): IRepositoryProvider => ({
				...store, // reads, count, capabilities, close
				insert: async (context, data) => {
					const given = await store.insert(context, data);
					heard("insert", context);
					return given;
				},
				update: async (context, data, updateOptions) => {
					await store.update(context, data, updateOptions);
					heard("update", context);
				},
				remove: async (context, id) => {
					await store.remove(context, id);
					heard("remove", context);
				},
				increment:
					store.increment &&
					((context, id, deltas, incrementOptions) =>
						store
							.increment?.(context, id, deltas, incrementOptions)
							.then((row) => {
								heard("increment", context);
								return row;
							}) as Promise<never>),
				transaction:
					store.transaction &&
					((run) =>
						store.transaction?.((scoped) =>
							run(audited(scoped)),
						) as Promise<never>),
			});
			return audited(inMemoryProvider());
		},
	});
}
