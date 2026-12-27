/** What stands for a value that was removed. */
const REMOVED = "[removed]";
/** The shortest part of a path that is removed on its own: `in` or `hooks` would take words of the answer. */
const PART = 6;
/** The shortest value of a query that is removed on its own: `1` would take the digits of an error. */
const VALUE = 4;

function decoded(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

const escaped = (text: string): string =>
	text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** `text` in each way an answer may write it: as it is, decoded, encoded, and in JSON. */
function formsOf(text: string): string[] {
	const forms = [text, decoded(text), decoded(text.replaceAll("+", " "))];
	return [
		...forms,
		...forms.map(encodeURIComponent),
		...forms.map((form) => JSON.stringify(form).slice(1, -1)),
		...forms.map((form) =>
			JSON.stringify(form).slice(1, -1).replaceAll("/", "\\/"),
		),
	];
}

/** What of `url` may be a token: all but its protocol and host. */
function partsOf(url: URL): string[] {
	const parts = url.pathname
		.split("/")
		.filter((part) => decoded(part).length >= PART);
	const query = url.search
		.slice(1)
		.split("&")
		.map((pair) => {
			const at = pair.indexOf("=");
			// A key with no value may be the token itself.
			return at < 0 || at === pair.length - 1 ? pair : pair.slice(at + 1);
		})
		.filter((value) => decoded(value).length >= VALUE);
	return [url.pathname, url.search, url.hash, ...parts, ...query];
}

/**
 * `text`, which the receiver of a webhook answered, without the path and the
 * query of `url` and without `secrets`. `cut` says that `text` stops before the
 * answer does: the start of one of them, at its end, goes too.
 *
 * `text` is searched once, as it was given: what stands for a value is not
 * searched, so the result grows with `text` alone.
 */
export function withoutSecrets(
	text: string,
	url: URL,
	secrets: readonly string[],
	cut: boolean,
): string {
	const forms = [
		...new Set([...partsOf(url), ...secrets].flatMap(formsOf)),
	].filter((form) => form !== "" && form !== "/" && form !== "\\/");
	if (forms.length === 0) return text;
	// The longest first, for each place to give the longest that starts there.
	forms.sort((a, b) => b.length - a.length);
	// A character cut in half.
	const given = cut ? text.replace(/\uFFFD+$/, "") : text;
	const end = cut ? startOfRest(given, forms) : given.length;

	// Looks ahead, so that values that overlap are all found, and go as one.
	const search = new RegExp(`(?=(${forms.map(escaped).join("|")}))`, "gi");
	let left = "";
	/** Up to where `given` was kept or removed. */
	let done = 0;
	for (const { index, 1: form = "" } of given.matchAll(search)) {
		if (index >= end) break;
		if (index > done || left === "") {
			left += given.slice(done, index) + REMOVED;
		}
		done = Math.max(done, index + form.length);
	}
	return left + given.slice(done, end);
}

/** Where the end of `text` is the start of one of `forms`, or its length. */
function startOfRest(text: string, forms: readonly string[]): number {
	const end = text.toLowerCase();
	let longest = 0;
	for (const form of forms) {
		const start = form.toLowerCase();
		for (
			let size = Math.min(start.length, end.length);
			size > longest;
			size--
		) {
			if (end.endsWith(start.slice(0, size))) longest = size;
		}
	}
	return text.length - longest;
}
