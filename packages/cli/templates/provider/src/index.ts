import {
	type IdValue,
	providerOf,
	RepositoryEntityNotFound,
	RepositoryUniqueViolation,
} from "@afora/core";
import {
	type IRepositoryProvider,
	type RepositoryContext,
	type RepositoryData,
	rowMatcherOf,
	sameValue,
	selectRows,
} from "@afora/core/adapters";

/**
 * The options of the provider: JSON, so an afora.json can hold them
 * (`"provider": { "use": "aforaTemplate", "options": { ... } }`) and
 * `app.describe()` can write them down.
 */
export type AforaTemplateOptions = {
	/** A label for the store; an example of an option. */
	readonly label?: string;
};

/** One table: rows by id. */
type Table = Map<IdValue, RepositoryData>;

/** The id of a row: every entity has one. */
const idOf = (row: RepositoryData) => row.id as IdValue;

/**
 * A repository provider. `aforaTemplateProvider` is the export the
 * `"afora"` field of package.json names, so a spec reaches it by name.
 *
 * It keeps the rows in a `Map`, so the contract passes before you write
 * any logic. Replace each method with a call to your store, and keep
 * `bun test` green. The rules of a query (`where`, `orderBy`, `after`,
 * `offset`, `limit`, deleted and expired rows) are `selectRows` and
 * `rowMatcherOf`: a store that cannot filter by itself reads its rows and
 * leaves the rest to them.
 */
export function aforaTemplateProvider(
	options: AforaTemplateOptions = {},
): IRepositoryProvider {
	return providerOf({
		name: "aforaTemplate",
		options,
		create: (): IRepositoryProvider => {
			// One table per repository, named by `context.name`, as a store
			// names its tables or partitions.
			const tables = new Map<string, Table>();
			const tableOf = (context: RepositoryContext): Table => {
				let table = tables.get(context.name);
				if (!table) {
					table = new Map();
					tables.set(context.name, table);
				}
				return table;
			};
			const rowsOf = (context: RepositoryContext) => [
				...tableOf(context).values(),
			];
			// What is stored is a copy: a caller that changes its object later
			// does not change the row.
			const copy = (row: RepositoryData): RepositoryData =>
				structuredClone(row);
			const assertUnique = (
				context: RepositoryContext,
				data: RepositoryData,
			) => {
				for (const stored of tableOf(context).values()) {
					if (idOf(stored) === idOf(data)) continue;
					const key = context.unique.find(
						(key) =>
							data[key] !== undefined && sameValue(stored[key], data[key]),
					);
					if (key !== undefined)
						throw new RepositoryUniqueViolation({
							source: context.name,
							details: { key },
						});
				}
			};
			return {
				// What the store does beyond the basics. providerContract runs the
				// groups of a capability only when it is declared here: declare one
				// once your store supports it (keyset, versioning, atomic, expiry,
				// transactions, generatedIds).
				capabilities: {
					operators: [
						"gt",
						"gte",
						"lt",
						"lte",
						"not",
						"or",
						"startsWith",
						"contains",
					],
				},
				findOne: async (context, query = {}) => {
					const [first] = selectRows(
						rowsOf(context),
						{ ...query, limit: Math.min(query.limit ?? 1, 1) },
						context.expiry?.key,
						context.entity,
					);
					return first === undefined ? undefined : copy(first);
				},
				findMany: async (context, query = {}) =>
					selectRows(
						rowsOf(context),
						query,
						context.expiry?.key,
						context.entity,
					).map(copy),
				insert: async (context, data) => {
					const table = tableOf(context);
					if (table.has(idOf(data)))
						throw new RepositoryUniqueViolation({
							source: context.name,
							details: { key: "id" },
						});
					assertUnique(context, data);
					table.set(idOf(data), copy(data));
				},
				update: async (context, data) => {
					const table = tableOf(context);
					if (!table.has(idOf(data)))
						throw new RepositoryEntityNotFound({
							source: context.name,
							details: { id: idOf(data) },
						});
					assertUnique(context, data);
					table.set(idOf(data), copy(data));
				},
				remove: async (context, id) => {
					if (!tableOf(context).delete(id))
						throw new RepositoryEntityNotFound({
							source: context.name,
							details: { id },
						});
				},
				count: async (context, query = {}) =>
					rowsOf(context).filter(rowMatcherOf(context, query)).length,
			};
		},
	});
}
