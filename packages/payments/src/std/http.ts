import { PaymentGatewayFailed } from "../exceptions";

/** The `fetch` an adapter calls: the global one, or one the application passes. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A request to a provider, and its body as JSON (or `undefined`). @internal */
export async function call(
	gateway: string,
	fetcher: Fetch,
	url: string,
	init: RequestInit,
): Promise<{ readonly status: number; readonly body: unknown }> {
	let response: Response;
	try {
		response = await fetcher(url, init);
	} catch (error) {
		throw new PaymentGatewayFailed({
			source: gateway,
			details: {
				gateway,
				detail: error instanceof Error ? error.message : String(error),
			},
		});
	}
	const text = await response.text();
	let body: unknown;
	if (text.length > 0) {
		try {
			body = JSON.parse(text);
		} catch {
			throw new PaymentGatewayFailed({
				source: gateway,
				details: {
					gateway,
					status: response.status,
					detail: "The answer is not JSON.",
				},
			});
		}
	}
	return { status: response.status, body };
}

/** A failure the adapter does not map to another exception. @internal */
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

/** `fields` as `application/x-www-form-urlencoded`, keys kept in order. @internal */
export function formOf(
	fields: Readonly<Record<string, string | number | undefined>>,
): string {
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(fields)) {
		if (value !== undefined) params.append(key, String(value));
	}
	return params.toString();
}

/** A process variable, read through `globalThis` so no runtime module is imported. @internal */
export function variableOf(name: string): string | undefined {
	const env = (
		globalThis as { process?: { env?: Record<string, string | undefined> } }
	).process?.env;
	const value = env?.[name];
	return typeof value === "string" && value !== "" ? value : undefined;
}

/** An object, or an empty one. @internal */
export const objectOf = (value: unknown): Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
