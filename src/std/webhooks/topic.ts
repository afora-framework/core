const PLACEHOLDER = /\{[^{}]*\}/;

/**
 * Whether `topic` is one of `pattern`, segment by segment between slashes:
 * `*` and a placeholder such as `{id}` take any text in their segment.
 */
export function matchesTopic(pattern: string, topic: string): boolean {
	const wanted = pattern.split("/");
	const given = topic.split("/");
	return (
		wanted.length === given.length &&
		wanted.every((segment, index) =>
			matchesSegment(segment, given[index] as string),
		)
	);
}

function matchesSegment(pattern: string, text: string): boolean {
	if (pattern === "*") return text !== "";
	const parts = pattern.split(PLACEHOLDER);
	if (parts.length === 1) return pattern === text;
	// The fixed parts in order, with some text in the place of each placeholder.
	const last = parts.pop() as string;
	const [first = "", ...middle] = parts;
	if (!text.startsWith(first)) return false;
	let at = first.length;
	for (const part of middle) {
		const found = text.indexOf(part, at + 1);
		if (found === -1) return false;
		at = found + part.length;
	}
	return text.length > at + last.length && text.endsWith(last);
}
