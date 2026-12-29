/**
 * Retrieval over the entities of an application: the formula `retrievable`
 * keeps each row of an entity in a vector store, as chunks of its texts, in
 * step with the repository, and the use case `retrieverOf` finds them for a
 * query. The application gives the services `embedder` and `vectorStore`, and
 * `retrieval` to who retrieves. Experimental.
 */
import {
	blueprintOf,
	type EventDefinition,
	eventOf,
	type RepositoryScope,
	serviceOf,
	type UseCaseCompilation,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import {
	CurrentDelivery,
	type FormulaEntity,
	formulaCatalogOf,
	formulaEntriesOf,
	formulaOf,
	formulaOption,
} from "@afora/core/experimental";
import {
	type IndexedEntity,
	type IndexServices,
	indexRow,
	pruneRows,
	type Rows,
} from "./domain-index";
import { EmbedderMismatch } from "./exceptions";
import {
	type RetrieveFilters,
	type RetrieverMaker,
	type RetrieverOptions,
	retrievalSearch,
	retrieve,
	retrieverOf,
} from "./retrieve";
import type { Embedder, VectorStore } from "./types";

/** The rows `rebuild` reads in one call. */
const PAGE = 100;

/** Names of the metadata of the index: a filter cannot take one. */
const RESERVED = ["entity", "row", "owner", "tenant"];

type Target = Parameters<Parameters<typeof useCasePluginOf>[1]["compile"]>[0];
type Options = Readonly<Record<string, unknown>>;

/** What a function of a step gets after its arguments. */
interface Run {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** The repository, as `rebuild` pages it. */
interface Paged extends Rows {
	findCursor(query: { limit: number; after?: string }): Promise<{
		readonly items: readonly { readonly id: string }[];
		readonly next: string | undefined;
	}>;
}

const Embedders = serviceOf<Embedder>("embedder");
const VectorStores = serviceOf<VectorStore>("vectorStore");

/** The `scope` of the repository, when it has one. */
const scopeOf = (target: Target) =>
	(target.repository as { readonly scope?: RepositoryScope }).scope;

/** The settings of both use cases, and what their options say of the index. */
function settingsOf(
	target: Target,
	{ name, text, filters = [], ...rest }: Options,
	verb: string,
) {
	const scope = scopeOf(target);
	const taken = (filters as readonly string[]).find((key) =>
		RESERVED.includes(key),
	);
	if (taken !== undefined) {
		target.unavailable(
			`the filter "${taken}" has a name the index keeps for itself (${RESERVED.join(", ")})`,
		);
	}
	const owned = target.fields.some(
		({ key, plugin }) => key === "ownerId" && plugin === "ownable",
	);
	const indexed: IndexedEntity = {
		entity: target.entityName,
		text: text as readonly string[],
		filters: filters as readonly string[],
		...(owned ? { owner: "ownerId" } : {}),
		...(scope ? { tenant: scope.key } : {}),
	};
	return {
		indexed,
		scope,
		/** The tenant of the call, as the argument of a step. */
		tenant: scope ? `$context.${scope.context}` : null,
		meta: {
			...rest,
			name: (name as string | undefined) ?? `${verb}${target.entityName}`,
		},
		dependencies: {
			repository: target.repository,
			embedder: Embedders,
			store: VectorStores,
		},
	};
}

const servicesOf = ({ dependencies }: Run): IndexServices => ({
	embedder: dependencies.embedder as Embedder,
	store: dependencies.store as VectorStore,
});

/** Makes the index hold what the row of an id is now. */
const reindex = useCasePluginOf("retrievableReindex", {
	description:
		"Makes the vector store hold what a row of the entity is now, or nothing when it is gone: the run of the subscriptions of retrievable, refused when called otherwise. Experimental.",
	requires: { actions: ["findById"] },
	compile: (target, options) => {
		const { indexed, meta, dependencies, tenant } = settingsOf(
			target,
			options,
			"Reindex",
		);
		const index = (id: string, of: unknown, run: Run) =>
			indexRow(
				run.dependencies.repository as Rows,
				id,
				servicesOf(run),
				indexed,
				of ?? undefined,
			);
		return {
			...meta,
			blueprint: blueprintOf(() => ({ id: target.field("id").field })),
			response: blueprintOf((ctx) => ({ chunks: ctx.integer })),
			dependencies: { ...dependencies, delivery: CurrentDelivery },
			errors: [UseCaseEntityNotFound],
			steps: [
				// it calls a paid model: only a delivery asks for it
				{
					ensure: "exists",
					value: "$delivery.id",
					error: UseCaseEntityNotFound,
				},
				{
					run: "indexRow",
					fn: index,
					args: ["$input.id", tenant],
					as: "chunks",
				},
				{ return: { chunks: "$chunks" } },
			],
		} as unknown as UseCaseCompilation;
	},
});

/** Indexes the rows again, a page at a time. */
const rebuild = useCasePluginOf("retrievableRebuild", {
	description:
		"Indexes every row of the entity again, a page of 100 in each call: give the next it answers as after until there is none. The last page removes the chunks of rows that are gone. Experimental.",
	requires: { actions: ["findById", "findCursor"] },
	compile: (target, options) => {
		const { indexed, meta, dependencies, scope, tenant } = settingsOf(
			target,
			options,
			"Rebuild",
		);
		const page = async (
			after: string | undefined,
			force: boolean | undefined,
			given: unknown,
			run: Run,
		) => {
			const of = given ?? undefined;
			const rows = run.dependencies.repository as Paged;
			const services = servicesOf(run);
			const { embedder, store } = services;
			if (after === undefined) {
				const held = await store.identity();
				// vectors of another embedder cannot be searched with this one, and
				// the store may be that of a running application, or of other
				// tenants: it is cleared only when told, and never for one tenant
				if (
					held &&
					(held.embedder !== embedder.name ||
						held.dimensions !== embedder.dimensions)
				) {
					if (force !== true || scope) {
						throw new EmbedderMismatch({
							source: "rebuild",
							details: {
								index: held,
								given: {
									embedder: embedder.name,
									dimensions: embedder.dimensions,
								},
							},
						});
					}
					await store.clear();
				}
			}
			const { items, next } = await rows.findCursor({
				limit: PAGE,
				...(after === undefined ? {} : { after }),
			});
			for (const { id } of items) {
				await indexRow(rows, id, services, indexed, of);
			}
			if (next === undefined) await pruneRows(rows, services, indexed, of);
			return { indexed: items.length, ...(next === undefined ? {} : { next }) };
		};
		return {
			...meta,
			blueprint: blueprintOf((ctx) => ({
				after: ctx.optional.string,
				force: ctx.optional.boolean,
			})),
			response: blueprintOf((ctx) => ({
				indexed: ctx.integer,
				next: ctx.optional.string,
			})),
			dependencies,
			steps: [
				{
					run: "indexPage",
					fn: page,
					args: ["$input.after", "$input.force", tenant],
					as: "page",
				},
				{ return: { indexed: "$page.indexed", next: "$page.next" } },
			],
		} as unknown as UseCaseCompilation;
	},
});

const onEvent = (event: string) => ({
	on: event,
	run: "reindex",
	input: { id: "$event.id" },
	tenant: true as const,
});

/** The options both use cases take of the formula. */
const indexOptions = {
	text: formulaOption("text"),
	filters: formulaOption("filters"),
};

/**
 * Keeps the rows of an entity in a vector store, to be found by meaning: the
 * texts of `text`, with the values of `filters` to search within. An entity
 * with the record plugin `ownable` has its owner kept too, and one in a
 * repository with a `scope` its tenant. The repository needs `findById` and,
 * for `rebuild`, `findCursor`.
 */
const retrievable = formulaOf("retrievable", {
	version: "1.1.0",
	description:
		"Keeps the texts of an entity in a vector store, in step with its rows, to be found by meaning. Experimental.",
	options: {
		text: { type: "keys", kinds: ["text"] },
		filters: {
			type: "keys",
			kinds: ["text", "boolean", "integer"],
			optional: true,
		},
	},
	// the retriever answers each caller what they own; the index reads every row
	carriesOwner: true,
	// no `give`: parts are data, so an afora.json reads them from the package
	events: (entity: FormulaEntity) => {
		const event = (name: string): EventDefinition => eventOf(name, entity);
		return {
			onCreate: event("retrievableCreated"),
			onUpdate: event("retrievableUpdated"),
			onDelete: event("retrievableDeleted"),
			onRestore: event("retrievableRestored"),
		};
	},
	useCases: {
		reindex: {
			plugin: reindex,
			options: indexOptions,
			access: { public: true },
		},
		// who may call it is for the resource to say
		rebuild: { plugin: rebuild, options: indexOptions },
	},
	subscriptions: {
		indexOnCreated: onEvent("retrievableCreated"),
		indexOnUpdated: onEvent("retrievableUpdated"),
		indexOnDeleted: onEvent("retrievableDeleted"),
		indexOnRestored: onEvent("retrievableRestored"),
	},
});

const catalog = formulaCatalogOf(retrievable);

// promote when: retrieval over entities has been used by an application for one minor
export const RagFormulas: typeof catalog & {
	readonly useCasePlugins: { readonly retrieve: typeof retrieve };
} = Object.freeze({
	...catalog,
	// no formula gives it a use case: an afora.json names it as a generic one
	useCasePlugins: Object.freeze({ ...catalog.useCasePlugins, retrieve }),
});

// promote when: retrieval over entities has been used by an application for one minor
// promote when: retrieval over entities has been used by an application for one minor
export {
	type RetrieveFilters,
	type RetrieverMaker,
	type RetrieverOptions,
	retrievable,
	retrievalSearch,
	retrieve,
	retrieverOf,
};

/**
 * The same formula as data, for the `--formulas` flag of codegen: what the
 * `"afora"` field of the package.json holds.
 */
// promote when: retrieval over entities has been used by an application for one minor
export const formulas = formulaEntriesOf(RagFormulas, {
	module: "@afora/rag/domain",
	export: "RagFormulas",
}).map((entry) => ({
	...entry,
	// what no formula gives a use case of
	useCasePlugins: [
		...(entry.useCasePlugins ?? []),
		{
			name: retrieve.name,
			version: retrieve.version,
			description: retrieve.description as string,
			actions: ["findById"],
		},
	],
}));

/** The service builders of the package, for the `services` of an `afora.json`. */
// promote when: retrieval over entities has been used by an application for one minor
export const services = [
	{
		name: "retrievalSearch",
		module: "@afora/rag/domain",
		export: "retrievalSearch",
		description: "Who calls, for retrieve: name the service retrieval.",
	},
];
