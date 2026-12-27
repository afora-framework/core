import type { BlueprintField } from "../blueprint/types/blueprint.interface";
import { recordNameOf } from "../record/name";
import { orderKindOf } from "./conditions";
import { InvalidRepositoryQuery } from "./exceptions";
import { foldText } from "./fold";
import type { RepositoryIndex } from "./types/query.interface";
import type {
	AnyRepositoryEntity,
	RepositoryData,
} from "./types/repository.interface";
import type {
	ProviderSearch,
	RepositoryExcerpt,
	SearchLanguage,
} from "./types/search.interface";

/*
 * Full-text search: what a word is, the same for every store, and the search
 * of the stores that have none of their own. Every provider keeps and looks for
 * the words `searchWordsOf` gives, so nothing a caller types is read as the
 * syntax of an engine: a word holds letters and digits alone.
 */

/** The languages an index can declare: those Postgres has a configuration for. */
export const SEARCH_LANGUAGES: readonly SearchLanguage[] = Object.freeze([
	"arabic",
	"armenian",
	"basque",
	"catalan",
	"danish",
	"dutch",
	"english",
	"finnish",
	"french",
	"german",
	"greek",
	"hindi",
	"hungarian",
	"indonesian",
	"irish",
	"italian",
	"lithuanian",
	"nepali",
	"norwegian",
	"portuguese",
	"romanian",
	"russian",
	"serbian",
	"spanish",
	"swedish",
	"tamil",
	"turkish",
	"yiddish",
]);

/** The most characters a text to search for has, those of a text in a `where`. */
export const MAX_SEARCH = 200;

/** The most keys an index searches. */
const MAX_KEYS = 8;

/** The characters of words kept of one row, shared by the keys: what fits the `tsvector` of Postgres, whatever the letters. */
const KEPT_CHARACTERS = 160_000;

/** The characters of a word that are compared: the rest of a longer one is left out. */
const WORD_CHARACTERS = 64;

const WORD = /[\p{L}\p{M}\p{Nd}]+/gu;

/** `word`, folded, less what is over the characters compared. */
const cutWord = (word: string): string =>
	word.length <= WORD_CHARACTERS
		? word
		: Array.from(word).slice(0, WORD_CHARACTERS).join("");

/** The words of `text`, in order: its runs of letters and digits, folded as `foldText` does. */
function* foldedWordsOf(text: string): Generator<string> {
	for (const [word] of foldText(text).matchAll(WORD)) yield cutWord(word);
}

/**
 * The words of `value` a provider keeps to search it, separated by one space:
 * its runs of letters and digits, lower case and without accents. `keys` is how
 * many keys the index has, which share the room of a row. A value that is no
 * text has none.
 *
 * @experimental
 */
export function searchWordsOf(value: unknown, keys = 1): string {
	if (typeof value !== "string") return "";
	const room = Math.floor(KEPT_CHARACTERS / keys);
	const words: string[] = [];
	let length = 0;
	for (const word of foldedWordsOf(value)) {
		length += word.length + 1;
		if (length > room) break;
		words.push(word);
	}
	return words.join(" ");
}

const fail = (source: string, reason: string): never => {
	throw new InvalidRepositoryQuery({ source, details: { reason } });
};

/** The distinct words of the text a caller searches for; none when it holds no letter nor digit. */
export function askedWordsOf(source: string, text: unknown): readonly string[] {
	if (typeof text !== "string") {
		return fail(source, "Expected a text to search for.");
	}
	if (text.length > MAX_SEARCH) {
		return fail(
			source,
			`Expected a text to search for of at most ${MAX_SEARCH} characters.`,
		);
	}
	return [...new Set(foldedWordsOf(text))];
}

/** The index of `indexes` that a search reads, with its name, if one is declared. */
export function searchIndexOf(
	indexes: Readonly<Record<string, RepositoryIndex>> | undefined,
): (Omit<ProviderSearch, "words"> & { readonly index: string }) | undefined {
	for (const [index, { search, language }] of Object.entries(indexes ?? {})) {
		if (search === undefined) continue;
		return {
			index,
			keys: search,
			...(language === undefined ? {} : { language }),
		};
	}
	return undefined;
}

/**
 * The keys and the language of an index with `search`, checked against
 * `entity`: keys that hold a text and are not sensitive, as what is kept to
 * search a value tells the value. `refuse` gets why it is not taken.
 */
export function checkSearchIndex(
	entity: AnyRepositoryEntity,
	index: Readonly<Record<string, unknown>>,
	refuse: (reason: string) => never,
): Pick<RepositoryIndex, "search" | "language"> {
	const { search, language, where, orderBy, startsWith } = index;
	if (
		!Array.isArray(search) ||
		search.length === 0 ||
		!Array.isArray(where) ||
		where.length > 0 ||
		orderBy !== undefined ||
		startsWith !== undefined
	) {
		return refuse(
			'must be { where: [], search: [keys], language?: "english" }: a search takes any where, and its order is its own',
		);
	}
	if (search.length > MAX_KEYS) {
		refuse(`searches ${search.length} keys, and at most ${MAX_KEYS} are taken`);
	}
	const properties = entity.blueprint.properties as Readonly<
		Record<string, BlueprintField | undefined>
	>;
	const sensitive = entity.options.sensitive as readonly string[];
	const seen = new Set<string>();
	for (const key of search as readonly unknown[]) {
		if (typeof key !== "string" || !Object.hasOwn(properties, key)) {
			return refuse(
				`searches "${String(key)}", which is not a key of ${recordNameOf(entity)}`,
			);
		}
		if (seen.has(key)) refuse(`searches "${key}" twice`);
		if (sensitive.includes(key)) {
			refuse(`searches "${key}", which is sensitive and cannot be searched`);
		}
		if (orderKindOf(entity, key) !== "text") {
			refuse(`searches "${key}", which does not hold a text`);
		}
		seen.add(key);
	}
	if (
		language !== undefined &&
		!SEARCH_LANGUAGES.includes(language as SearchLanguage)
	) {
		refuse(
			`has the language "${String(language)}", which is none of ${SEARCH_LANGUAGES.join(", ")}`,
		);
	}
	return {
		search: Object.freeze([...seen]),
		...(language === undefined ? {} : { language: language as SearchLanguage }),
	};
}

/** The words of a row by how many times it holds each, and how many it has. */
interface Bag {
	/** The values it was read from: another one makes it stale. */
	readonly values: readonly unknown[];
	readonly counts: ReadonlyMap<string, number>;
	readonly total: number;
}

const bags = new WeakMap<RepositoryData, Map<string, Bag>>();

/** The words of the `keys` of `row`, read once for each value they hold. */
function bagOf(row: RepositoryData, keys: readonly string[]): Bag {
	const known = bags.get(row) ?? new Map<string, Bag>();
	bags.set(row, known);
	const id = JSON.stringify(keys);
	const found = known.get(id);
	if (found?.values.every((value, at) => value === row[keys[at] as string])) {
		return found;
	}
	const counts = new Map<string, number>();
	let total = 0;
	for (const key of keys) {
		const words = searchWordsOf(row[key], keys.length);
		for (const word of words === "" ? [] : words.split(" ")) {
			counts.set(word, (counts.get(word) ?? 0) + 1);
			total++;
		}
	}
	const bag = { values: keys.map((key) => row[key]), counts, total };
	known.set(id, bag);
	return bag;
}

/** Whether `row` holds every word of `search`. */
export function holdsWords(
	row: RepositoryData,
	{ keys, words }: ProviderSearch,
): boolean {
	const { counts } = bagOf(row, keys);
	return words.length > 0 && words.every((word) => counts.has(word));
}

/**
 * How well `row`, one that holds every word of `search`, answers it: more for
 * each time it holds one, the later times counting less, and less for a longer
 * row.
 */
export function rankOf(
	row: RepositoryData,
	{ keys, words }: ProviderSearch,
): number {
	const { counts, total } = bagOf(row, keys);
	let rank = 0;
	for (const word of words) {
		const times = counts.get(word) ?? 0;
		rank += times / (times + 0.5 + total / 100);
	}
	return rank;
}

/** The characters of an excerpt, and those of it before the first word found. */
const EXCERPT = 200;
const BEFORE = 60;

/**
 * The part of `text` around the first of `words` it holds, as plain text, with
 * where each of them is in it; `undefined` when it holds none. The first is
 * looked for among the words kept to search, `keys` being how many share the
 * room of a row, and the text is read up to the end of the excerpt alone.
 */
export function excerptOf(
	text: string,
	words: readonly string[],
	keys = 1,
): Pick<RepositoryExcerpt, "text" | "marks"> | undefined {
	const asked = new Set(words);
	const whole = text.length <= EXCERPT;
	let room = Math.floor(KEPT_CHARACTERS / keys);
	/** The words an excerpt could start at, then those from the first found on. */
	let found: { start: number; end: number; asked: boolean }[] = [];
	let first: { readonly start: number; readonly end: number } | undefined;
	let from = 0;
	for (const match of text.matchAll(WORD)) {
		const start = match.index;
		if (first !== undefined && !whole && start >= from + EXCERPT) break;
		const folded = cutWord(foldText(match[0]));
		const word = {
			start,
			end: start + match[0].length,
			asked: asked.has(folded),
		};
		found.push(word);
		if (first !== undefined) continue;
		room -= folded.length + 1;
		if (room < 0) return undefined;
		// It starts at a word, unless one is longer than the excerpt.
		found = found.filter((each) => each.start >= start - BEFORE);
		if (!word.asked) continue;
		first = word;
		if (!whole && start > BEFORE) from = (found[0] ?? word).start;
	}
	if (first === undefined) return undefined;
	let to = text.length;
	if (to > from + EXCERPT) {
		// It ends at a word, too.
		const last = found.findLast(({ end }) => end <= from + EXCERPT);
		to =
			last !== undefined && last.end >= first.end ? last.end : from + EXCERPT;
		// Not in the middle of a character of two units.
		if (/[\ud800-\udbff]/.test(text[to - 1] ?? "")) to--;
	}
	return {
		text: text.slice(from, to),
		marks: found
			.filter((word) => word.asked && word.start < to)
			.map(({ start, end }) => ({
				start: start - from,
				end: Math.min(end, to) - from,
			})),
	};
}

/** The excerpts of `items`: one for each of `keys` that holds one of `words` as it is written. */
export function excerptsOf(
	items: readonly unknown[],
	{ keys, words }: ProviderSearch,
): RepositoryExcerpt[] {
	return items.flatMap((item) => {
		const values = item as Readonly<Record<string, unknown>>;
		return keys.flatMap((key) => {
			const text = values[key];
			const excerpt =
				typeof text === "string"
					? excerptOf(text, words, keys.length)
					: undefined;
			return excerpt === undefined
				? []
				: [{ id: values.id as RepositoryExcerpt["id"], key, ...excerpt }];
		});
	});
}
