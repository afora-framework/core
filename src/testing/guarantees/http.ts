import { compileRoutes } from "../../core/output/http";
import type { HttpRequest } from "../../core/output/types/http.interface";
import type { OperationDescriptor } from "../../core/output/types/output.interface";

/** The part of an application a request goes to. */
interface Served {
	readonly outputs: {
		readonly Api: {
			readonly operations: readonly OperationDescriptor[];
			readonly statuses: Readonly<Record<string, number>>;
		};
	};
}

/**
 * Sends a POST to the output `Api` of `app`, as a sink does, and gives what
 * the client gets. Who calls is the text of the header `x-caller`. `arrived` is
 * awaited once a request came in, before its body is read.
 */
export function clientOf(
	app: unknown,
	arrived: () => Promise<void> = async () => {},
) {
	const { Api } = (app as Served).outputs;
	const { routes } = compileRoutes(
		Api.operations,
		{},
		{ output: { name: "Api", statuses: Api.statuses } },
		{
			source: "guarantees",
			authenticator: (request) => {
				const subject = request.header("x-caller");
				return subject === undefined ? null : { subject, scopes: [] };
			},
		},
	);
	return async (
		path: string,
		body: unknown,
		headers: Readonly<Record<string, string>> = {},
	) => {
		const route = routes.find((found) => found.path === path);
		if (!route) throw new Error(`No route is served at ${path}.`);
		const request: HttpRequest = {
			header: (name) =>
				name === "content-type" ? "application/json" : headers[name],
			param: () => undefined,
			query: () => ({}),
			text: async () => {
				await arrived();
				return JSON.stringify(body);
			},
		};
		const { status, body: text, cookies } = await route.handle(request);
		return {
			status,
			text: text ?? "",
			cookie: cookies[0]?.split(";")[0] ?? "",
		};
	};
}
