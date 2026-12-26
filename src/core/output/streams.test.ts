import { describe, expect, test } from "bun:test";
import { compileRoutes, type HttpRequest, sinkOf } from "../../adapters";
import type { StageStream } from "../../experimental";
import {
	blueprintOf,
	commandOf,
	openapi,
	outputOf,
	select,
	transformOf,
	useCaseOf,
} from "../../index";

// #674: a stage that adds a stream to the sink that serves HTTP.

class Ping extends useCaseOf({
	name: "Ping",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf(() => ({})),
	route: { method: "get", path: "/ping" },
}) {
	override async execute() {
		return {};
	}
}
const System = commandOf({ name: "System", useCases: { ping: Ping } });
const [base] = outputOf({ name: "Base", commands: [System] }).operations;

let cancelled = 0;
const added = (given: Partial<StageStream> = {}) =>
	transformOf({
		name: "added",
		apply: (operation) => operation,
		stream: () => ({
			path: "/events",
			operation: {
				...(base as NonNullable<typeof base>),
				id: "streamEvents",
				access: {},
			},
			open: async () =>
				new ReadableStream<Uint8Array>({
					cancel() {
						cancelled += 1;
					},
				}),
			...given,
		}),
	})();
const table = sinkOf({
	name: "table",
	build: (operations, options, context) =>
		compileRoutes(operations, options, context, {
			source: "table",
			streams: true,
			authenticator: (request) =>
				request.header("x-user") === undefined
					? null
					: { subject: request.header("x-user") as string, scopes: [] },
		}),
});
const request = (given: Partial<HttpRequest> = {}): HttpRequest => ({
	param: () => undefined,
	query: () => ({}),
	header: (name) => (name === "x-user" ? "ana" : undefined),
	text: () => "",
	...given,
});

describe("a stage with a stream", () => {
	test("is served beside the operations, behind its access (#674)", async () => {
		const Api = outputOf({
			name: "Api",
			commands: [System],
			pipe: [added(), table()],
		});
		const { routes, streams } = Api.build();
		expect(routes.map(({ path }) => path)).toEqual(["/ping"]);
		expect(streams?.map(({ path }) => path)).toEqual(["/events"]);
		const answer = await streams?.[0]?.handle(request());
		expect(answer?.status).toBe(200);
		expect(answer?.stream).toBeInstanceOf(ReadableStream);
		const refused = await streams?.[0]?.handle(
			request({ header: () => undefined }),
		);
		expect([refused?.status, refused?.stream]).toEqual([401, undefined]);
	});

	test("a HEAD leaves nothing open (#674)", async () => {
		const Api = outputOf({
			name: "Api",
			commands: [System],
			pipe: [added(), table()],
		});
		const before = cancelled;
		const answer = await Api.build().streams?.[0]?.handle(
			request({ method: "HEAD" }),
		);
		expect([answer?.status, answer?.stream]).toEqual([200, undefined]);
		expect(cancelled).toBe(before + 1);
	});

	test("an error of open is a masked problem, never a rejection (#674)", async () => {
		const Api = outputOf({
			name: "Api",
			commands: [System],
			pipe: [
				added({ open: () => Promise.reject(new Error("db://secret")) }),
				table(),
			],
		});
		const answer = await Api.build().streams?.[0]?.handle(request());
		expect(answer?.status).toBe(500);
		expect(answer?.body).not.toContain("secret");
	});

	test("is refused before a sink that does not serve it, and on a path that is taken (#674)", () => {
		const build = (stage: ReturnType<typeof added>, sink: unknown) => () =>
			outputOf({
				name: "Api",
				commands: [System],
				pipe: [stage, sink as ReturnType<typeof table>],
			}).build();
		expect(
			build(added(), openapi({ info: { title: "Api", version: "1" } })),
		).toThrow('the sink "openapi" does not serve');
		expect(build(added({ path: "/ping" }), table())).toThrow("collides");
		expect(build(added({ path: "/a/{id}" }), table())).toThrow("no parameters");
		// A transform with no stream goes before any sink, as it always did.
		expect(
			build(
				select() as never,
				openapi({ info: { title: "Api", version: "1" } }),
			),
		).not.toThrow();
	});
});
