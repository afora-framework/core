import { printed } from "@afora/codegen";

/** Marks a tool result as a text; not enumerable, so the result is otherwise the object it was. */
const TEXT = Symbol("afora.mcp.text");

/**
 * Declares a tool result to be a text, such as a page of the documentation,
 * with a few fields about it. The server sends it as Markdown with the
 * fields in front matter rather than as JSON, where every line break and
 * quote of the text is escaped.
 */
export function textResult<
	Result extends Readonly<Record<string, string>> & { readonly text: string },
>(result: Result): Result {
	return Object.defineProperty({ ...result }, TEXT, { value: true });
}

const isText = (
	result: unknown,
): result is Readonly<Record<string, string>> & { readonly text: string } =>
	typeof result === "object" && result !== null && TEXT in result;

/** Words that are a plain string in YAML, whatever reads them. */
const PLAIN = /^[A-Za-z][A-Za-z0-9/._-]*(?: [A-Za-z0-9/._-]+)*$/;
const KEYWORD = /^(?:true|false|null|yes|no|on|off|y|n)$/i;

/** `value` in front matter: as it is when it is plain words, else as a JSON string, which YAML reads too. */
const scalar = (value: string) =>
	PLAIN.test(value) && !KEYWORD.test(value) ? value : JSON.stringify(value);

/**
 * What a tool answers, as the text the client receives: a `textResult` as
 * front matter (a line per field) and then its text, unchanged; anything
 * else as JSON with no indentation, where a character that shows nothing, or
 * turns the text around, is its escape.
 */
export function renderResult(result: unknown): string {
	if (!isText(result)) return printed(JSON.stringify(result));
	const { text, ...fields } = result;
	const lines = Object.entries(fields).map(
		([key, value]) => `${key}: ${scalar(value)}\n`,
	);
	return `---\n${lines.join("")}---\n${text}`;
}
