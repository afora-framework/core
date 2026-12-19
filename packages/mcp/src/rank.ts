import type { Card } from "./cards";

/**
 * Which cards answer a need, by the words of their id and `keywords` and a
 * list of synonyms. No model and no Node API, so the same need gives the same
 * cards wherever it runs.
 */

/** `s` off a plural, so that `seats` and `seat` are one word. */
const singular = (word: string): string =>
	/(?:ss|us|is|as)$/.test(word) || word.length < 4
		? word
		: word.replace(/ies$/, "y").replace(/s$/, "");

/**
 * The stem the forms of a verb share, so that `created` and `create`,
 * `expiration` and `expired`, `deletion` and `delete` are one word. One that
 * would be left with no vowel or under three letters is not cut (`string`).
 */
const stem = (word: string): string => {
	for (const ending of ["ation", "ing", "ion", "ed", "e"]) {
		const left = word.slice(0, -ending.length);
		if (word.endsWith(ending) && left.length > 2 && /[aeiouy]/.test(left)) {
			return left;
		}
	}
	return word;
};

/** The words of a text, in order: lower case, `camelCase` split, each as its stem. */
export function wordsOf(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter((word) => word !== "")
		.map((word) => stem(singular(word)));
}

const setOf = (text: string): ReadonlySet<string> => new Set(wordsOf(text));

/** Words that say nothing about the subject of a need. */
const STOP = setOf(`
	a about add afora all allow also an and any are as at avoid be been before between but by call can code could declare define do does each
	example for from get give given has have how i if in instead into is it its json let like make makes me must my no not of on only or
	our out over prevent read require return run see should show so some someone spec such than that the their them then there they thing this to two up us used using want
	way we what when where which who whose will with without would write you your
`);

/** Words of any spec: they count for little beside another, and alone only when a keyword is that word. */
const WEAK = setOf(`
	api case check data entity field find id input integer key kind many message name number object property query route store string text type use user value
`);

/**
 * What a need may say -> what the keywords of the cards say. A key is the
 * words of a phrase, as `wordsOf` gives them; a need that has the phrase has
 * the words of the value too.
 */
const SYNONYMS: Readonly<Record<string, string>> = {
	"afora hono": "hono sink",
	admin: "access scopes",
	"already exist": "duplicate taken",
	"at least": "min minimum",
	"can only see": "only their",
	authorisation: "access scopes",
	authorization: "access scopes",
	balance: "count guard",
	"belong to": "relation",
	bound: "min max limit",
	compound: "composite",
	concurrency: "concurrent",
	confirm: "ensure",
	credential: "credentials",
	"current user": "caller owner",
	"entity conflict": "409 conflict status",
	fk: "foreign key",
	"full capacity": "count guard",
	"is full": "capacity limit",
	"invalid credential": "credentials login 401",
	length: "min max limit",
	"log in": "login",
	"logged in": "authenticated access",
	mongo: "database provider",
	mysql: "database provider",
	nested: "nested entity relation",
	optimistic: "concurrent",
	overselling: "oversell sold out",
	overbook: "oversell sold out",
	oversold: "oversell sold out",
	paginate: "pagination",
	paging: "pagination",
	"password policy": "strong password",
	permission: "access scopes",
	"plain password": "password",
	positive: "min minimum",
	"race condition": "race",
	recursive: "relation",
	"register account": "register",
	restrict: "access",
	role: "scopes",
	"roll back": "transaction atomic",
	rollback: "transaction atomic",
	seat: "seats capacity",
	"sign in": "login",
	signin: "login",
	"sold out": "count guard",
	sqlite3: "sqlite",
	subject: "caller owner",
	"token expire in": "login token",
	"token secret": "login token",
	"token subject": "login token",
	"token version from": "login token",
	transactional: "transaction",
	unauthorized: "unauthenticated",
	undo: "restore undelete",
	"weak password": "strong password",
};

/**
 * Subjects the pages may cover and no card does, each with words a card has
 * for something else (an email is a unique key, a message an error). A need
 * with every word of one gets no card.
 */
const NOT_COVERED = [
	"send email",
	"reset email",
	"translate",
	"migration",
	"search",
].map(wordsOf);

/** Whether `phrase` is in `words`, its words side by side. */
const holds = (words: readonly string[], phrase: readonly string[]): boolean =>
	phrase.length > 0 &&
	words.some((_, at) => phrase.every((word, by) => words[at + by] === word));

/** Whether two lists have the same words, in any order. */
const same = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((word) => b.includes(word));

interface Entry<Item> {
	readonly item: Item;
	/** Each keyword, and the id, as words. */
	readonly phrases: readonly (readonly string[])[];
	/**
	 * How much the card is about a word, up to 1: the words of the id, then
	 * those of the keywords, the first ones more. A word that is a part of a
	 * keyword counts for less than one that is the whole of it.
	 */
	readonly words: ReadonlyMap<string, number>;
}

/** The cards ready to be ranked: built once, read by each need. */
export interface CardIndex<Item> {
	readonly entries: readonly Entry<Item>[];
	/** How much a word tells the cards apart: the fewer have it, the more. */
	readonly weights: ReadonlyMap<string, number>;
}

export function cardIndexOf<Item extends Pick<Card, "id" | "keywords">>(
	cards: readonly Item[],
): CardIndex<Item> {
	const entries = cards.map((item) => {
		const keywords = item.keywords.map(wordsOf);
		const words = new Map<string, number>();
		for (const word of wordsOf(item.id)) words.set(word, 1);
		for (const [at, phrase] of keywords.entries()) {
			const strength =
				(1 - (0.3 * at) / keywords.length) / Math.sqrt(phrase.length);
			for (const word of phrase) {
				words.set(word, Math.max(words.get(word) ?? 0, strength));
			}
		}
		const phrases = [wordsOf(item.id), ...keywords].filter(
			(phrase) => phrase.length > 0,
		);
		return { item, phrases, words };
	});
	const counts = new Map<string, number>();
	for (const { words } of entries) {
		for (const word of words.keys())
			counts.set(word, (counts.get(word) ?? 0) + 1);
	}
	return {
		entries,
		weights: new Map(
			[...counts].map(([word, count]) => [
				word,
				Math.log2(1 + entries.length / count) *
					// An HTTP status names its subject whatever is said around it.
					(WEAK.has(word) ? 0.3 : /^[2-5]\d\d$/.test(word) ? 2 : 1),
			]),
		),
	};
}

export interface Ranked<Item> {
	readonly item: Item;
	readonly score: number;
}

/** The weight of a word no card has: it is about something else, or about nothing. */
const UNKNOWN = 3.6;
/** The share of a need, by weight, that a card must have for it to be an answer. */
const COVERED = 0.5;
/** How close to the first a second card must be to come with it. */
const CLOSE = 0.75;

const SYNONYM_PHRASES = Object.entries(SYNONYMS).map(
	([phrase, words]) => [wordsOf(phrase), wordsOf(words)] as const,
);

/** The synonyms a need calls for; a phrase inside a longer one it also has is not one of them. */
function synonymsIn(said: readonly string[]) {
	const held = SYNONYM_PHRASES.filter(([phrase]) => holds(said, phrase));
	return held.filter(
		([phrase]) =>
			!held.some(
				([other]) => other.length > phrase.length && holds(other, phrase),
			),
	);
}

/**
 * The one or two cards that answer `need`, best first; none when no card has
 * enough of its words. `known` are words that name what the project is about
 * (its declarations): one a card does not have counts for nothing.
 */
export function rankCards<Item>(
	index: CardIndex<Item>,
	need: string,
	known: ReadonlySet<string> = new Set(),
): Ranked<Item>[] {
	const said = wordsOf(need);
	if (NOT_COVERED.some((subject) => subject.every((w) => said.includes(w)))) {
		return [];
	}
	const synonyms = synonymsIn(said);
	const explained = new Set(synonyms.flatMap(([phrase]) => phrase));
	const meant = new Set(synonyms.flatMap(([, words]) => words));
	const asked = [...new Set(said)].filter(
		(word) => !STOP.has(word) && (word.length > 1 || /\d/.test(word)),
	);
	// The words that say the most, to compare with a whole keyword.
	const strong = asked.filter((word) => !WEAK.has(word));
	const core = [strong, asked, said].find((list) => list.length > 0) ?? [];
	const onlyWeak = core.every((word) => STOP.has(word) || WEAK.has(word));
	const ranked: Ranked<Item>[] = [];
	for (const { item, phrases, words } of index.entries) {
		let total = 0;
		let found = 0;
		for (const word of asked) {
			const strength = words.get(word);
			if (strength !== undefined) {
				const weight = index.weights.get(word) ?? 0;
				total += weight;
				found += weight * strength;
			} else if (!explained.has(word) && !known.has(word)) {
				total += index.weights.get(word) ?? (WEAK.has(word) ? 1 : UNKNOWN);
			}
		}
		for (const word of meant) {
			found += (index.weights.get(word) ?? 0) * (words.get(word) ?? 0);
		}
		// The need is one of its keywords, whole: an earlier one counts for more.
		const at = phrases.findIndex(
			(phrase) => same(phrase, core) || same(phrase, said),
		);
		const exact = at < 0 ? 0 : 1 - (0.5 * at) / phrases.length;
		if (onlyWeak && exact === 0) continue;
		// A phrase of the card said as it is tells more than its words apart.
		const longest = Math.max(
			0,
			...phrases
				.filter(
					(phrase) =>
						holds(said, phrase) &&
						(phrase.some((word) => !STOP.has(word) && !WEAK.has(word)) ||
							phrase.every((word) => STOP.has(word))),
				)
				.map((phrase) => phrase.length),
		);
		const score = found + (longest > 1 ? longest * 1.5 : 0) + exact;
		if (score === 0 || score < total * COVERED) continue;
		ranked.push({ item, score });
	}
	ranked.sort((a, b) => b.score - a.score);
	const best = ranked[0]?.score ?? 0;
	return ranked.slice(0, 2).filter(({ score }) => score >= best * CLOSE);
}
