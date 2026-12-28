import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	transformOf,
	useCaseOf,
} from "@afora/core";
import { type WsSession, websocket } from "../src/index";

// #675: a use case that answers in parts, over a WebSocket.

const SECRET = "$argon2id$v=19$m=65536,t=2,p=1$c2FsdHNhbHQ$aGFzaGhhc2g";
const Part = blueprintOf((ctx) => ({
	n: ctx.integer,
	password: ctx.optional.password,
}));

const seen = { made: 0, signals: [] as AbortSignal[] };
const reset = () => {
	seen.made = 0;
	seen.signals = [];
};

class Tell extends useCaseOf({
	name: "Tell",
	blueprint: blueprintOf((ctx) => ({
		mode: ctx.optional.string,
		count: ctx.optional.integer,
	})),
	response: blueprintOf((ctx) => ({ total: ctx.integer })),
	parts: Part,
}) {
	override async *execute() {
		const { mode, count = 2 } = this.input;
		seen.signals.push(this.signal);
		for (let n = 1; n <= count; n++) {
			seen.made++;
			yield { n, password: SECRET };
			if (mode === "hangs") await new Promise(() => {});
			if (mode === "bad") yield { n: "x", password: SECRET } as never;
		}
		return { total: count };
	}
}

class Closed extends useCaseOf({
	name: "Closed",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf(() => ({})),
	parts: Part,
	access: { scopes: ["x"] },
}) {
	override async *execute() {
		yield { n: 1 };
		return {};
	}
}

const Chat = commandOf({
	name: "Chat",
	useCases: { tell: Tell, closed: Closed },
});

class Note extends entityOf(
	blueprintOf((ctx) => ({ text: ctx.string })),
	{
		onCreate: () => Noted,
	},
) {}
const Noted: EventDefinition = eventOf("noted", Note, async () => {});

/** Lets the generator of `Write` go on. */
let release = Promise.withResolvers<void>();
const heard: string[] = [];

class Write extends useCaseOf({
	name: "Write",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf(() => ({})),
	parts: Part,
	dependencies: {
		notes: repositoryOf({
			entity: Note,
			actions: ["create"],
			provider: inMemoryProvider(),
		}),
	},
}) {
	override async *execute({ notes = this.dependencies.notes } = {}) {
		try {
			await notes.create(new Note({ text: "first" }));
			yield { n: 1 };
			await release.promise;
			yield { n: 2 };
			return {};
		} finally {
			await notes.create(new Note({ text: "finally" }));
		}
	}
}

const Notes = commandOf({
	name: "Notes",
	useCases: { write: Write },
	events: (raised) => {
		heard.push(...raised.map((event) => event.name));
	},
});

const writing = (options: { maxStreams?: number } = {}) => {
	release = Promise.withResolvers<void>();
	heard.length = 0;
	const to = socket();
	const session = outputOf({
		name: "Notes",
		commands: [Notes],
		pipe: [websocket(options)],
	})
		.build()
		.session(to);
	const ask = (frame: unknown) => session.message(JSON.stringify(frame));
	const write = (id: number) => ask({ id, op: "Notes.write", parts: true });
	return { to, session, ask, write };
};

const endpoint = outputOf({
	name: "Api",
	commands: [Chat],
	pipe: [websocket()],
}).build();

interface Frame {
	readonly id: unknown;
	readonly part?: { readonly n: number };
	readonly value?: unknown;
	readonly problem?: { readonly title: string; readonly status: number };
}

function socket(buffered: () => number = () => 0) {
	const sent: string[] = [];
	return {
		sent,
		frames: () => sent.map((text) => JSON.parse(text) as Frame),
		send(text: string) {
			sent.push(text);
		},
		getBufferedAmount: buffered,
	};
}

const open = (buffered?: () => number) => {
	reset();
	const to = socket(buffered);
	const session: WsSession = endpoint.session(to);
	const ask = (frame: unknown) => session.message(JSON.stringify(frame));
	return { to, session, ask };
};

const call = (
	id: unknown,
	input: object = {},
	extra: object = { parts: true },
) => ({ id, op: "Chat.tell", input, ...extra });

const until = async (ready: () => boolean) => {
	for (let i = 0; i < 200 && !ready(); i++) await Bun.sleep(5);
	expect(ready()).toBe(true);
};

describe("a call that asks for parts", () => {
	test("sends each part under its id, then the value, masked (#675)", async () => {
		const { to, ask } = open();
		await ask(call(1));
		expect(to.frames()).toEqual([
			{ id: 1, part: { n: 1, password: "********" } as never },
			{ id: 1, part: { n: 2, password: "********" } as never },
			{ id: 1, value: { total: 2 } },
		]);
		expect(to.sent.join("")).not.toContain(SECRET);
	});

	test("ends with the problem of a bad part, which is not sent (#675)", async () => {
		const { to, ask } = open();
		await ask(call("a", { mode: "bad" }));
		expect(to.frames().map((frame) => frame.problem?.title ?? "part")).toEqual([
			"part",
			"InvalidUseCasePart",
		]);
		expect(to.sent.join("")).not.toContain(SECRET);
	});

	test("without parts: true gets the value alone, as before (#675)", async () => {
		for (const extra of [{}, { parts: false }]) {
			const { to, ask } = open();
			await ask(call(1, {}, extra));
			expect(to.frames()).toEqual([{ id: 1, value: { total: 2 } }]);
		}
		expect(await endpoint.handle(call(1))).toEqual({
			id: 1,
			value: { total: 2 },
		});
	});

	test("checks access before any part (#675)", async () => {
		const { to, ask } = open();
		await ask({ id: 1, op: "Chat.closed", parts: true });
		expect(to.frames()).toEqual([
			expect.objectContaining({
				id: 1,
				problem: expect.objectContaining({ status: 401 }),
			}),
		]);
	});

	test.each([
		[{ op: "Chat.tell", parts: true }, '"id" is required'],
		[{ id: 1, op: "Chat.tell", parts: "yes" }, '"parts" must be'],
		[{ id: 1, subscribe: "feed", parts: true }, '"parts" only goes'],
		[{ cancel: "" }, '"cancel" must be'],
		[{ id: 1, cancel: 1 }, '"cancel" takes no "id"'],
	])("refuses %p (#675)", async (frame, reason) => {
		const { to, ask } = open();
		await ask(frame);
		expect(to.frames()[0]?.problem).toMatchObject({
			status: 400,
			detail: expect.stringContaining(reason),
		});
	});

	test("refuses a second running call with the id, parts or not (#675)", async () => {
		const { to, session, ask } = open();
		const first = ask(call(1, { mode: "hangs" }));
		await until(() => to.sent.length === 1);
		await ask(call(1));
		await ask(call(1, {}, {}));
		expect(
			to
				.frames()
				.slice(1)
				.map((frame) => frame.problem?.status),
		).toEqual([400, 400]);
		await ask({ cancel: 1 });
		await first;
		// The id is free again.
		await ask(call(1, { count: 1 }));
		expect(to.frames().at(-1)).toEqual({ id: 1, value: { total: 1 } });
		session.close();
	});

	test("cancel aborts that call alone, which ends with a 499 (#675)", async () => {
		const { to, session, ask } = open();
		const first = ask(call(1, { mode: "hangs" }));
		const second = ask(call(2, { mode: "hangs" }));
		await until(() => to.sent.length === 2);
		await ask({ cancel: 1 });
		await first;
		expect(to.frames().at(-1)).toMatchObject({
			id: 1,
			problem: { title: "CallAborted", status: 499 },
		});
		expect(seen.signals.map(({ aborted }) => aborted)).toEqual([true, false]);
		// Nothing is told of a call that is not running.
		const sent = to.sent.length;
		await ask({ cancel: 1 });
		await ask({ cancel: "nope" });
		expect(to.sent).toHaveLength(sent);
		session.close();
		await second;
	});

	test("closing the socket aborts every call, and sends nothing more (#675)", async () => {
		const { to, session, ask } = open();
		const running = [
			ask(call(1, { mode: "hangs" })),
			ask(call(2, { mode: "hangs" })),
			ask(call(3, { mode: "hangs" }, {})),
		];
		await until(() => to.sent.length === 2 && seen.signals.length === 3);
		session.close();
		await Promise.all(running);
		expect(seen.signals.every(({ aborted }) => aborted)).toBe(true);
		expect(to.sent).toHaveLength(2);
	});

	test("a socket that holds too much unsent holds the next part back (#675)", async () => {
		let buffered = 2 * 1_048_576;
		const { to, ask } = open(() => buffered);
		const running = ask(call(1, { count: 3 }));
		await Bun.sleep(50);
		expect([seen.made, to.sent.length]).toEqual([1, 1]);
		buffered = 0;
		await running;
		expect(to.sent).toHaveLength(4);
	});

	test("a held back call can still be cancelled (#675)", async () => {
		const { to, ask } = open(() => 2 * 1_048_576);
		const running = ask(call(1, { count: 1000 }));
		await until(() => to.sent.length === 1);
		await ask({ cancel: 1 });
		await running;
		expect(seen.made).toBe(1);
		expect(to.frames().at(-1)?.problem?.status).toBe(499);
	});

	test("a generator that never waits still lets a cancel in (#675)", async () => {
		const { to, ask } = open();
		const running = ask(call(1, { count: 100_000 }));
		await until(() => to.sent.length > 2);
		await ask({ cancel: 1 });
		await running;
		expect(seen.made).toBeLessThan(100_000);
		expect(to.frames().at(-1)?.problem?.status).toBe(499);
	});

	test("parts a replaced invoke passes on are masked too (#675)", async () => {
		const copying = transformOf({
			name: "copying",
			apply: (operation) => ({
				...operation,
				invoke: (input, options) =>
					operation.invoke(input, {
						...options,
						onPart: (part) => options?.onPart?.({ ...(part as object) }),
					}),
			}),
		});
		const wrapped = outputOf({
			name: "Wrapped",
			commands: [Chat],
			pipe: [copying(), websocket()],
		}).build();
		const to = socket();
		await wrapped.session(to).message(JSON.stringify(call(1)));
		expect(to.sent).toHaveLength(3);
		expect(to.sent.join("")).not.toContain(SECRET);
	});
});

test("a cancelled call keeps the events of what it wrote (#675)", async () => {
	const { to, ask, write } = writing();
	const running = write(1);
	await until(() => to.sent.length === 1);
	await ask({ cancel: 1 });
	await running;
	release.resolve();
	await until(() => heard.length === 2);
});

describe("the calls with parts of one session", () => {
	test("are at most maxStreams, a cancelled one until it settles (#675)", async () => {
		const { to, session, ask, write } = writing({ maxStreams: 2 });
		const running = [write(1), write(2)];
		await until(() => to.sent.length === 2);
		await write(3);
		expect(to.frames().at(-1)).toMatchObject({
			id: 3,
			problem: { title: "UseCaseLimitReached", status: 429 },
		});
		await ask({ cancel: 1 });
		await running[0];
		// Its generator still awaits.
		await write(4);
		expect(to.frames().at(-1)?.problem?.status).toBe(429);
		release.resolve();
		await until(() => heard.length >= 2);
		await write(5);
		expect(to.frames().at(-1)).toEqual({ id: 5, value: {} });
		await Promise.all(running);
		session.close();
	});

	test("are 32 unless the option says so (#675)", async () => {
		const { to, session, write } = writing();
		const running = Array.from({ length: 33 }, (_, id) => write(id));
		await until(() => to.sent.length === 33);
		expect(to.frames().filter((f) => f.problem?.status === 429)).toHaveLength(
			1,
		);
		release.resolve();
		await Promise.all(running);
		session.close();
	});

	test.each([0, 1001, 1.5, "2"])("refuses maxStreams %p (#675)", (max) => {
		expect(() => websocket({ maxStreams: max as number })).toThrow(
			"maxStreams",
		);
	});
});

test("over a real socket: parts, a cancel, and a close (#675)", async () => {
	reset();
	const server = Bun.serve<{ session?: WsSession }>({
		port: 0,
		fetch: (request, server) =>
			server.upgrade(request, { data: {} })
				? undefined
				: new Response(null, { status: 426 }),
		websocket: {
			open(ws) {
				ws.data.session = endpoint.session(ws);
			},
			message(ws, message) {
				void ws.data.session?.message(message);
			},
			close(ws) {
				ws.data.session?.close();
			},
		},
	});
	try {
		const client = new WebSocket(`ws://localhost:${server.port}`);
		const got: Frame[] = [];
		client.addEventListener("message", ({ data }) =>
			got.push(JSON.parse(String(data))),
		);
		await new Promise((resolve) => client.addEventListener("open", resolve));
		client.send(JSON.stringify(call(1)));
		await until(() => got.length === 3);
		client.send(JSON.stringify(call(2, { mode: "hangs" })));
		await until(() => got.length === 4);
		client.send(JSON.stringify({ cancel: 2 }));
		await until(() => got.length === 5);
		expect(got[4]?.problem?.status).toBe(499);
		client.send(JSON.stringify(call(3, { mode: "hangs" })));
		await until(() => got.length === 6);
		client.close();
		await until(() => seen.signals.at(-1)?.aborted === true);
	} finally {
		await server.stop(true);
	}
});
