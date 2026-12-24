import type { FieldType } from "./types";

/**
 * The words the rules of the compiler read: those of HTTP, of English plurals
 * and of what any API keeps (a title, an email, a stock). No word here belongs
 * to one domain: a name that is in no table is a question, not a guess.
 */

const IRREGULAR: Readonly<Record<string, string>> = {
	people: "person",
	children: "child",
	men: "man",
	women: "woman",
	indices: "index",
	statuses: "status",
};

/** `events` is `event`, `categories` is `category`, `addresses` is `address`. */
export function singular(word: string): string {
	const last = /[A-Z]?[a-z0-9]*$/.exec(word)?.[0] ?? word;
	const start = word.slice(0, word.length - last.length);
	const irregular = IRREGULAR[last.toLowerCase()];
	if (irregular !== undefined) {
		return start + (/^[A-Z]/.test(last) ? capitalize(irregular) : irregular);
	}
	if (/ies$/i.test(word) && word.length > 4) return `${word.slice(0, -3)}y`;
	if (/(ss|sh|ch|x|zz)es$/i.test(word)) return word.slice(0, -2);
	if (/s$/i.test(word) && !/(ss|us|is)$/i.test(word)) return word.slice(0, -1);
	return word;
}

/** The plural a repository is named by. */
export function plural(word: string): string {
	if (/[^aeiou]y$/i.test(word)) return `${word.slice(0, -1)}ies`;
	if (/(?:l|ea|oa)f$|ife$/i.test(word)) return word.replace(/fe?$/i, "ves");
	return /(s|sh|ch|x|z)$/i.test(word) ? `${word}es` : `${word}s`;
}

export const capitalize = (word: string): string =>
	word.charAt(0).toUpperCase() + word.slice(1);

/** `order-items`, `order_items` and `orderItems` are `OrderItems`. */
export const pascal = (word: string): string =>
	word
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map(capitalize)
		.join("");

export const camel = (word: string): string => {
	const name = pascal(word);
	return name.charAt(0).toLowerCase() + name.slice(1);
};

/** The words a contract writes a type with, and the property each is. */
const TYPE_WORDS: Readonly<Record<string, string>> = {
	string: "text",
	text: "text",
	str: "text",
	integer: "integer",
	int: "integer",
	"whole number": "integer",
	number: "number",
	float: "number",
	decimal: "number",
	boolean: "boolean",
	bool: "boolean",
	date: "date",
	datetime: "dateTime",
	"date-time": "dateTime",
	timestamp: "dateTime",
	iso: "dateTime",
	uuid: "id",
	id: "id",
	email: "email",
	url: "url",
	uri: "url",
	slug: "slug",
	phone: "phone",
	password: "password",
};

export const typeWord = (word: string): string | undefined =>
	Object.hasOwn(TYPE_WORDS, word.toLowerCase())
		? TYPE_WORDS[word.toLowerCase()]
		: undefined;

/** A key whose value is a number of things, with the least it can be. */
const COUNTS: readonly (readonly [RegExp, number])[] = [
	[/(^|[a-z])(capacity|limit|quantity|qty)$/i, 1],
	[/^max[A-Z_]/, 1],
	[/(^|[a-z])(stock|count)$/i, 0],
];

/** What a key says of its type, by its name; `undefined` when it says nothing. */
const NAMES: readonly (readonly [RegExp, string])[] = [
	[/e-?mail$/i, "email"],
	[/(^|[a-z_])slug$/i, "slug"],
	[/(^|[a-z_])(phone|phoneNumber)$/i, "phone"],
	[/(^|[a-z_])(url|uri|website)$/i, "url"],
	[/[a-z](At|_at)$/, "dateTime"],
	[/^date$|[a-z](Date|_date)$/, "date"],
	[/^(is|has|can)(_|[A-Z])/, "boolean"],
	[
		/(^|[a-z_])(name|title|subject|headline|label|description|summary|text|body|content|notes?|comment|message|bio|reason|address|city|country)$/i,
		"text",
	],
];

/** The least a count can be when `name` is one, else `undefined`. */
export const leastOf = (name: string): number | undefined =>
	COUNTS.find(([pattern]) => pattern.test(name))?.[1];

export function typeByName(name: string): FieldType | undefined {
	const least = leastOf(name);
	if (least !== undefined) return { base: "integer", min: least };
	const base = NAMES.find(([pattern]) => pattern.test(name))?.[1];
	return base === undefined ? undefined : { base };
}

/**
 * A key that holds a secret or a document number, which a response may have to
 * leave out. It goes by the name alone: a secret under another name is for
 * whoever reads the entities to see.
 */
const SECRET =
	/(password|passwd|passphrase|passcode|pass_?code|secret|token|credential|api_?key|private_?key|access_?key|encryption_?key|(^|_)pwd|Pwd|(^|_)pin$|Pin$|(^|_)otp$|Otp$|(access|door|join|pin|security|gate|entry|lock|alarm|unlock|invite|invitation|recovery|backup|verification|activation|reset|safe|key|otp|totp|mfa|2fa|auth)_?code|(otp|totp|mfa|2fa)_?(seed|secret)|(signing|hmac|master|session|encryption|decryption|secret|shared)_?key|combination$|cvv|cvc|card_?(number|no)$|account_?(number|no)$|(tax|vat|passport|licen[cs]e|national|social_?security|insurance|identity|document)_?(id|number|no)$|(^|_)(ssn|iban|cpf|cnpj|nif)$|Ssn$|Iban$)/i;
export const isSecretName = (name: string): boolean =>
	SECRET.test(name.replace(/([a-z0-9])([A-Z])/g, "$1_$2")) ||
	// `passWord`, `pass_word` and `pass-word` are a password too.
	SECRET.test(name.replace(/[_-]/g, "").toLowerCase());

/** A key that reaches a person. */
export const isPersonalName = (name: string): boolean =>
	/(e-?mail|phone|address|birth_?(date|day))$/i.test(name);

/** An error that says a number of things is reached. */
export const saysLimit = (text: string): boolean =>
	/\b(sold[ -]out|out of stock|full|capacity|limit|quota|exceed\w*|too many|at most|maximum|max|no \w+( \w+)? (left|available|remain\w*))\b/i.test(
		text,
	);

/** An error that says there is one already. */
export const saysTaken = (text: string): boolean =>
	/\b(taken|already|exists?|duplicated?|in use|not unique|twice|used)\b/i.test(
		text,
	);

// What the text of an error is about. A rule takes a text only when every word
// of it is one of the rule, a name the contract has or a word that says nothing
// on its own: what a text says besides is another rule, and a question.

/** Words that say nothing on their own. No negation is one of them. */
const PLAIN: ReadonlySet<string> = new Set(
	"a an the is are was were be been being of for this that these those to on in at it its with by from and or as if when there any has have had does do did which given".split(
		" ",
	),
);

/** The words of each rule. */
const ABOUT = {
	missing:
		/^(no|not|such|found|exists?|unknown|missing|doesn|t|invalid|wrong|id|none|nothing|absent)$/,
	owner:
		/^(no|not|such|found|exists?|unknown|missing|doesn|t|another|others?|someone|somebody|else|s|belongs?|belonging|owns?|owned|owner|owners|callers?|theirs|yours?|their|only|forbidden|allowed|who|created|creator|authori[sz]ed)$/,
	limit:
		/^(sold|out|stock|full|fully|booked|capacity|limit|reached|quota|exceed\w*|too|many|most|maximum|max|left|available|remain\w*|no|more|places?|spots?|already)$/,
	taken:
		/^(taken|already|exists?|existing|duplicated?|duplicates?|use|used|unique|twice|registered|one|another|same|conflict|not)$/,
	holds:
		/^(still|contains?|containing|having|not|empty|use|used|referenced|remain\w*|exists?|attached|linked|left|under|inside|one|them)$/,
	state:
		/^(already|not|no|longer|only|while|unless|until|must|can|cannot|may|still|yet|state|status|wrong|invalid|once|twice|current|currently|conflict)$/,
	invalid:
		/^(invalid|malformed|missing|validation|body|fields?|keys?|input|request|bad|wrong|required|failed|fails|errors?|payload|json|unknown|extra|undeclared|types?|incorrect|not|valid|values?|format|data)$/,
	signedOut:
		/^(no|not|missing|invalid|expired|malformed|unauthenticated|authenticat\w*|authori[sz]\w*|unauthori[sz]ed|login|log|logged|sign|signed|unknown|wrong|bad|incorrect|credentials?|bearer|header|valid|without|tokens?|sessions?|password|email|required|jwt|absent|account|user)$/,
	server: /^(internal|server|unexpected|errors?|failure|something|went|wrong)$/,
} as const;

const wordsOf = (text: string): string[] =>
	text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.toLowerCase()
		.match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether a text says nothing but what the rule is about. An empty one says nothing else. */
export function onlyAbout(
	text: string,
	rule: keyof typeof ABOUT,
	names: readonly string[] = [],
): boolean {
	const known = new Set(
		names
			.flatMap(wordsOf)
			.flatMap((word) => [word, singular(word), plural(word)]),
	);
	return wordsOf(text).every(
		(word) => PLAIN.has(word) || ABOUT[rule].test(word) || known.has(word),
	);
}

/** A refusal that says whose something is, or only that the caller is refused. */
export const saysOwner = (text: string): boolean =>
	/\b(another|others?|else|owns?|owned|owners?|belongs?|belonging|theirs|yours?|creator|created)\b/i.test(
		text,
	);

/** The rules a text gives in one: `sold out or already registered` is two. */
export const rulesIn = (text: string): string[] =>
	text
		.split(/\s*(?:[;,/]|\bor\b|\band\b)\s*/i)
		.filter((part) => wordsOf(part).length > 0);

/** Whether `text` names the key: `buyerEmail` as `buyer email`, or by its last word. */
export function mentions(text: string, key: string): boolean {
	const words = key
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/_/g, " ")
		.toLowerCase();
	const last = words.split(" ").at(-1) ?? words;
	const said = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ")} `;
	return (
		said.includes(` ${words} `) ||
		said.includes(` ${key.toLowerCase()} `) ||
		(last.length > 2 && said.includes(` ${last} `))
	);
}

/** The state a verb leads to: `return` to `returned`, `pay` to `paid`; `undefined` unless one state fits. */
export function stateOf(
	verb: string,
	states: readonly string[],
): string | undefined {
	const said = verb.toLowerCase();
	const stem = said.length > 2 ? said.replace(/[ey]$/, "") : said;
	const found = states.filter((state) => state.toLowerCase().startsWith(stem));
	return found.length === 1 ? found[0] : undefined;
}
