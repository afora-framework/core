/**
 * `@afora/vector-sqlite/std`: the catalog builder of the store, so an
 * `afora.json` names it. Experimental.
 */
import type { ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import {
	type SqliteVectorStore,
	type SqliteVectorStoreOptions,
	sqliteVectorStore,
} from "./store";

/**
 * The catalog builder of `sqliteVectorStore`: one store, and so one open file,
 * for the factory.
 *
 * @experimental
 */
export function sqliteVectorStoreService(
	options: SqliteVectorStoreOptions,
): ServiceFactory<SqliteVectorStore> {
	let store: SqliteVectorStore | undefined;
	return serviceFactoryOf({
		name: "sqliteVectorStore",
		options,
		create: (_scope, given: SqliteVectorStoreOptions) => {
			store ??= sqliteVectorStore(given);
			return store;
		},
	});
}

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/vector-sqlite/std`).
 */
export const services = [
	{
		name: "sqliteVectorStore",
		module: "@afora/vector-sqlite/std",
		export: "sqliteVectorStoreService",
		methods: {
			identity: 0,
			claim: 1,
			upsert: 1,
			search: 2,
			remove: 1,
			clear: 0,
		},
		description:
			"A vector store in a SQLite file with sqlite-vec (experimental): exact search inside the filter.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["path"],
			properties: {
				path: { type: "string", minLength: 1 },
				table: {
					type: "string",
					pattern: "^[A-Za-z_][A-Za-z0-9_]{0,62}$",
				},
			},
		},
	},
] as const;
