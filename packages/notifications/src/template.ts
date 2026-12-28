/** A piece of a string template: literal text, or the path of a `{{key.path}}`. */
export type Piece = string | { readonly path: readonly string[] };

const PLACEHOLDER = /\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\}\}/g;

/**
 * The pieces of `template`; `undefined` when it has a `{{` or a `}}` that is
 * not a placeholder of one path, since a template has no logic.
 */
export function piecesOf(template: string): readonly Piece[] | undefined {
	const pieces = template.split(PLACEHOLDER);
	const made: Piece[] = [];
	for (const [index, piece] of pieces.entries()) {
		// `split` with a group gives text and paths in turn.
		if (index % 2 === 1) made.push({ path: piece.split(".") });
		else if (/\{\{|\}\}/.test(piece)) return undefined;
		else if (piece !== "") made.push(piece);
	}
	return made;
}

/** The text at `path` of `data`: empty when it is not there or is no scalar. */
function textAt(data: unknown, path: readonly string[]): string {
	let value = data;
	for (const key of path) {
		if (typeof value !== "object" || value === null) return "";
		if (!Object.hasOwn(value, key)) return "";
		value = (value as Record<string, unknown>)[key];
	}
	return typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
		? String(value)
		: "";
}

/** `template` with each placeholder replaced by the value of `data`, as `written`. */
export function fill(
	template: string,
	data: unknown,
	written: (value: string) => string = (value) => value,
): string {
	return (piecesOf(template) ?? [])
		.map((piece) =>
			typeof piece === "string" ? piece : written(textAt(data, piece.path)),
		)
		.join("");
}
