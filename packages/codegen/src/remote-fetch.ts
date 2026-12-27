/**
 * The only path by which `afora-codegen` reads something from the network:
 * the contracts document of a deployed afora application (`remotes` of
 * afora.json, `client --from <url>`). What it reads is text, parsed as JSON
 * by the caller and validated as a spec: nothing here loads, compiles or
 * runs it. A test reads this file to keep it so.
 */

/** The most bytes a document may have, unless the command says otherwise. */
export const DEFAULT_MAX_BYTES = 1_000_000;
/** The most milliseconds the whole answer may take, unless the command says otherwise. */
export const DEFAULT_TIMEOUT = 30_000;
/** The most redirects followed, each to the same origin. */
const MAX_REDIRECTS = 5;

/** A scheme at the start of a reference (`https:`, `file:`, `javascript:`); one letter is a drive. */
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]+:/;

/** Whether `reference` names a URL (any scheme) rather than a file. */
export const isUrlReference = (reference: string): boolean =>
	SCHEME.test(reference);

/** Whether `hostname` (as `URL` gives it) is the machine itself. */
function isLoopback(hostname: string): boolean {
	if (hostname === "localhost" || hostname === "[::1]") return true;
	const parts = hostname.split(".");
	return (
		parts.length === 4 &&
		parts[0] === "127" &&
		parts.every(
			(part) =>
				part.length > 0 &&
				part.length <= 3 &&
				[...part].every((char) => char >= "0" && char <= "9") &&
				Number(part) <= 255,
		)
	);
}

/**
 * Why `reference` is not a URL a document may be read from, or a remote
 * called at: only `https:`, and `http:` to the machine itself (for tests and
 * local development). `undefined` when it is one.
 */
export function urlProblem(reference: string): string | undefined {
	let url: URL;
	try {
		url = new URL(reference);
	} catch {
		return `"${reference}" is not a URL.`;
	}
	if (url.username !== "" || url.password !== "") {
		return `"${url.origin}" holds credentials in the URL: name the environment variable that holds them in "headers".`;
	}
	if (url.protocol === "https:") return undefined;
	if (url.protocol === "http:") {
		return isLoopback(url.hostname)
			? undefined
			: `http: is only read from the machine itself (localhost, 127.0.0.1, [::1]), not ${url.hostname}: use https:.`;
	}
	return `${url.protocol} URLs are not read: only https: (and http: to the machine itself).`;
}

/** What `fetchDocument` gives: the text, or why there is none. */
export type FetchedText =
	| { readonly text: string }
	| { readonly reason: string };

/** How `fetchDocument` reads. */
export interface FetchDocumentOptions {
	/** The most bytes of the body. */
	readonly maxBytes: number;
	/** The most milliseconds for the answer and its body, redirects included. */
	readonly timeout: number;
	/** The flag that changes each limit, which a reason names. */
	readonly flags?: { readonly maxBytes: string; readonly timeout: string };
}

/**
 * The text at `url`, read as data: only `https:` (or `http:` to the
 * machine itself), at most `maxBytes` bytes, within `timeout` milliseconds,
 * following a redirect only to the same origin. Never throws: a refusal is
 * a `reason`.
 */
export async function fetchDocument(
	url: string,
	options: FetchDocumentOptions,
): Promise<FetchedText> {
	const { maxBytes, timeout } = options;
	const flags = options.flags ?? {
		maxBytes: "--max-bytes",
		timeout: "--timeout",
	};
	const problem = urlProblem(url);
	if (problem !== undefined) return { reason: problem };
	const signal = AbortSignal.timeout(timeout);
	const failed = (error: unknown): FetchedText => ({
		reason: signal.aborted
			? `${url} did not answer in ${timeout} ms (${flags.timeout}).`
			: `${url} could not be fetched: ${error instanceof Error ? error.message : String(error)}`,
	});
	const origin = new URL(url).origin;
	let current = url;
	let response: Response;
	for (let hops = 0; ; hops++) {
		try {
			const init: RequestInit & { readonly decompress: false } = {
				headers: {
					accept: "application/json",
					// `maxBytes` counts what arrives: nothing is to be inflated.
					"accept-encoding": "identity",
				},
				redirect: "manual",
				signal,
				// Bun inflates an encoded answer before it can be counted, unless
				// told not to; Node does not know the option.
				decompress: false,
			};
			response = await fetch(current, init);
		} catch (error) {
			return failed(error);
		}
		if (response.status < 300 || response.status > 399) break;
		await response.body?.cancel().catch(() => {});
		const location = response.headers.get("location");
		if (location === null) {
			return { reason: `${current} answered ${response.status}.` };
		}
		let next: URL;
		try {
			next = new URL(location, current);
		} catch {
			return { reason: `${current} redirects to "${location}", not a URL.` };
		}
		if (next.origin !== origin) {
			return {
				reason: `${current} redirects to another origin (${next.protocol}//${next.host}): only a redirect to ${origin} is followed.`,
			};
		}
		if (hops >= MAX_REDIRECTS) {
			return { reason: `${url} redirects more than ${MAX_REDIRECTS} times.` };
		}
		current = next.href;
	}
	if (!response.ok) {
		await response.body?.cancel().catch(() => {});
		return { reason: `${current} answered ${response.status}.` };
	}
	const encoding = response.headers.get("content-encoding")?.trim();
	if (encoding && encoding.toLowerCase() !== "identity") {
		await response.body?.cancel().catch(() => {});
		return {
			reason: `${url} answered with an encoded body, though it was asked for one that is not (accept-encoding: identity).`,
		};
	}
	const tooLarge = {
		reason: `${url} answered more than ${maxBytes} bytes (${flags.maxBytes}).`,
	};
	const declared = Number(response.headers.get("content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) {
		await response.body?.cancel().catch(() => {});
		return tooLarge;
	}
	const chunks: Uint8Array[] = [];
	let size = 0;
	if (response.body) {
		const reader = response.body.getReader();
		try {
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > maxBytes) {
					await reader.cancel().catch(() => {});
					return tooLarge;
				}
				chunks.push(value);
			}
		} catch (error) {
			return failed(error);
		}
	}
	const bytes = new Uint8Array(size);
	let at = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, at);
		at += chunk.byteLength;
	}
	return { text: new TextDecoder().decode(bytes) };
}
