import { afterEach, describe, expect, test } from "bun:test";
import { type SpecData, Validator } from "@seriousme/openapi-schema-validator";
import {
	compileRoutes,
	contractsDocumentOf,
	type HttpRequest,
	sinkOf,
} from "../../adapters";
import {
	ContractCallFailed,
	clientOf,
	handlerTransport,
	InvalidClientDeclaration,
	type Transport,
} from "../../client";
import {
	blueprintOf,
	commandOf,
	contractOf,
	ExceptionLayers,
	exceptionOf,
	InvalidContractDeclaration,
	implementationOf,
	openapi,
	outputOf,
	resetApplication,
	useCaseOf,
} from "../../index";

// #675: the contract, the OpenAPI document and the client of a use case that
// answers in parts.

afterEach(() => resetApplication());

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "refused",
});

const Input = blueprintOf((ctx) => ({ mode: ctx.optional.string }));
const Delta = blueprintOf((ctx) => ({
	text: ctx.string,
}));
const Total = blueprintOf((ctx) => ({ total: ctx.integer }));
const Tell = contractOf({
	name: "Tell",
	blueprint: Input,
	response: Total,
	parts: Delta,
	errors: [Refused],
	route: { method: "post", path: "/tell" },
});
const Plain = contractOf({
	name: "Plain",
	blueprint: Input,
	response: Total,
	route: { method: "post", path: "/plain" },
});

let signal: AbortSignal | undefined;

class Teller extends implementationOf(Tell) {
	override async *execute() {
		signal = this.signal;
		const { mode } = this.input;
		if (mode === "early") throw new Refused({ source: "Tell" });
		yield { text: "á\nb" };
		if (mode === "late") throw new Refused({ source: "Tell" });
		if (mode === "hangs") await new Promise(() => {});
		yield { text: "c" };
		return { total: 2 };
	}
}
class Plainer extends implementationOf(Plain) {
	override async execute() {
		return { total: 1 };
	}
}
const Chat = commandOf({
	name: "Chat",
	useCases: { tell: Teller, plain: Plainer },
});

function serverOf(takesStream = true) {
	const [table] = [
		outputOf({
			name: "Api",
			commands: [Chat],
			pipe: [
				sinkOf({
					name: "table",
					build: (operations, _, context) =>
						compileRoutes(operations, {}, context, { source: "table" }),
				})(),
			],
		}).build(),
	];
	return {
		async fetch(request: Request): Promise<Response> {
			const path = new URL(request.url).pathname;
			const route = table.routes.find((one) => one.path === path);
			if (!route) return new Response(null, { status: 404 });
			const text = await request.text();
			const given: HttpRequest = {
				param: () => undefined,
				query: () => ({}),
				header: (name) => request.headers.get(name) ?? undefined,
				text: () => text,
				signal: request.signal,
				...(takesStream ? { takesStream: true } : {}),
			};
			const result = await route.handle(given);
			return new Response(result.stream ?? result.body, {
				status: result.status,
				headers: result.headers,
			});
		},
	};
}

const apiOf = (transport: Transport = handlerTransport(serverOf())) =>
	clientOf({ Tell, Plain }, { transport });

const listOf = async <Value>(values: AsyncIterable<Value>) => {
	const all: Value[] = [];
	for await (const value of values) all.push(value);
	return all;
};

/** A transport that answers with these chunks as an event stream, whatever is asked. */
const answering = (
	chunks: readonly (string | Uint8Array)[],
	init: ResponseInit = {},
): Transport => ({
	send: async () =>
		new Response(
			new ReadableStream({
				start(controller) {
					for (const chunk of chunks) {
						controller.enqueue(
							typeof chunk === "string"
								? new TextEncoder().encode(chunk)
								: chunk,
						);
					}
					controller.close();
				},
			}),
			{ headers: { "content-type": "text/event-stream" }, ...init },
		),
});

describe("api.Name.parts", () => {
	test("gives each part, typed, then the result (#675)", async () => {
		const call = apiOf().Tell.parts({});
		const parts = await listOf(call);
		const first: string = parts[0]?.text ?? "";
		expect(first).toBe("á\nb");
		expect(parts).toEqual([{ text: "á\nb" }, { text: "c" }]);
		const total: number = (await call.result).total;
		expect(total).toBe(2);
	});

	test("gives the result alone to who does not iterate, and keeps the parts (#675)", async () => {
		const call = apiOf().Tell.parts({});
		expect(await call.result).toEqual({ total: 2 });
		expect(await listOf(call)).toHaveLength(2);
	});

	test("result and iteration may be awaited together (#675)", async () => {
		const call = apiOf().Tell.parts({});
		const [result, parts] = await Promise.all([call.result, listOf(call)]);
		expect([result.total, parts.length]).toEqual([2, 2]);
	});

	test("is only on a contract with parts (#675)", () => {
		const api = apiOf();
		// @ts-expect-error: no parts in the contract
		expect(api.Plain.parts).toBeUndefined();
	});

	test.each(["early", "late"])(
		"raises a declared error that comes %s as a JSON answer does (#675)",
		async (mode) => {
			const api = apiOf();
			const json = await api.Tell({ mode }).catch((error) => error);
			// The plain call of a use case that yields first gets no stream.
			if (mode === "early") expect(json.is(Refused)).toBe(true);
			const call = api.Tell.parts({ mode });
			const thrown = await listOf(call).catch((error) => error);
			expect(thrown.is(Refused)).toBe(true);
			expect(thrown.name).toBe("Refused");
			expect(await call.result.catch((error) => error)).toBe(thrown);
		},
	);

	test("leaves no unhandled rejection to who only iterates (#675)", async () => {
		const unhandled: unknown[] = [];
		const note = (error: unknown) => unhandled.push(error);
		process.on("unhandledRejection", note);
		try {
			await listOf(apiOf().Tell.parts({ mode: "late" })).catch(() => {});
			await Bun.sleep(10);
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", note);
		}
	});

	test("an invalid input is raised by the iteration and by the result (#675)", async () => {
		const call = apiOf().Tell.parts({ mode: 1 as never });
		await expect(listOf(call)).rejects.toThrow();
		await expect(call.result).rejects.toThrow();
	});

	test("leaving the loop early aborts the call (#675)", async () => {
		const call = apiOf().Tell.parts({ mode: "hangs" });
		for await (const _ of call) break;
		await Bun.sleep(10);
		expect(signal?.aborted).toBe(true);
		await expect(call.result).rejects.toThrow("Tell");
	});

	test("the signal of the call aborts it, iterated or not (#675)", async () => {
		for (const iterate of [true, false]) {
			const client = new AbortController();
			const call = apiOf().Tell.parts(
				{ mode: "hangs" },
				{ signal: client.signal },
			);
			const work = iterate ? listOf(call) : call.result;
			const failed = work.catch((error) => error);
			await Bun.sleep(10);
			client.abort();
			const error = await failed;
			expect(error.is(ContractCallFailed)).toBe(true);
			await Bun.sleep(10);
			expect(signal?.aborted).toBe(true);
		}
	});

	test("a server that does not stream gives the result and no part (#675)", async () => {
		const call = apiOf(handlerTransport(serverOf(false))).Tell.parts({});
		expect(await listOf(call)).toEqual([]);
		expect(await call.result).toEqual({ total: 2 });
	});

	test("a transport that gives no stream is told so (#675)", async () => {
		const response = new Response("", {
			headers: { "content-type": "text/event-stream" },
		});
		Object.defineProperty(response, "body", { value: undefined });
		const call = apiOf({ send: async () => response }).Tell.parts({});
		const error = await call.result.catch((thrown) => thrown);
		expect(error.is(InvalidClientDeclaration)).toBe(true);
		expect(error.message).toContain("stream");
	});
});

describe("reading the events", () => {
	const PART = 'event: part\ndata: {"text":"é€"}\n\n';
	const RESULT = 'event: result\ndata: {"total":1}\n\n';
	const read = async (chunks: readonly (string | Uint8Array)[]) => {
		const call = apiOf(answering(chunks)).Tell.parts({});
		return [await listOf(call), await call.result] as const;
	};
	const failureOf = async (chunks: readonly (string | Uint8Array)[]) => {
		const call = apiOf(answering(chunks)).Tell.parts({});
		const error = await listOf(call).catch((thrown) => thrown);
		expect(await call.result.catch((thrown) => thrown)).toBe(error);
		return error;
	};
	const bytes = new TextEncoder().encode(PART + RESULT);

	test.each([
		["one byte at a time", [...bytes].map((byte) => Uint8Array.of(byte))],
		["CRLF", [(PART + RESULT).replaceAll("\n", "\r\n")]],
		["CR", [(PART + RESULT).replaceAll("\n", "\r")]],
		["CRLF split", (PART + RESULT).replaceAll("\n", "\r\n").split(/(?<=\r)/)],
		["comments", [": \n\n", `: x\n${PART}`, ":\n", RESULT]],
		["other events", ["event: other\ndata: x\n\n", PART, RESULT]],
		[
			"data in several lines",
			['event: part\ndata: {"text":\ndata: "é€"}\n\n', RESULT],
		],
	])("copes with %s (#675)", async (_, chunks) => {
		expect(await read(chunks)).toEqual([[{ text: "é€" }], { total: 1 }]);
	});

	test.each([
		["before any event", []],
		["after a part", [PART]],
		["inside the result", [PART, RESULT.slice(0, -1)]],
	])("a stream cut %s is an error, never an end (#675)", async (_, chunks) => {
		const error = await failureOf(chunks);
		expect(error.is(ContractCallFailed)).toBe(true);
	});

	test("an event over the bound is refused (#675)", async () => {
		const huge = "x".repeat(1_048_576);
		const error = await failureOf([
			"event: part\n",
			...Array.from({ length: 9 }, () => `data: ${huge}\n`),
		]);
		expect(error.is(ContractCallFailed)).toBe(true);
		expect(String(error.cause)).toContain("larger");
	});

	test("a part or a result that does not fit the contract is raised (#675)", async () => {
		for (const chunks of [
			['event: part\ndata: {"text":1}\n\n', RESULT],
			['event: result\ndata: {"total":"x"}\n\n'],
			["event: part\ndata: {nope\n\n"],
		]) {
			await failureOf(chunks);
		}
	});
});

describe("the contract and the documents", () => {
	test("contractOf refuses parts it cannot serve (#675)", () => {
		for (const settings of [
			{ idempotent: true },
			{ live: { topics: ["a"] }, route: { method: "get", path: "/x" } },
			{
				route: {
					method: "post",
					path: "/x",
					setCookie: { total: { name: "t" } },
				},
			},
		]) {
			expect(() =>
				contractOf({
					name: "X",
					blueprint: Input,
					response: Total,
					parts: Delta,
					...(settings as object),
				}),
			).toThrow(InvalidContractDeclaration);
		}
	});

	test("an implementation carries the parts of its contract (#675)", () => {
		expect(Teller.parts).toBe(Tell.parts);
		class Inline extends useCaseOf({
			...{ name: "I" },
			blueprint: Input,
			response: Total,
		}) {
			override async execute() {
				return { total: 1 };
			}
		}
		expect(Inline.parts).toBeUndefined();
	});

	test("the served contracts carry the parts (#675)", () => {
		const { operations } = outputOf({ name: "Api", commands: [Chat] });
		const { useCases } = contractsDocumentOf(operations) as unknown as {
			useCases: Record<string, { parts?: { fields: object } }>;
		};
		expect(Object.keys(useCases.Tell?.parts?.fields ?? {})).toEqual(["text"]);
		expect(useCases.Plain?.parts).toBeUndefined();
	});

	test("the OpenAPI document gives both media types and the schema of a part (#675)", async () => {
		const document = outputOf({
			name: "Api",
			commands: [Chat],
			pipe: [openapi({ info: { title: "t", version: "1" } })],
		}).build();
		const validation = await new Validator().validate(
			structuredClone(document) as unknown as SpecData,
		);
		expect(validation).toEqual({ valid: true });
		const content = (path: string) =>
			(document.paths[path] as never as Record<string, never>)
				.post as never as {
				responses: Record<string, { content: Record<string, never> }>;
			};
		const told = content("/tell").responses["200"]?.content as never as {
			"application/json": object;
			"text/event-stream": {
				schema: { type: string; description: string };
				"x-afora-parts": { properties: object };
			};
		};
		expect(told["application/json"]).toBeDefined();
		expect(told["text/event-stream"].schema.type).toBe("string");
		for (const name of ["part", "result", "problem"]) {
			expect(told["text/event-stream"].schema.description).toContain(name);
		}
		expect(
			Object.keys(told["text/event-stream"]["x-afora-parts"].properties),
		).toEqual(["text"]);
		expect(
			Object.keys(content("/plain").responses["200"]?.content ?? {}),
		).toEqual(["application/json"]);
	});

	test("a route that answers 201 lists the stream under 200 (#675)", () => {
		class Made extends useCaseOf({
			name: "Made",
			blueprint: Input,
			response: Total,
			parts: Delta,
			route: { method: "post", path: "/made", status: 201 },
		}) {
			override async execute() {
				return { total: 1 };
			}
		}
		const document = outputOf({
			name: "Made",
			commands: [commandOf({ name: "Made", useCases: { made: Made } })],
			pipe: [openapi({ info: { title: "t", version: "1" } })],
		}).build();
		const { responses } = (
			document.paths["/made"] as never as {
				post: { responses: Record<string, { content: object }> };
			}
		).post;
		expect(Object.keys(responses["201"]?.content ?? {})).toEqual([
			"application/json",
		]);
		expect(Object.keys(responses["200"]?.content ?? {})).toEqual([
			"text/event-stream",
		]);
	});
});

describe("a contract spread into useCaseOf", () => {
	test("still type checks, with and without parts (#675)", () => {
		class Spread extends useCaseOf({ ...Plain }) {
			override async execute() {
				return { total: 1 };
			}
		}
		class Streams extends useCaseOf({ ...Tell }) {
			override async *execute() {
				yield { text: "a" };
				return { total: 1 };
			}
		}
		expect([Spread.parts, Streams.parts]).toEqual([undefined, Tell.parts]);
	});
});
