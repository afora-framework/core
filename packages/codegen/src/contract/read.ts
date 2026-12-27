import {
	type ContractError,
	type ContractField,
	type ContractNote,
	type ContractRoute,
	type ContractShape,
	type ContractToken,
	type HttpContract,
	InvalidContract,
} from "./types";
import { typeWord } from "./words";

/** What a contract may hold: it comes from outside, and is kept in memory. */
const CONTRACT_LIMITS = {
	chars: 20_000,
	routes: 60,
	entities: 40,
	fields: 40,
	name: 64,
	depth: 3,
	errors: 20,
} as const;

/** Names every object has: never a key of a declaration. */
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set([
	"prototype",
	...Object.getOwnPropertyNames(Object.prototype),
]);

/** The most of a text that is quoted; what is cut ends in an ellipsis. */
const QUOTED = 160;

/** Words of a guarantee: what a cut text says past the cut that a question cannot leave out. */
const GUARANTEE =
	/\b(admins?|administrators?|owners?|only|tenants?|roles?|permissions?|scopes?|forbidden|private|secrets?|never|must|staff|[45]\d\d)\b/i;

/** Free text of the contract as it may be quoted: one line, with no quote, tag or code of its own. A long one is cut, but keeps what it says of a guarantee. */
export function quoted(text: string): string {
	const plain = text
		.replace(/<=/g, "≤")
		.replace(/>=/g, "≥")
		.replace(/[<>](?!\s*\d)|[^\p{L}\p{N} .,;:'()/%&+=?!_{}[\]|$€≤≥<>-]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (plain.length <= QUOTED) return `“${plain}”`;
	// The sentences that reach past the cut, whole: those of a guarantee
	// first, then the others in order, up to as much again.
	const later: { text: string; start: number; end: number }[] = [];
	let at = 0;
	for (const text of plain.split(/(?<=[.,;!?])\s+/)) {
		const start = plain.indexOf(text, at);
		at = start + text.length;
		if (at > QUOTED) later.push({ text, start, end: at });
	}
	const kept = new Set<(typeof later)[number]>();
	let room = QUOTED;
	for (const sentence of [
		...later.filter(({ text }) => GUARANTEE.test(text)),
		...later.filter(({ text }) => !GUARANTEE.test(text)),
	]) {
		if (sentence.text.length > room) continue;
		kept.add(sentence);
		room -= sentence.text.length;
	}
	const shown = later.filter((sentence) => kept.has(sentence));
	const covered = shown.reduce(
		(sum, { start, end }) => sum + end - Math.max(start, QUOTED),
		0,
	);
	const cut = plain.length - QUOTED - covered;
	return `“${plain.slice(0, QUOTED)}…${shown.map(({ text }) => ` ${text}`).join("")}”${cut > 0 ? ` (cut: ${cut} more characters)` : ""}`;
}

/** Whether a text has nothing to read: a dash, a "none". */
const isBlank = (text: string): boolean =>
	!/[\p{L}\p{N}]/u.test(text) ||
	/^\W*(none|n\/a|empty|nothing|no)\W*$/i.test(text);

function nameOf(text: string, what: string): string {
	if (text.length > CONTRACT_LIMITS.name) {
		throw new InvalidContract(
			`A name of ${what} is longer than ${CONTRACT_LIMITS.name} characters.`,
		);
	}
	if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(text) || PROTOTYPE_NAMES.has(text)) {
		throw new InvalidContract(
			`${quoted(text)} cannot be a name of ${what}: use letters, digits and "_", starting with a letter, and no name every object has.`,
		);
	}
	return text;
}

// ------------------------------------------------------------------- shapes

const CLOSING: Readonly<Record<string, string>> = {
	"{": "}",
	"[": "]",
	"(": ")",
};

/** `text` cut at each of `marks` that is inside no bracket. */
function cut(text: string, marks: string): string[] {
	const parts: string[] = [];
	const open: string[] = [];
	let start = 0;
	for (let at = 0; at < text.length; at++) {
		const char = text[at] as string;
		const closing = CLOSING[char];
		if (closing !== undefined) open.push(closing);
		else if (char === open.at(-1)) open.pop();
		else if (open.length === 0 && marks.includes(char)) {
			parts.push(text.slice(start, at));
			start = at + 1;
		}
	}
	parts.push(text.slice(start));
	return parts.map((part) => part.trim());
}

/** The bracketed part `text` starts with, and what follows it; `undefined` when it does not close. */
function bracketed(text: string): [string, string] | undefined {
	const open: string[] = [];
	for (let at = 0; at < text.length; at++) {
		const closing = CLOSING[text[at] as string];
		if (closing !== undefined) open.push(closing);
		else if (text[at] === open.at(-1)) {
			open.pop();
			if (open.length === 0) return [text.slice(0, at + 1), text.slice(at + 1)];
		}
	}
	return undefined;
}

const unquoted = (text: string): string =>
	text.trim().replace(/^(["'])(.*)\1$/, "$2");

/** The value after `=`, as the JSON it is, else as text. */
function literalOf(text: string): string | number | boolean {
	const value = unquoted(text);
	if (value === "true" || value === "false") return value === "true";
	return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
}

type Bounds = { min?: number; max?: number };

/** The bounds written after a type (`>= 1`, `<= 5`, `1-5`, `1..5`, `min 1`), and the text without them. */
function boundsOf(text: string): [Bounds, string] {
	const range = /(?<![\w-])(-?\d+)\s*(?:\.\.|-|–|to)\s*(-?\d+)(?![\w-])/.exec(
		text,
	);
	if (range) {
		return [
			{ min: Number(range[1]), max: Number(range[2]) },
			text.replace(range[0], " "),
		];
	}
	const min = /(?:>=|≥|\bmin(?:imum)?\b|\bat least\b)\s*:?\s*(-?\d+)/i.exec(
		text,
	);
	const max = /(?:<=|≤|\bmax(?:imum)?\b|\bat most\b)\s*:?\s*(-?\d+)/i.exec(
		text,
	);
	return [
		{
			...(min ? { min: Number(min[1]) } : {}),
			...(max ? { max: Number(max[1]) } : {}),
		},
		text.replace(min?.[0] ?? "", " ").replace(max?.[0] ?? "", " "),
	];
}

type Typed = Pick<
	ContractField,
	"list" | "note" | "optional" | "type" | "value"
>;

/** What is left of the text of a type, when it says something. */
const noteOf = (text: string): { note?: string } => {
	const rest = text.replace(/\b(optional|required)\b/gi, " ").trim();
	return /[\p{L}\p{N}]/u.test(rest) ? { note: rest } : {};
};

const saysOptional = (text: string): boolean =>
	/\?\s*$|\boptional\b/i.test(text);

/** What is written after the colon of a key. */
function typeOf(written: string, depth: number): Typed {
	const at = written.search(/(?<![<>=])=(?!=)/);
	const text = at < 0 ? written : written.slice(0, at);
	const given = at < 0 ? undefined : written.slice(at + 1);
	const value = given === undefined ? {} : { value: literalOf(given) };
	const bare = text.trim();
	if (/^[[{]/.test(bare)) {
		const [held = bare, after = ""] = bracketed(bare) ?? [];
		const inner = bare.startsWith("[") ? held.slice(1, -1).trim() : held;
		const many = /^\s*\[\]/.exec(after)?.[0] ?? "";
		const type: Typed = inner.startsWith("{")
			? {
					list: false,
					optional: false,
					type: { fields: fieldsOf(inner, depth + 1) },
				}
			: typeOf(inner, depth);
		return {
			...type,
			list: bare.startsWith("[") || many !== "",
			optional: saysOptional(after),
			...noteOf(`${type.note ?? ""} ${after.slice(many.length)}`),
			...value,
		};
	}
	const many = /^([A-Za-z][\w -]*)\[\](.*)$/.exec(bare);
	if (many)
		return { ...typeOf(`${many[1]}${many[2]}`, depth), list: true, ...value };
	const words = cut(bare.replace(/\?$/, ""), "|").map(unquoted);
	const optional = words.includes("null") || saysOptional(bare);
	const kinds = words.filter((word) => word !== "null");
	const plain = { list: false, optional, ...value };
	if (kinds.length > 1) {
		return kinds.every((kind) => /^[A-Za-z0-9][\w-]{0,63}$/.test(kind))
			? { ...plain, type: { enum: [...new Set(kinds)] } }
			: { ...plain, ...noteOf(bare) };
	}
	const [word = ""] = kinds;
	// A value where a type goes is an example: its type is read, and it is told.
	if (/^-?\d+$/.test(word)) {
		return { ...plain, type: { base: "integer" }, note: word };
	}
	if (/^(true|false)$/.test(word)) {
		return { ...plain, type: { base: "boolean" }, note: word };
	}
	const [bounds, rest] = boundsOf(word);
	const bounded = Object.keys(bounds).length > 0;
	const name =
		/^\W*(whole number|date-time|[A-Za-z]+)(?![\w-])/i.exec(rest)?.[1] ?? "";
	const base =
		typeWord(name) ?? (bounded && !noteOf(rest).note ? "integer" : undefined);
	if (base === undefined) return { ...plain, ...noteOf(word) };
	const numeric = base === "integer" || base === "number";
	return {
		...plain,
		type: { base, ...(numeric ? bounds : {}) },
		...noteOf((numeric ? rest : word).replace(name, " ")),
	};
}

/** Refuses a default that is not one of the values of its key, or not of its type. */
function checkDefault(name: string, { type, value }: Typed): void {
	if (value === undefined || type === undefined) return;
	const fits =
		"enum" in type
			? type.enum.includes(String(value))
			: "base" in type
				? type.base === "integer"
					? Number.isInteger(value)
					: type.base === "number"
						? typeof value === "number"
						: type.base === "boolean"
							? typeof value === "boolean"
							: true
				: false;
	if (!fits) {
		throw new InvalidContract(
			`The default of ${name} is not one of its values, nor of its type: write one, as in "status: open|closed = open".`,
		);
	}
}

/** The keys between the braces `text` starts with. */
function fieldsOf(text: string, depth: number): ContractField[] {
	if (depth > CONTRACT_LIMITS.depth) {
		throw new InvalidContract(
			`An object is nested deeper than ${CONTRACT_LIMITS.depth}.`,
		);
	}
	const [held] = bracketed(text) ?? [];
	if (held === undefined) {
		throw new InvalidContract(`A "{" is not closed: ${quoted(text)}.`);
	}
	const parts = cut(held.slice(1, -1), ",;\n").filter(
		(part) => part !== "" && !/^(\.{3}|…)$/.test(part),
	);
	if (parts.length > CONTRACT_LIMITS.fields) {
		throw new InvalidContract(
			`An object has more than ${CONTRACT_LIMITS.fields} keys.`,
		);
	}
	const fields = new Map<string, ContractField>();
	for (const part of parts) {
		const [left = "", ...rest] = cut(part, ":");
		const defaulted = rest.length === 0 ? cut(left, "=") : [left];
		const key = unquoted(defaulted[0] ?? "");
		const many = key.replace(/\?$/, "").endsWith("[]");
		const name = nameOf(key.replace(/[?[\]]+$/, ""), "a field");
		if (fields.has(name)) {
			throw new InvalidContract(`An object has the key ${name} twice.`);
		}
		const typed: Typed =
			rest.length > 0
				? typeOf(rest.join(":"), depth)
				: {
						list: false,
						optional: false,
						...(defaulted[1] === undefined
							? {}
							: { value: literalOf(defaulted[1]) }),
					};
		checkDefault(name, typed);
		fields.set(name, {
			name,
			...typed,
			list: typed.list || many,
			optional: typed.optional || key.endsWith("?"),
		});
	}
	return [...fields.values()];
}

/** The body or the answer `text` holds, `{ ... }`, `[event]` or one name, and what it says besides. */
function shapeOf(text: string): [ContractShape | undefined, string] {
	const at = text.search(/[[{]/);
	if (at >= 0) {
		const [held, after = ""] = bracketed(text.slice(at)) ?? [];
		if (held === undefined) fieldsOf(text.slice(at), 1);
		const inner = (held ?? text.slice(at)).slice(1, -1).trim();
		const besides = `${text.slice(0, at)} ${after}`.trim();
		if (text[at] === "{") {
			return [{ fields: fieldsOf(held as string, 1), list: false }, besides];
		}
		return [
			inner.startsWith("{")
				? { fields: fieldsOf(inner, 1), list: true }
				: {
						fields: [],
						list: true,
						name: nameOf(unquoted(inner), "an answer"),
					},
			besides,
		];
	}
	if (/^\W*(no content|created|ok|accepted)\W*$/i.test(text)) {
		return [undefined, ""];
	}
	const word = /^(?:the |an? )?([A-Za-z]\w*)$/.exec(text.trim())?.[1];
	return word === undefined || isBlank(word)
		? [undefined, text]
		: [{ fields: [], list: false, name: nameOf(word, "an answer") }, ""];
}

// ------------------------------------------------------------------- routes

const METHODS = "(?:GET|POST|PUT|PATCH|DELETE)";
/** One or more methods, then a path, with its host when it has one. */
const REQUEST = new RegExp(
	`\\b(${METHODS}(?:\\s*(?:,|/|\\||&|\\band\\b|\\bor\\b)\\s*${METHODS})*)\\b[\\s:]+(https?://[^\\s/]+)?(/\\S*)`,
	"i",
);
/** A line with a method and a path, whatever is around them. */
const MENTION =
	/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b[\s:]+(?:https?:\/\/[^\s/]+)?(\/[\w{:<][^\s,;.)]*)/gi;

const NONE = /^(no|none|public|anyone|anonymous|open|n\/a|✗|false|no token)$/i;
const CALLER =
	/^(yes|y|token|bearer|bearer token|jwt|required|authenticated|auth|user|signed[ -]in|✓|✔|true)$/i;

/** Who a route asks for, by the word in its token column. */
function tokenOf(text: string): ContractToken {
	const word = text.trim();
	if (NONE.test(word)) return { kind: "none", said: true };
	if (CALLER.test(word)) return { kind: "caller" };
	if (!/[\p{L}\p{N}?*✓✗]/u.test(word)) return { kind: "none", said: false };
	if (/^owner( only)?$/i.test(word)) return { kind: "owner" };
	const scopes = /^scopes?[: ]+(.+)$/i.exec(word)?.[1]?.split(/[ ,]+/);
	if (scopes?.every((scope) => /^[A-Za-z][\w:.-]{0,63}$/.test(scope))) {
		return { kind: "scopes", scopes };
	}
	return { kind: "other", word };
}

/** The path and the keys of its query, with the values written of them; `undefined` when it is no path. */
function pathOf(
	text: string,
): (Pick<ContractRoute, "path" | "query"> & { besides: string }) | undefined {
	const [path = "", query = ""] = text.replace(/[.,;:]+$/, "").split("?");
	const segments = path.split("/").filter(Boolean);
	if (segments.length > 12) return undefined;
	const read = segments.map((segment) => {
		const param =
			/^\{([^{}]+)\}$/.exec(segment)?.[1] ??
			/^:(.+)$/.exec(segment)?.[1] ??
			/^<([^<>]+)>$/.exec(segment)?.[1];
		return param === undefined
			? { text: segment, param: false }
			: { text: nameOf(param, "a path parameter"), param: true };
	});
	if (
		read.some(
			({ text: segment }) =>
				segment.length > CONTRACT_LIMITS.name ||
				!/^[A-Za-z0-9][\w.~-]*$/.test(segment),
		)
	) {
		return undefined;
	}
	const pairs = query
		.replace(/[{}]/g, "")
		.split(/[&,]/)
		.map((part) => part.split("="))
		.filter(([key = ""]) => /\w/.test(key));
	return {
		path: read,
		query: pairs.map(([key = ""]) =>
			nameOf(key.replace(/[^\w]/g, ""), "a query parameter"),
		),
		besides: pairs
			.filter(([, value = ""]) => /\w/.test(value))
			.map(([key, value]) => `${key}=${value}`)
			.join(" "),
	};
}

/** A status that starts what an answer says: after another one, a separator or a shape. */
const STATUS =
	/(?:^|[|,;/()\]}·]|\b(?:or|and)\b|\b\d{3})\s*(?<status>[45]\d\d)(?!\w)/gi;

/** Where each status of `text` is, outside of the shapes. */
function statusesIn(
	text: string,
): { at: number; end: number; status: number }[] {
	const found: { at: number; end: number; status: number }[] = [];
	let depth = 0;
	let seen = 0;
	STATUS.lastIndex = 0;
	for (
		let match = STATUS.exec(text);
		match !== null;
		match = STATUS.exec(text)
	) {
		const end = match.index + match[0].length;
		const at = end - 3;
		for (; seen < at; seen++) {
			if ("{[".includes(text[seen] as string)) depth++;
			else if ("}]".includes(text[seen] as string)) depth--;
		}
		// The end of one may be the separator of the next.
		STATUS.lastIndex = at + 1;
		if (depth <= 0)
			found.push({ at, end, status: Number(text.slice(at, end)) });
	}
	return found;
}

/** The mark of a status allowed in place of the one before it; read lines hold no control character. */
const MARK = "\u0001";
const ALTERNATIVE = new RegExp(`${MARK}(\\d{3})${MARK}`);
const ALTERNATIVES = new RegExp(`${MARK}\\d{3}${MARK}`, "g");

/** The statuses `text` lists with what it says of each, and what it says before the first. */
function errorsOf(text: string): [ContractError[], string] {
	// One in "404 (or 403)" is another way to answer the one before.
	const plain = text.replace(
		/\(\s*or (?:an? )?([45]\d\d)\s*\)|\bor (?:an? )?([45]\d\d)\s*(?=$|[|,;])/gi,
		(_, one = "", other = "") => ` ${MARK}${one}${other}${MARK} `,
	);
	const found = statusesIn(plain);
	if (found.length > CONTRACT_LIMITS.errors) {
		throw new InvalidContract(
			`A route lists more than ${CONTRACT_LIMITS.errors} errors.`,
		);
	}
	const errors = found.map(({ end, status }, index): ContractError => {
		const said = plain.slice(end, found[index + 1]?.at);
		const or = ALTERNATIVE.exec(said)?.[1];
		return {
			status,
			text: trimmed(said.replace(ALTERNATIVES, " ")),
			...(or === undefined ? {} : { or: Number(or) }),
		};
	});
	return [errors, plain.slice(0, found[0]?.at).replaceAll(MARK, " ")];
}

const LEADING = new Set([..." ,;:|/)–—-"]);
const TRAILING = new Set([..." ,;|/(–—-"]);

/** A text without the marks and the words that only join it to what is next; linear in its length. */
function trimmed(text: string): string {
	const plain = text.replace(/\s+/g, " ");
	let start = 0;
	while (start < plain.length && LEADING.has(plain[start] as string)) start++;
	let end = plain.length;
	for (;;) {
		while (end > start && TRAILING.has(plain[end - 1] as string)) end--;
		const word = /(?:^|[^\p{L}\p{N}_])(or|and)$/iu.exec(
			plain.slice(Math.max(start, end - 4), end),
		);
		if (word === null || end - start === 0) break;
		end -= (word[1] as string).length;
	}
	return plain.slice(start, end);
}

/** The marks of Markdown around a text. */
const unmarked = (text: string): string => text.replace(/[`]|\*+/g, "").trim();

/** The routes of a row or of a line: one for each method; none when it has no method or no path. */
function routesOf(parts: {
	readonly route: string;
	readonly token: string;
	readonly body: string;
	readonly success: string;
	readonly errors: string;
	readonly besides?: string;
}): { readonly routes: ContractRoute[]; readonly host?: string } {
	const written = unmarked(parts.route);
	const match = REQUEST.exec(written);
	if (match === null) return { routes: [] };
	const [request, methods = "", host, address = ""] = match;
	const token = tokenOf(unmarked(parts.token));
	const routes = (methods.match(new RegExp(METHODS, "gi")) ?? []).flatMap(
		(method): ContractRoute[] => {
			const path = pathOf(address);
			if (path === undefined) return [];
			const success = parts.success.replace(/`/g, "").trim();
			const first = statusesIn(success)[0]?.at ?? success.length;
			const [errors, before] = errorsOf(
				[success.slice(first), parts.errors.replace(/`/g, "")]
					.filter((text) => text.trim() !== "")
					.join(" | "),
			);
			const given = success.slice(0, first);
			const status = /(?<![\w.])(2\d\d)(?!\w)/.exec(given)?.[1];
			const [answer, after] = shapeOf(
				trimmed(
					status === undefined
						? given
						: given.replace(
								new RegExp(`(?<![\\w.])${status}(?!\\w)`, "g"),
								" ",
							),
				),
			);
			const [body, around] = shapeOf(parts.body.replace(/`/g, "").trim());
			const notes = [
				written.replace(request, " "),
				path.besides,
				after,
				before,
				around,
				parts.besides ?? "",
			]
				.map(trimmed)
				.filter((text) => !isBlank(text))
				.map((text): ContractNote => ({ text }));
			return [
				{
					method: method.toLowerCase() as ContractRoute["method"],
					path: path.path,
					query: path.query,
					notes,
					token: { ...token },
					...(body === undefined ? {} : { body }),
					status: Number(status ?? (/^post$/i.test(method) ? 201 : 200)),
					...(answer === undefined ? {} : { answer }),
					errors,
				},
			];
		},
	);
	return { routes, ...(host === undefined ? {} : { host }) };
}

// -------------------------------------------------------------------- lines

const COLUMNS = {
	route: /^(route|path|endpoint|url|uri|request line|operation)s?$/i,
	method: /^((http )?(method|verb))$/i,
	token:
		/^((token|auth|authentication|authorization|access|who|bearer)( (required|needed|token|header))?|requires? (auth|token|a token))$/i,
	body: /^(body|input|request|request body|payload)$/i,
	success:
		/^(success|success response|response|returns?|output|result|answer)s?$/i,
	status: /^((http )?(status|status code|code))(es|s)?$/i,
	errors:
		/^((business )?(error|failure|problem))( (code|response|status))?(es|s)?$/i,
} as const;
type Column = keyof typeof COLUMNS;

const COLUMNS_READ =
	"Route (or Method and Path), Token, Body, Success, Status and Errors, in English";

const cellsOf = (line: string, columns?: number): string[] => {
	const row = line.trim().replace(/^\||(?<!\\)\|$/g, "");
	// A "|" inside braces is an option of a type, unless the row then has too few cells.
	const kept = cut(row.replaceAll("\\|", "\u0002"), "|");
	const cells =
		columns === undefined || kept.length === columns
			? kept
			: row.replaceAll("\\|", "\u0002").split("|");
	return cells.map((cell) => cell.replaceAll("\u0002", "|").trim());
};

/** What each column of a table holds: one that is read, or the name of one that is not. */
interface Columns {
	readonly names: readonly string[];
	readonly read: readonly (Column | undefined)[];
	/** Whether it is a table of routes. */
	readonly routes: boolean;
}

function columnsOf(header: string): Columns {
	const names = cellsOf(header).map((cell) =>
		unmarked(cell).replace(/\s*\?$/, ""),
	);
	const read = names.map((name) =>
		(Object.keys(COLUMNS) as Column[]).find((key) => COLUMNS[key].test(name)),
	);
	return { names, read, routes: read.includes("route") };
}

/** A route written on one line: `POST /books token { title } -> 201 { book } | 409 the title is taken`. */
function routesOfLine(line: string): ReturnType<typeof routesOf> {
	const [request = "", ...answers] = line.split(/\s*(?:->|=>|→)\s*/);
	const head = REQUEST.exec(request);
	const end = head === null ? 0 : head.index + head[0].length;
	const rest = request.slice(end);
	const at = rest.search(/[[{]/);
	const [held = "", after = ""] =
		at < 0 ? [] : (bracketed(rest.slice(at)) ?? [rest.slice(at)]);
	const said = `${at < 0 ? rest : rest.slice(0, at)} ${after}`.trim();
	// A sentence is no mark of a token: it is told as it is.
	const sentence = said.split(/\s+/).length > 3 && !/^scopes?\b/i.test(said);
	return routesOf({
		route: request.slice(0, end),
		token: sentence ? "" : said,
		body: held,
		success: answers.join(" "),
		errors: "",
		besides: sentence ? said : "",
	});
}

const ENTITY = /^([A-Z][A-Za-z0-9]*)\s*:?\s*(\{.*)$/;
const ROUTE_LINE = new RegExp(
	`^${METHODS}(?:\\s*(?:,|/|\\||&|and|or)\\s*${METHODS})*[\\s:]+(?:https?://|/)`,
	"i",
);

const OPENAPI =
	"This is an OpenAPI document, which is not read: send a line for each of its routes.";

const addressOf = (route: ContractRoute): string =>
	`${route.method} /${route.path.map(({ text, param }) => (param ? "{}" : text)).join("/")}`;

/**
 * Reads a contract: the Markdown table of a brief as it is, or a line per
 * route. What it does not read is in `unread`, in `columns` or in the notes of
 * a route, never left out in silence. Throws `InvalidContract` for one past
 * the limits, or with a name no declaration can take.
 */
export function readContract(contract: string): HttpContract {
	const none = { routes: [], entities: new Map(), columns: [], hosts: [] };
	if (
		/^\s*(?:\{[\s\S]{0,200}?"(?:openapi|swagger)"|(?:openapi|swagger)\s*:)/.test(
			contract,
		)
	) {
		return { ...none, unread: [{ why: OPENAPI, text: "" }], prose: false };
	}
	if (contract.length > CONTRACT_LIMITS.chars) {
		throw new InvalidContract(
			`The contract has ${contract.length} characters; at most ${CONTRACT_LIMITS.chars} are read. Send the table of routes alone.`,
		);
	}
	const routes: (ContractRoute & { notes: ContractNote[] })[] = [];
	const entities = new Map<string, readonly ContractField[]>();
	const unread: { why: string; text: string }[] = [];
	const columns: {
		name: string;
		cells: { route: ContractRoute; text: string }[];
	}[] = [];
	const hosts = new Set<string>();
	const mentions: string[] = [];
	const addresses = new Set<string>();
	let prose = false;
	let table: (Columns & { unknown: (typeof columns)[number][] }) | undefined;
	/** The routes that a line below them may still be about. */
	let about: { routes: typeof routes; heading: boolean } | undefined;
	const bound = (): void => {
		if (routes.length + unread.length > CONTRACT_LIMITS.routes) {
			throw new InvalidContract(
				`The contract has more than ${CONTRACT_LIMITS.routes} routes: send it in parts.`,
			);
		}
	};
	const skip = (why: string, text: string): void => {
		unread.push({ why, text });
		bound();
	};
	const add = (
		read: ReturnType<typeof routesOf>,
		line: string,
	): typeof routes => {
		if (read.routes.length === 0) skip("not read as a route", line);
		if (read.host) hosts.add(read.host);
		const added = read.routes.flatMap((route) => {
			const address = addressOf(route);
			if (addresses.has(address)) {
				skip("the route is there twice, and only the first was read", line);
				return [];
			}
			addresses.add(address);
			return [{ ...route, notes: [...route.notes] }];
		});
		routes.push(...added);
		bound();
		return added;
	};
	// What no text holds, the marks this reader uses among them, is a space.
	const lines = [...contract]
		.map((char) =>
			char === "\r"
				? ""
				: char < " " && char !== "\n" && char !== "\t"
					? " "
					: char,
		)
		.join("")
		.split("\n");
	for (const [index, raw] of lines.entries()) {
		const line = raw.trim();
		if (line.startsWith("|")) {
			about = undefined;
			if (/^\|?[\s:|-]+\|?$/.test(line)) continue;
			if (/^\|?[\s:|-]+$/.test(lines[index + 1]?.trim() || "x")) {
				const read = columnsOf(line);
				if (!read.routes) {
					table = undefined;
					skip(
						`a table was not read, as its columns are not ${COLUMNS_READ}`,
						line,
					);
					continue;
				}
				const unknown = read.names
					.filter((_, at) => read.read[at] === undefined)
					.map((name) => ({ name, cells: [] }));
				columns.push(...unknown);
				table = { ...read, unknown };
				continue;
			}
			if (table === undefined) {
				if ([...line.matchAll(MENTION)].length > 0) {
					skip("not read as a route", line);
				}
				continue;
			}
			const { read, names, unknown } = table;
			const cells = cellsOf(line, names.length);
			// Two columns may say the same thing, as Token and Access do.
			const cell = (column: Column): string =>
				cells.filter((_, at) => read[at] === column).join(" ");
			const added = add(
				routesOf({
					route: `${cell("method")} ${cell("route")}`,
					token: cell("token"),
					body: cell("body"),
					success: `${cell("success")} ${cell("status")}`,
					errors: cell("errors"),
					besides: cells.slice(names.length).join(" | "),
				}),
				line,
			);
			const others = cells.filter(
				(_, at) => at < names.length && read[at] === undefined,
			);
			for (const [at, text] of others.entries()) {
				if (isBlank(text)) continue;
				for (const route of added) unknown[at]?.cells.push({ route, text });
			}
			continue;
		}
		table = undefined;
		if (line === "" || line.startsWith("```")) {
			if (!about?.heading) about = undefined;
			continue;
		}
		const heading = /^#+\s/.test(line);
		const plain = unmarked(line.replace(/^(?:(?:[-*+>]|#+|\d+[.)])\s+)+/, ""));
		const entity = ENTITY.exec(plain);
		if (ROUTE_LINE.test(plain)) {
			const added = add(routesOfLine(plain), plain);
			about = { routes: added, heading: heading || /^\*\*/.test(line) };
		} else if (entity) {
			const name = nameOf(entity[1] as string, "an entity");
			if (entities.has(name)) {
				throw new InvalidContract(`The contract declares ${name} twice.`);
			}
			const [held, after = ""] = bracketed(entity[2] as string) ?? [];
			entities.set(name, fieldsOf(held ?? (entity[2] as string), 1));
			if (/[\p{L}\p{N}]/u.test(after)) {
				skip(`not read, after what ${name} holds`, after);
			}
			if (entities.size > CONTRACT_LIMITS.entities) {
				throw new InvalidContract(
					`The contract declares more than ${CONTRACT_LIMITS.entities} entities.`,
				);
			}
		} else if ([...plain.matchAll(MENTION)].length > 0) mentions.push(plain);
		else if (about && !heading) {
			for (const route of about.routes) route.notes.push({ text: plain });
		} else {
			about = undefined;
			prose = true;
		}
	}
	// A sentence about routes that were read is prose; about another, it may be a route.
	for (const line of mentions) {
		const known = [...line.matchAll(MENTION)].every(
			([, method = "", path = ""]) =>
				addresses.has(
					`${method.toLowerCase()} /${path
						.split("?")[0]
						?.split("/")
						.filter(Boolean)
						.map((segment) => (/^[{:<]/.test(segment) ? "{}" : segment))
						.join("/")}`,
				),
		);
		if (known) prose = true;
		else skip("not read as a route", line);
	}
	return { routes, entities, unread, columns, hosts: [...hosts], prose };
}
