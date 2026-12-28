import { afterEach, describe, expect, spyOn, test } from "bun:test";
import {
	type CompiledRoute,
	compileRoutes,
	type HttpOptions,
	type HttpRequest,
	type HttpResult,
	sinkOf,
	statusOf,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	CallAborted,
	commandOf,
	ExceptionLayers,
	exceptionOf,
	inMemoryProvider,
	memoryLogProvider,
	memoryTracer,
	outputOf,
	recordOf,
	resetApplication,
	useCaseOf,
	withStatus,
} from "../../index";

// #675: a use case that answers in parts, over HTTP.

afterEach(() => resetApplication());

const Refused = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "Refused",
	message: "refused",
});

class Card extends recordOf(
	blueprintOf((ctx) => ({ owner: ctx.string, number: ctx.string })),
	{ sensitive: ["number"] },
) {}

const SECRET = "$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
const Input = blueprintOf((ctx) => ({
	mode: ctx.optional.string,
	count: ctx.optional.integer,
}));
const Part = blueprintOf((ctx) => ({
	text: ctx.string,
	password: ctx.optional.password,
	card: Card,
}));
const Answer = blueprintOf((ctx) => ({ total: ctx.integer }));

const part = (text: string) => ({
	text,
	password: SECRET,
	card: { owner: "ana", number: "4111111111111111" },
});

/** What happened in the last call. */
const seen: { asked: number; signals: AbortSignal[]; closed: boolean } = {
	asked: 0,
	signals: [],
	closed: false,
};
const reset = () => {
	seen.asked = 0;
	seen.signals = [];
	seen.closed = false;
};

/** A dependency that keeps the signal of the call it is part of. */
class Model extends useCaseOf({
	name: "Model",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf(() => ({})),
}) {
	override async execute() {
		seen.signals.push(this.signal);
		return {};
	}
}

class Talk extends useCaseOf({
	name: "Talk",
	blueprint: Input,
	response: Answer,
	parts: Part,
	context: blueprintOf((ctx) => ({ lang: ctx.optional.string })),
	errors: [Refused],
	dependencies: { model: Model },
	route: {
		method: "post",
		path: "/talk",
		status: 201,
		statuses: [202],
	},
}) {
	override async *execute({ model = this.dependencies.model } = {}) {
		const { mode, count = 2 } = this.input;
		await model({});
		try {
			if (mode === "fails") throw new Refused({ source: "Talk" });
			if (mode === "waits") await new Promise(() => {});
			if (mode === "badfirst") yield { text: 1 } as never;
			if (mode === "none") return { total: 0 };
			for (let i = 0; i < count; i++) {
				seen.asked++;
				yield part(mode === "lang" ? `${this.context.lang}` : `p\n${i}`);
				if (mode === "slow") await Bun.sleep(20);
				if (mode === "hangs") await new Promise(() => {});
				if (mode === "throws") throw new Refused({ source: "Talk" });
				if (mode === "crashes") throw new Error(`secret ${SECRET}`);
				if (mode === "bad") yield { text: 1, password: SECRET } as never;
			}
			if (mode === "badresult") return { total: SECRET } as never;
			if (mode === "status") return withStatus(202, { total: count });
			if (mode === "undeclared") return withStatus(203, { total: count });
			return { total: count };
		} finally {
			seen.closed = true;
		}
	}
}

class Guarded extends useCaseOf({
	name: "Guarded",
	blueprint: Input,
	response: Answer,
	parts: Part,
	access: { scopes: ["talk"] },
	limits: [{ max: 1, per: "subject", window: { days: 1 } }],
	route: { method: "get", path: "/guarded" },
}) {
	override async *execute() {
		yield part("in");
		return { total: this.input.count ?? 1 };
	}
}

class Silent extends useCaseOf({
	name: "Silent",
	blueprint: Input,
	response: Answer,
	parts: Part,
	route: { method: "post", path: "/silent", status: 204 },
}) {
	override async *execute() {
		yield part("in");
		return { total: 1234567 };
	}
}

const Chat = commandOf({
	name: "Chat",
	useCases: { talk: Talk, guarded: Guarded, silent: Silent },
});

const logs = memoryLogProvider();
const tracer = memoryTracer();

function table(options: HttpOptions = {}) {
	const sink = sinkOf({
		name: "test",
		build: (operations, _, context) =>
			compileRoutes(operations, options, context, {
				source: "test",
				authenticator: (request) => {
					const subject = request.header("x-user");
					return subject === undefined
						? null
						: { subject, scopes: subject === "eve" ? [] : ["talk"] };
				},
			}),
	});
	const App = applicationOf({
		name: "chat",
		useCases: { Model, Talk, Guarded, Silent },
		commands: { Chat },
		outputs: {
			Api: outputOf({ name: "Api", commands: [Chat], pipe: [sink()] }),
		},
		provider: inMemoryProvider(),
		log: { level: "debug", providers: [logs] },
		trace: tracer,
	});
	// A test makes more than one route table.
	App.start({ replace: true });
	return App.outputs.Api.build();
}
const routeOf = (id: string, options?: HttpOptions): CompiledRoute => {
	const found = table(options).routes.find((r) => r.operation.id === id);
	if (!found) throw new Error(id);
	return found;
};

const STREAM = "text/event-stream";

function request(
	given: {
		body?: unknown;
		query?: Record<string, string>;
		headers?: Record<string, string>;
		accept?: string | null;
		takesStream?: boolean;
		signal?: AbortSignal;
		method?: string;
	} = {},
): HttpRequest {
	const accept = given.accept === undefined ? STREAM : given.accept;
	const headers: Record<string, string | undefined> = {
		"content-type": "application/json",
		...(accept === null ? {} : { accept }),
		...given.headers,
	};
	return {
		param: () => undefined,
		query: () => given.query ?? {},
		header: (name) => headers[name],
		text: () => JSON.stringify(given.body ?? {}),
		...(given.takesStream === false ? {} : { takesStream: true }),
		...(given.signal === undefined ? {} : { signal: given.signal }),
		...(given.method === undefined ? {} : { method: given.method }),
	};
}

const talk = (
	given?: Parameters<typeof request>[0],
	options?: HttpOptions,
): Promise<HttpResult> => routeOf("Chat.talk", options).handle(request(given));

const readerOf = (result: HttpResult) => {
	const reader = (result.stream as ReadableStream<Uint8Array>).getReader();
	const decoder = new TextDecoder();
	return {
		reader,
		async next(): Promise<string | undefined> {
			const { done, value } = await reader.read();
			return done ? undefined : decoder.decode(value);
		},
	};
};

async function framesOf(result: HttpResult): Promise<string[]> {
	const frames: string[] = [];
	const { next } = readerOf(result);
	for (let frame = await next(); frame !== undefined; frame = await next()) {
		frames.push(frame);
	}
	return frames;
}

const eventOfFrame = (frame: string) => {
	const lines = frame.split("\n");
	return {
		event: lines[0]?.replace("event: ", ""),
		data: JSON.parse(
			lines
				.filter((line) => line.startsWith("data: "))
				.map((line) => line.slice(6))
				.join("\n") || "null",
		),
	};
};
const eventsOf = async (result: HttpResult) =>
	(await framesOf(result)).map(eventOfFrame);

describe("negotiation", () => {
	test.each([
		STREAM,
		"application/json, text/event-stream",
		"application/json;q=0.5, text/event-stream;q=0.5",
		"application/json;q=0.2, text/event-stream;q=0.5",
		"TEXT/Event-Stream ; charset=utf-8",
		"text/event-stream;q=0, text/event-stream;q=1",
	])("Accept %p is answered with a stream (#675)", async (accept) => {
		const result = await talk({ accept });
		expect(result.status).toBe(200);
		expect(result.body).toBeNull();
		expect((await eventsOf(result)).map(({ event }) => event)).toEqual([
			"part",
			"part",
			"result",
		]);
		expect(result.headers.vary).toBe("Accept");
	});

	test.each([
		null,
		"*/*",
		"text/*",
		"application/json",
		"text/event-stream;q=0",
		"text/event-stream; q=0.000",
		"text/event-stream-x",
		"application/json, text/event-stream;q=0.5",
		"text/event-stream;q=0.8, application/json;q=0.9",
	])("Accept %p is the JSON answer of today (#675)", async (accept) => {
		const result = await talk({ accept });
		expect(result).toEqual({
			status: 201,
			headers: { "content-type": "application/json", vary: "Accept" },
			cookies: [],
			body: '{"total":2}',
		});
	});

	test("a sink that cannot stream, and a HEAD, get the JSON answer (#675)", async () => {
		for (const given of [{ takesStream: false }, { method: "HEAD" }]) {
			const result = await talk(given);
			expect(result.stream).toBeUndefined();
			expect(result.body).toBe('{"total":2}');
		}
	});

	test("Vary: Accept joins the one the route declares, and is on a problem too (#675)", async () => {
		const result = await talk(
			{ accept: null },
			{ responses: { "Chat.talk": { headers: { Vary: "Origin" } } } },
		);
		expect(result.headers.Vary).toBe("Origin, Accept");
		expect(result.headers.vary).toBeUndefined();
		const problem = await talk({ body: { mode: "fails" } });
		expect(problem.headers.vary).toBe("Accept");
	});
});

describe("before the first part", () => {
	const guarded = (given: Parameters<typeof request>[0]) =>
		routeOf("Chat.guarded").handle(request(given));

	test("authentication, access, limits and input keep their status (#675)", async () => {
		const route = routeOf("Chat.guarded");
		const ask = async (user?: string, count?: string) => {
			const result = await route.handle(
				request({
					headers: user === undefined ? {} : { "x-user": user },
					query: count === undefined ? {} : { count },
				}),
			);
			await result.stream?.cancel();
			return [result.status, result.headers["content-type"]];
		};
		const problem = "application/problem+json";
		expect(await ask()).toEqual([401, problem]);
		expect(await ask("eve")).toEqual([403, problem]);
		expect(await ask("bia", "no")).toEqual([400, problem]);
		expect(await ask("ana")).toEqual([200, `${STREAM}; charset=utf-8`]);
		expect(await ask("ana")).toEqual([429, problem]);
	});

	test("a query is coerced as today (#675)", async () => {
		const result = await guarded({
			headers: { "x-user": "ana" },
			query: { count: "7" },
		});
		expect((await eventsOf(result)).at(-1)).toEqual({
			event: "result",
			data: { total: 7 },
		});
	});

	test.each([
		["fails", 422, "Refused"],
		["badfirst", 500, "InvalidUseCasePart"],
	])(
		"a use case that %s before its first part is a problem (#675)",
		async (mode, status, title) => {
			const result = await talk({ body: { mode } });
			expect(result.stream).toBeUndefined();
			expect(result.status).toBe(status);
			expect(JSON.parse(result.body as string)).toMatchObject({ title });
		},
	);

	test("a body that is not JSON is the 415 of today (#675)", async () => {
		const result = await talk({ headers: { "content-type": "text/plain" } });
		expect(result.status).toBe(415);
		expect(result.stream).toBeUndefined();
	});

	test("with no part the stream holds the result alone (#675)", async () => {
		expect(await eventsOf(await talk({ body: { mode: "none" } }))).toEqual([
			{ event: "result", data: { total: 0 } },
		]);
	});
});

describe("the events", () => {
	test("are named, framed and sent with the headers of a stream (#675)", async () => {
		const result = await talk(
			{ headers: { "x-request-id": "req-1" } },
			{
				requestId: true,
				responses: {
					"Chat.talk": {
						headers: { "x-served": "yes", "Cache-Control": "public" },
					},
				},
			},
		);
		expect(result.headers).toEqual({
			"content-type": `${STREAM}; charset=utf-8`,
			"cache-control": "no-store, no-transform",
			"x-accel-buffering": "no",
			"x-served": "yes",
			"x-request-id": "req-1",
			vary: "Accept",
		});
		expect(result.cookies).toEqual([]);
		const frames = await framesOf(result);
		expect(frames).toHaveLength(3);
		for (const frame of frames) {
			expect(frame).toMatch(/^event: (part|result)\ndata: [^\n\r]*\n\n$/);
		}
		expect(eventOfFrame(frames[0] as string).data.text).toBe("p\n0");
	});

	test("no sensitive value is in any byte of a part (#675)", async () => {
		const frames = (await framesOf(await talk())).join("");
		expect(frames).not.toContain(SECRET);
		expect(frames).not.toContain("4111111111111111");
		expect(frames).toContain('"owner":"ana"');
	});

	test.each([
		["throws", 422, "Refused"],
		["crashes", 500, "UnexpectedError"],
		["bad", 500, "InvalidUseCasePart"],
		["badresult", 500, "InvalidUseCaseResponse"],
		["undeclared", 500, "UndeclaredStatus"],
	])(
		"a use case that %s after a part ends with a problem as safe as today's (#675)",
		async (mode, status, title) => {
			const result = await talk({ body: { mode, count: 1 } });
			const frames = await framesOf(result);
			expect(frames.join("")).not.toContain(SECRET);
			const events = frames.map(eventOfFrame);
			expect(events.map(({ event }) => event)).toEqual(["part", "problem"]);
			expect(events[1]?.data).toMatchObject({ status, title });
			expect(events[1]?.data.trace).toBeUndefined();
			if (status === 500) {
				expect(events[1]?.data.detail).toBe("Internal error.");
				expect(events[1]?.data.issues).toBeUndefined();
			}
		},
	);

	test("withStatus is checked and the stream stays a 200 (#675)", async () => {
		const result = await talk({ body: { mode: "status", count: 1 } });
		expect(result.status).toBe(200);
		expect((await eventsOf(result)).at(-1)).toEqual({
			event: "result",
			data: { total: 1 },
		});
	});

	test("the context of a request reaches the parts, and an Idempotency-Key is not read (#675)", async () => {
		const route = routeOf("Chat.talk", {
			context: { headers: { lang: "accept-language" } },
		});
		for (let call = 0; call < 2; call++) {
			const result = await route.handle(
				request({
					body: { mode: "lang", count: 1 },
					headers: { "accept-language": "pt", "idempotency-key": "k1" },
				}),
			);
			const events = await eventsOf(result);
			expect(events.map(({ event }) => event)).toEqual(["part", "result"]);
			expect(events[0]?.data.text).toBe("pt");
		}
	});

	test("a quiet stream sends a comment every 15 s (#675)", async () => {
		const result = await talk({ body: { mode: "hangs" } });
		const { reader, next } = readerOf(result);
		await next();
		// Only the heartbeat's own timer is held: fake timers would stay on for
		// every later test if this one timed out.
		const real = globalThis.setTimeout;
		const beats: (() => void)[] = [];
		const hold = (run: () => void, ms?: number) => {
			if (ms !== 15_000) return real(run, ms);
			beats.push(run);
			return real(() => {}, 0);
		};
		const timers = spyOn(globalThis, "setTimeout").mockImplementation(
			hold as never,
		);
		try {
			for (let beat = 0; beat < 2; beat++) {
				const read = next();
				while (beats.length === beat) await Bun.sleep(1);
				beats[beat]?.();
				expect(await read).toBe(": \n\n");
			}
			await reader.cancel();
		} finally {
			timers.mockRestore();
		}
	});
});

describe("the span of a request", () => {
	test.each([
		["plain", "ok"],
		["throws", "error"],
	])("ends with the call of its stream (%s) (#675)", async (mode, status) => {
		tracer.clear();
		const result = await talk({ body: { mode, count: 1 } });
		const span = () =>
			tracer.spans.find(({ name }) => name === "output Api POST /talk");
		expect(span()?.status).toBeUndefined();
		await framesOf(result);
		await Bun.sleep(1);
		expect(span()?.status).toBe(status as never);
	});
});

describe("a client that leaves", () => {
	test("the span of the request ends as aborted (#675)", async () => {
		tracer.clear();
		const result = await talk({ body: { mode: "hangs" } });
		const { next, reader } = readerOf(result);
		await next();
		await reader.cancel();
		await Bun.sleep(5);
		const span = tracer.spans.find(
			({ name }) => name === "output Api POST /talk",
		);
		expect(span?.attributes["afora.outcome"]).toBe("aborted");
	});
});

describe("a 204 route", () => {
	test("tells its result with no response (#675)", async () => {
		const result = await routeOf("Chat.silent").handle(request({}));
		expect((await eventsOf(result)).at(-1)).toEqual({
			event: "result",
			data: null,
		});
	});
});

describe("backpressure", () => {
	test("the next part is not asked for until the reader took the last one (#675)", async () => {
		reset();
		const result = await talk({ body: { count: 1000 } });
		await Bun.sleep(10);
		expect(seen.asked).toBe(1);
		const { next, reader } = readerOf(result);
		await next();
		await Bun.sleep(10);
		expect(seen.asked).toBe(2);
		await next();
		await next();
		await Bun.sleep(10);
		expect(seen.asked).toBe(4);
		await reader.cancel();
	});
});

describe("a client that leaves", () => {
	const failures = () =>
		logs.entries.filter(({ level }) => level === "error" || level === "warn");

	test.each(["hangs", "plain"])(
		"by cancelling the stream aborts the call, which logs no error (%s) (#675)",
		async (mode) => {
			reset();
			logs.clear();
			const result = await talk({ body: { mode, count: 5 } });
			const { next, reader } = readerOf(result);
			await next();
			// The generator is resumed before the client leaves.
			await Bun.sleep(10);
			await reader.cancel();
			await Bun.sleep(10);
			expect(seen.signals[0]?.aborted).toBe(true);
			// A generator that awaits forever is left where it is.
			expect(seen.closed).toBe(mode === "plain");
			expect(failures()).toEqual([]);
		},
	);

	test("by the signal of the request ends the stream with nothing more (#675)", async () => {
		reset();
		logs.clear();
		const client = new AbortController();
		const result = await talk({
			body: { mode: "hangs" },
			signal: client.signal,
		});
		const { next } = readerOf(result);
		await next();
		const read = next();
		client.abort();
		expect(await read).toBeUndefined();
		expect(seen.signals[0]?.aborted).toBe(true);
		expect(failures()).toEqual([]);
	});

	test("before the first part, the call is aborted: a 499 (#675)", async () => {
		reset();
		logs.clear();
		const client = new AbortController();
		const answering = talk({ body: { mode: "waits" }, signal: client.signal });
		await Bun.sleep(10);
		client.abort();
		const result = await answering;
		expect(result.status).toBe(499);
		expect(result.stream).toBeUndefined();
		expect(seen.signals[0]?.aborted).toBe(true);
		expect(failures()).toEqual([]);
	});

	test("after the answer was read whole aborts nothing (#675)", async () => {
		reset();
		const client = new AbortController();
		await framesOf(await talk({ signal: client.signal }));
		client.abort();
		expect(seen.signals[0]?.aborted).toBe(false);
	});

	test("statusOf gives CallAborted 499 (#675)", () => {
		expect(statusOf(new CallAborted({ source: "x" }))).toBe(499);
		expect(
			statusOf(new CallAborted({ source: "x" }), undefined, {
				CallAborted: 408,
			}),
		).toBe(408);
	});
});
