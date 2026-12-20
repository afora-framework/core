import {
	type ContractError,
	type ContractField,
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
	errors: 8,
} as const;

/** Names every object has: never a key of a declaration. */
const PROTOTYPE_NAMES: ReadonlySet<string> = new Set([
	"prototype",
	...Object.getOwnPropertyNames(Object.prototype),
]);

/** Free text of the contract as it may be quoted: one short line, with no quote of its own. */
export const quoted = (text: string): string =>
	`“${text
		.replace(/[^\p{L}\p{N} .,;:'()/%&+-]+/gu, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 80)}”`;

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

/** The bounds written after a type: `>= 1`, `<= 5`, `1-5`, `1..5`, `min 1`. */
function boundsOf(text: string): { min?: number; max?: number } {
	const range = /(?:^|\s|\()(-?\d+)\s*(?:\.\.|-|–|to)\s*(-?\d+)/.exec(text);
	if (range) return { min: Number(range[1]), max: Number(range[2]) };
	const min = /(?:>=|≥|\bmin(?:imum)?|\bat least)\s*:?\s*(-?\d+)/i.exec(text);
	const max = /(?:<=|≤|\bmax(?:imum)?|\bat most)\s*:?\s*(-?\d+)/i.exec(text);
	return {
		...(min ? { min: Number(min[1]) } : {}),
		...(max ? { max: Number(max[1]) } : {}),
	};
}

type Typed = Pick<ContractField, "list" | "optional" | "type" | "value">;

/** What is written after the colon of a key. */
function typeOf(written: string, depth: number): Typed {
	const at = written.search(/(?<![<>=])=(?!=)/);
	const text = at < 0 ? written : written.slice(0, at);
	const given = at < 0 ? undefined : written.slice(at + 1);
	const value = given === undefined ? {} : { value: literalOf(given) };
	const bare = text.trim();
	if (/^[[{]/.test(bare)) {
		const [held = bare] = bracketed(bare) ?? [];
		const inner = bare.startsWith("[") ? held.slice(1, -1).trim() : held;
		const list =
			bare.startsWith("[") || /^\s*\[\]/.test(bare.slice(held.length));
		const type: Typed = inner.startsWith("{")
			? {
					list: false,
					optional: false,
					type: { fields: fieldsOf(inner, depth + 1) },
				}
			: typeOf(inner, depth);
		return { ...type, list, ...value };
	}
	const many = /^([A-Za-z][\w -]*)\[\](.*)$/.exec(bare);
	if (many)
		return { ...typeOf(`${many[1]}${many[2]}`, depth), list: true, ...value };
	const words = cut(bare, "|").map(unquoted);
	const optional = words.includes("null") || /\?$|\boptional\b/.test(bare);
	const kinds = words.filter((word) => word !== "null");
	const plain = { list: false, optional, ...value };
	if (kinds.length > 1) {
		return kinds.every((kind) => /^[A-Za-z0-9][\w-]*$/.test(kind))
			? { ...plain, type: { enum: [...new Set(kinds)] } }
			: plain;
	}
	const [word = ""] = kinds;
	if (/^-?\d+$/.test(word)) return { ...plain, type: { base: "integer" } };
	if (/^(true|false)$/.test(word)) {
		return { ...plain, type: { base: "boolean" } };
	}
	const bounds = boundsOf(word);
	const bounded = Object.keys(bounds).length > 0;
	const name = word
		.replace(/\?$/, "")
		.split(/\s*(?:[<>≤≥(,]|\bmin|\bmax|\bat (?:least|most)|\boptional|\d)/)[0]
		?.trim();
	const base = name ? typeWord(name) : bounded ? "integer" : undefined;
	if (base === undefined) return plain;
	const numeric = base === "integer" || base === "number";
	return { ...plain, type: { base, ...(numeric ? bounds : {}) } };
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
		fields.set(name, {
			name,
			...typed,
			list: typed.list || many,
			optional: typed.optional || key.endsWith("?"),
		});
	}
	return [...fields.values()];
}

/** The body or the answer `text` holds: `{ ... }`, `[event]` or one name; `undefined` for neither. */
function shapeOf(text: string): ContractShape | undefined {
	const at = text.search(/[[{]/);
	if (at >= 0) {
		const [held = ""] = bracketed(text.slice(at)) ?? [];
		if (text[at] === "{") {
			return { fields: fieldsOf(text.slice(at), 1), list: false };
		}
		const inner = held.slice(1, -1).trim();
		return inner.startsWith("{")
			? { fields: fieldsOf(inner, 1), list: true }
			: { fields: [], list: true, name: nameOf(unquoted(inner), "an answer") };
	}
	const word = /^(?:the |an? )?([A-Za-z]\w*)$/.exec(text.trim())?.[1];
	return word === undefined || /^(none|empty|nothing|no)$/i.test(word)
		? undefined
		: { fields: [], list: false, name: nameOf(word, "an answer") };
}

// ------------------------------------------------------------------- routes

const METHOD = /\b(GET|POST|PUT|PATCH|DELETE)\b/i;
const NONE = /^(|no|none|public|anyone|anonymous|open|-+|—|–|n\/a|✗|x|false)$/i;
const CALLER =
	/^(yes|y|token|bearer|bearer token|jwt|required|authenticated|auth|user|signed[ -]in|✓|✔|true|any)$/i;

/** Who a route asks for, by the word in its token column. */
function tokenOf(text: string): ContractToken {
	const word = text.replace(/[`*]/g, "").trim();
	if (NONE.test(word)) return { kind: "none" };
	if (CALLER.test(word)) return { kind: "caller" };
	if (/^owner( only)?$/i.test(word)) return { kind: "owner" };
	const scopes = /^scopes?[: ]+(.+)$/i.exec(word)?.[1]?.split(/[ ,]+/);
	if (scopes?.every((scope) => /^[A-Za-z][\w:.-]{0,63}$/.test(scope))) {
		return { kind: "scopes", scopes };
	}
	return { kind: "other", word: word.slice(0, 80) };
}

/** The path and the keys of its query; `undefined` when it is no path. */
function pathOf(
	text: string,
): Pick<ContractRoute, "path" | "query"> | undefined {
	const [path = "", query = ""] = text.replace(/[.,;]$/, "").split("?");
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
	const keys = query
		.split(/[&,]/)
		.map((part) => part.split("=")[0]?.replace(/[^\w]/g, "") ?? "")
		.filter(Boolean)
		.map((key) => nameOf(key, "a query parameter"));
	return { path: read, query: keys };
}

/** The statuses `text` lists with what it says of each. One in "(or 403)" is another way to answer the one before. */
function errorsOf(text: string): ContractError[] {
	const plain = text
		.replace(/`/g, "")
		.replace(/\(?\bor (?:an? )?[45]\d\d\)?/gi, "");
	const found = [...plain.matchAll(/\b([45]\d\d)\b[:\s-]*/g)];
	return found.slice(0, CONTRACT_LIMITS.errors).map((match, index) => ({
		status: Number(match[1]),
		text: plain
			.slice(match.index + match[0].length, found[index + 1]?.index)
			.replace(/[\s,;|]+$/, "")
			.slice(0, 200),
	}));
}

/** A route from its parts; `undefined` when the method or the path is none. */
function routeOf(parts: {
	readonly route: string;
	readonly token: string;
	readonly body: string;
	readonly success: string;
	readonly errors: string;
}): ContractRoute | undefined {
	const route = parts.route.replace(/[`*]/g, "").trim();
	const method = METHOD.exec(route)?.[1]?.toLowerCase();
	const at = route.indexOf("/");
	const path =
		at < 0 ? undefined : pathOf(route.slice(at).split(/\s/)[0] ?? "");
	if (method === undefined || path === undefined) return undefined;
	const success = parts.success.replace(/`/g, "").trim();
	const status = /\b(2\d\d)\b/.exec(success)?.[1];
	const answer = shapeOf(success.replace(/\b2\d\d\b/, "").trim());
	const body = shapeOf(parts.body.replace(/`/g, "").trim());
	return {
		method: method as ContractRoute["method"],
		...path,
		token: tokenOf(parts.token),
		...(body === undefined ? {} : { body }),
		status: Number(status ?? (method === "post" ? 201 : 200)),
		...(answer === undefined ? {} : { answer }),
		errors: errorsOf(parts.errors),
	};
}

// -------------------------------------------------------------------- lines

const COLUMNS = {
	route: /^(route|path|endpoint|url|uri|request line|operation)s?$/i,
	method: /^(method|verb)$/i,
	token: /^(token|auth|authentication|authorization|access|who)$/i,
	body: /^(body|input|request|request body|payload)$/i,
	success: /^(success|response|returns?|output|result|answer)s?$/i,
	errors: /^(business )?(error|failure|problem)s?$/i,
} as const;
type Column = keyof typeof COLUMNS;

const cellsOf = (line: string): string[] =>
	line
		.trim()
		.replace(/^\||\|$/g, "")
		.split(/(?<!\\)\|/)
		.map((cell) => cell.replaceAll("\\|", "|").trim());

/** What each column of a table of routes holds; `undefined` for another table. */
function columnsOf(header: string): (Column | undefined)[] | undefined {
	const columns = cellsOf(header).map((cell) => {
		const name = cell.replace(/[`*]/g, "").trim();
		return (Object.keys(COLUMNS) as Column[]).find((key) =>
			COLUMNS[key].test(name),
		);
	});
	return columns.includes("route") ? columns : undefined;
}

/** A route written on one line: `POST /books token { title } -> 201 { book } | 409 the title is taken`. */
function routeOfLine(line: string): ContractRoute | undefined {
	const [request = "", ...answers] = line.split(/\s*(?:->|=>|→)\s*/);
	const head = /^\S+\s+\S+/.exec(request)?.[0] ?? "";
	const rest = request.slice(head.length).trim();
	const at = rest.search(/[[{]/);
	const [success = "", ...errors] = cut(answers.join(" "), "|");
	const only = /^[45]\d\d/.test(success);
	return routeOf({
		route: head,
		token: at < 0 ? rest : rest.slice(0, at).trim(),
		body: at < 0 ? "" : rest.slice(at),
		success: only ? "" : success,
		errors: (only ? [success, ...errors] : errors).join(" | "),
	});
}

const ENTITY = /^([A-Z][A-Za-z0-9]*)\s*:?\s*(\{.*)$/;
const ROUTE_LINE = /^(GET|POST|PUT|PATCH|DELETE)\s+\//i;

/**
 * Reads a contract: the Markdown table of a brief as it is (its other text is
 * left out), or a line per route. Throws `InvalidContract` for one past the
 * limits, or with a name no declaration can take.
 */
export function readContract(contract: string): HttpContract {
	if (contract.length > CONTRACT_LIMITS.chars) {
		throw new InvalidContract(
			`The contract has ${contract.length} characters; at most ${CONTRACT_LIMITS.chars} are read. Send the table of routes alone.`,
		);
	}
	const routes: ContractRoute[] = [];
	const entities = new Map<string, readonly ContractField[]>();
	const unread: string[] = [];
	let prose = false;
	let columns: (Column | undefined)[] | undefined;
	const add = (route: ContractRoute | undefined, line: string): void => {
		if (route === undefined) unread.push(line);
		else routes.push(route);
		if (routes.length + unread.length > CONTRACT_LIMITS.routes) {
			throw new InvalidContract(
				`The contract has more than ${CONTRACT_LIMITS.routes} routes: send it in parts.`,
			);
		}
	};
	const lines = contract.split(/\r?\n/);
	for (const [index, raw] of lines.entries()) {
		const line = raw.trim();
		if (line.startsWith("|")) {
			if (/^\|?[\s:|-]+\|?$/.test(line)) continue;
			if (/^\|?[\s:|-]+$/.test(lines[index + 1]?.trim() || "x")) {
				columns = columnsOf(line);
				prose ||= columns === undefined;
				continue;
			}
			if (columns === undefined) continue;
			const cells = cellsOf(line);
			const cell = (column: Column): string =>
				cells[columns?.indexOf(column) ?? -1] ?? "";
			add(
				routeOf({
					route: `${cell("method")} ${cell("route")}`,
					token: cell("token"),
					body: cell("body"),
					success: cell("success"),
					errors: cell("errors"),
				}),
				line,
			);
			continue;
		}
		columns = undefined;
		const plain = line.replace(/^(?:[-*]|\d+\.)\s+/, "").replace(/`/g, "");
		const entity = ENTITY.exec(plain);
		if (ROUTE_LINE.test(plain)) add(routeOfLine(plain), plain);
		else if (entity) {
			entities.set(
				nameOf(entity[1] as string, "an entity"),
				fieldsOf(entity[2] as string, 1),
			);
			if (entities.size > CONTRACT_LIMITS.entities) {
				throw new InvalidContract(
					`The contract declares more than ${CONTRACT_LIMITS.entities} entities.`,
				);
			}
		} else if (plain !== "") prose = true;
	}
	return { routes, entities, unread, prose };
}
