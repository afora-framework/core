/**
 * `value` as `fetch` sends it at the end of a header, without the white space
 * after it, or `undefined` when `fetch` would refuse it: a line break or a NUL
 * inside, or a character above U+00FF. The error of `fetch` may quote it.
 */
export function headerValueOf(value: string): string | undefined {
	const refused = (code: number) =>
		code === 0 || code === 0x0a || code === 0x0d || code > 0xff;
	const isSpace = (code: number) =>
		code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
	let end = value.length;
	while (end > 0 && isSpace(value.charCodeAt(end - 1))) end--;
	for (let index = 0; index < end; index++) {
		if (refused(value.charCodeAt(index))) return undefined;
	}
	return value.slice(0, end);
}
