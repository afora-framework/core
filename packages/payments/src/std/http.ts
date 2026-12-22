import { PaymentGatewayFailed } from "../exceptions";

/** The `fetch` an adapter calls: the global one, or one the application passes. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * A request to a provider, and its body as JSON (or `undefined`). `timeout`
 * limits the whole of it in milliseconds, the body included, even when
 * `fetcher` ignores the signal.
 */
export async function call(
	gateway: string,
	fetcher: Fetch,
	url: string,
	init: RequestInit,
	timeout?: number,
): Promise<{ readonly status: number; readonly body: unknown }> {
	const signal =
		timeout === undefined ? undefined : AbortSignal.timeout(timeout);
	const answer = async () => {
		const response = await fetcher(
			url,
			signal === undefined ? init : { ...init, signal },
		);
		return { status: response.status, text: await response.text() };
	};
	let status: number;
	let text: string;
	try {
		({ status, text } = await (signal === undefined
			? answer()
			: Promise.race([answer(), abortOf(signal)])));
	} catch (error) {
		throw new PaymentGatewayFailed({
			source: gateway,
			details: {
				gateway,
				detail: error instanceof Error ? error.message : String(error),
			},
		});
	}
	let body: unknown;
	if (text.length > 0) {
		try {
			body = JSON.parse(text);
		} catch {
			throw new PaymentGatewayFailed({
				source: gateway,
				details: {
					gateway,
					status,
					detail: "The answer is not JSON.",
				},
			});
		}
	}
	return { status, body };
}

/** Rejects when `signal` aborts, with its reason. */
const abortOf = (signal: AbortSignal): Promise<never> =>
	new Promise((_, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
	});

/** A failure the adapter does not map to another exception. */
export function failed(
	gateway: string,
	status: number,
	detail?: string,
): never {
	throw new PaymentGatewayFailed({
		source: gateway,
		details:
			detail === undefined ? { gateway, status } : { gateway, status, detail },
	});
}

/** `fields` as `application/x-www-form-urlencoded`, keys kept in order. */
export function formOf(
	fields: Readonly<Record<string, string | number | undefined>>,
): string {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(fields)) {
		if (value !== undefined) params.append(key, String(value));
	}
	return params.toString();
}

/** A process variable, read through `globalThis` so no runtime module is imported. */
export function variableOf(name: string): string | undefined {
	const env = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process?.env;
	const value = env?.[name];
	return typeof value === "string" && value !== "" ? value : undefined;
}

/** An object, or an empty one. */
export const objectOf = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

/** `url` without its trailing slashes, in linear time (no regular expression). */
export function withoutTrailingSlashes(url: string): string {
	let end = url.length;
	while (end > 0 && url.charCodeAt(end - 1) === 47) end--;
	return url.slice(0, end);
}
