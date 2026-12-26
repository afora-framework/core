import type { IdValue } from "../../entity/types/id.interface";
import type { RepositoryQuery } from "./query.interface";
import type { EntityIdOf, EntityInstanceOf } from "./repository.interface";

/**
 * The language of the texts an index searches, for a store that knows its
 * words: Postgres finds a word by its stem, and leaves out those too common to
 * tell texts apart. SQLite and the memory compare the words as they are
 * written, whatever it says.
 *
 * @experimental
 */
export type SearchLanguage =
	| "arabic"
	| "armenian"
	| "basque"
	| "catalan"
	| "danish"
	| "dutch"
	| "english"
	| "finnish"
	| "french"
	| "german"
	| "greek"
	| "hindi"
	| "hungarian"
	| "indonesian"
	| "irish"
	| "italian"
	| "lithuanian"
	| "nepali"
	| "norwegian"
	| "portuguese"
	| "romanian"
	| "russian"
	| "serbian"
	| "spanish"
	| "swedish"
	| "tamil"
	| "turkish"
	| "yiddish";

/**
 * What a provider with `capabilities.search` is asked for in `findMany` and
 * `count`: the rows that hold every one of `words` in some of `keys`, those
 * that answer best first and ties by id. The words are folded and hold letters
 * and digits alone.
 *
 * @experimental
 */
export interface ProviderSearch {
	readonly keys: readonly string[];
	readonly words: readonly string[];
	readonly language?: SearchLanguage;
}

/** The query of `search`: that of `findPage`, but for the order, which is how well each entity answers. @experimental */
export interface RepositorySearchQuery<Entity = unknown>
	extends Omit<RepositoryQuery<Entity>, "orderBy"> {
	/** Gives the `excerpts` of the entities of the page. */
	readonly excerpts?: boolean;
}

/**
 * The part of a text around the first word searched for, as it is stored: plain
 * text, which a page still has to escape, never HTML.
 *
 * @experimental
 */
export interface RepositoryExcerpt<Id = IdValue> {
	/** The id of the entity. */
	readonly id: Id;
	/** The key that holds the text. */
	readonly key: string;
	readonly text: string;
	/** Where the words found are in `text`: from `start` up to `end`, as `text.slice(start, end)` takes them. */
	readonly marks: {
		readonly start: number;
		readonly end: number;
	}[];
}

/** A page of the entities a search finds, those that answer it best first. @experimental */
export interface RepositorySearchPage<Entity> {
	readonly items: EntityInstanceOf<Entity>[];
	readonly total: number;
	readonly limit: number;
	readonly offset: number;
	/** With `excerpts: true`, one for each key of an entity of the page that holds a word searched for as it is written. */
	readonly excerpts: RepositoryExcerpt<EntityIdOf<Entity>>[];
}

/**
 * `search`: the entities that hold every word of a text in the keys of the
 * index with `search`, those that answer it best first. It reads what
 * `findPage` would: `where`, the tenant, soft deletion and expiry apply. Any
 * text up to 200 characters is one to search for; one without a letter or a
 * digit finds nothing.
 *
 * @throws {@link InvalidRepositoryQuery} for a longer text, and while the store has rows it cannot search yet
 * @experimental
 */
export interface RepositorySearch<Entity = unknown> {
	search(
		text: string,
		query?: RepositorySearchQuery<Entity>,
	): Promise<RepositorySearchPage<Entity>>;
}
