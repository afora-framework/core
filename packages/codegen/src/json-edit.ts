/**
 * Sets one value of a JSON file of the user. Parsing and printing it again
 * would lose what JSON.parse does not keep (a key that is there twice, a
 * number above 2^53, the layout, the line breaks), so the file is edited as
 * text: what is not set keeps its bytes.
 */

/** Why a text cannot be edited, for the person who reads the refusal. */
export class JsonRefusal extends Error {}

/** One `"key": value` of an object, by its offsets in the text. */
interface Member {
	readonly key: string;
	/** Where its key starts. */
	readonly at: number;
	/** Its value is `text.slice(from, to)`. */
	readonly from: number;
	readonly to: number;
}

const isSpace = (char: string | undefined) =>
	char === " " || char === "\t" || char === "\n" || char === "\r";

function skipSpaces(text: string, at: number): number {
	let i = at;
	while (isSpace(text[i])) i++;
	return i;
}

/** The end of the string that starts at `at`. */
function endOfString(text: string, at: number): number {
	let i = at + 1;
	while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
	return i + 1;
}

/** The end of the value that starts at `at`, in a text that is valid JSON. */
function endOfValue(text: string, at: number): number {
	let depth = 0;
	for (let i = at; i < text.length; ) {
		const char = text[i] as string;
		if (char === '"') {
			i = endOfString(text, i);
			if (depth === 0) return i;
			continue;
		}
		if (char === "{" || char === "[") depth++;
		else if (char === "}" || char === "]") {
			// The end of what holds a number or a word.
			if (depth === 0) return i;
			if (--depth === 0) return i + 1;
		} else if (depth === 0 && (char === "," || isSpace(char))) return i;
		i++;
	}
	return text.length;
}

/** The members of the object that starts at `at`, and where its `}` is. */
function membersOf(
	text: string,
	at: number,
): { readonly members: Member[]; readonly end: number } {
	const members: Member[] = [];
	let i = skipSpaces(text, at + 1);
	while (text[i] !== "}") {
		const key = i;
		i = endOfString(text, key);
		const name = JSON.parse(text.slice(key, i)) as string;
		const from = skipSpaces(text, skipSpaces(text, i) + 1);
		const to = endOfValue(text, from);
		members.push({ key: name, at: key, from, to });
		i = skipSpaces(text, to);
		if (text[i] === ",") i = skipSpaces(text, i + 1);
	}
	return { members, end: i };
}

/** The object at the end of `path` as far as it goes, and what is left of `path` in it. */
function find(text: string, path: readonly string[]) {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch {
		throw new JsonRefusal("is not valid JSON; fix it, then run init again");
	}
	if (typeof json !== "object" || json === null || Array.isArray(json)) {
		throw new JsonRefusal("is not a JSON object");
	}
	let at = skipSpaces(text, 0);
	for (let depth = 0; ; depth++) {
		const object = membersOf(text, at);
		const named = object.members.filter(({ key }) => key === path[depth]);
		const name = path.slice(0, depth + 1).join(".");
		if (named.length > 1) {
			throw new JsonRefusal(
				`"${name}" is there twice; fix it, then run init again`,
			);
		}
		const member = named[0];
		if (!member || depth === path.length - 1) {
			return { at, ...object, member, rest: path.slice(depth) };
		}
		if (text[member.from] !== "{") {
			throw new JsonRefusal(`"${name}" is not an object`);
		}
		at = member.from;
	}
}

/** The value at `path`; `undefined` when it is not there. Throws a `JsonRefusal`. */
export function jsonValue(text: string, path: readonly string[]): unknown {
	const { member, rest } = find(text, path);
	return member && rest.length === 1
		? JSON.parse(text.slice(member.from, member.to))
		: undefined;
}

/** The spaces `text` has between `at` and the start of its line. */
const indentAt = (text: string, at: number) =>
	/^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1, at))?.[0] ?? "";

/**
 * `text` with `value` at `path`, the objects that lead to it added when they
 * are not there, in the indentation and the line breaks it has. Throws a
 * `JsonRefusal`.
 */
export function withJsonValue(
	text: string,
	path: readonly string[],
	value: unknown,
): string {
	const { at, members, end, member, rest } = find(text, path);
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	const unit = /\n([ \t]+)\S/.exec(text)?.[1] ?? "\t";
	const last = members.at(-1);
	// A file of one line stays one, unless it is empty.
	const root = text.trim();
	const oneLine = !root.includes("\n") && !/^\{\s*\}$/.test(root);
	const inline =
		oneLine || (last !== undefined && !text.slice(at, last.at).includes("\n"));
	const space = inline && !text.includes('": ') ? "" : " ";
	const print = (what: unknown, indent: string) =>
		inline
			? JSON.stringify(what)
			: JSON.stringify(what, null, unit).replaceAll("\n", `${eol}${indent}`);

	if (member) {
		const indent = indentAt(text, member.at);
		return `${text.slice(0, member.from)}${print(value, indent)}${text.slice(member.to)}`;
	}
	const [key = "", ...under] = rest;
	const nested = under.reduceRight<unknown>(
		(inner, name) => ({ [name]: inner }),
		value,
	);
	const pair = (indent: string) =>
		`${JSON.stringify(key)}:${space}${print(nested, indent)}`;
	if (!last) {
		const outer = indentAt(text, at);
		const body = inline
			? pair("")
			: `${eol}${outer}${unit}${pair(outer + unit)}${eol}${outer}`;
		return `${text.slice(0, at + 1)}${body}${text.slice(end)}`;
	}
	// After the last one, with what is before its key: a new line, or a space.
	const before = /\s*$/.exec(text.slice(0, last.at))?.[0] ?? "";
	const gap = inline
		? members.length > 1
			? before
			: space
		: `${eol}${indentAt(text, last.at)}`;
	return `${text.slice(0, last.to)},${gap}${pair(indentAt(text, last.at))}${text.slice(last.to)}`;
}
