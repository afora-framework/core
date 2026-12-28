/**
 * `access.flag` in every sink: the same application served by each, with its
 * flag off, on and with a provider that fails (#373).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { flagOf } from "../../src/core/flags/flag";
import { inMemoryFlags } from "../../src/core/flags/providers";
import { operationToolsOf } from "../../src/core/output/operation-tools";
import { memoryQueue, messages } from "../../src/experimental";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	outputOf,
	type Principal,
	useCaseOf,
} from "../../src/index";
import { Delivery, deliveriesOf } from "../../src/std/delivery";
import { BooleanProperty } from "../../src/std/properties/primitives";
import { manualClock } from "../../src/testing/index";

// Imported by a path the type check does not follow: the packages are checked
// with their own settings, where `@afora/core` is this source.
const sinkOf = async (path: string, name: string) =>
	(await import(`../../packages/${path}`))[name] as (
		options: object,
		hooks?: object,
	) => unknown;

const elysia = await sinkOf("elysia/src/index.ts", "elysia");
const express = await sinkOf("express/src/index.ts", "express");
const fastify = await sinkOf("fastify/src/index.ts", "fastify");
const hono = await sinkOf("hono/src/index.ts", "hono");
const mcpTools = await sinkOf("mcp/src/sink.ts", "mcpTools");
const websocket = await sinkOf("ws/src/index.ts", "websocket");
const wsHub = (await sinkOf("ws/src/index.ts", "wsHub")) as unknown as () => {
	publish(topic: string, message: string): void;
};

const reports = flagOf({
	name: "secretReports",
	field: BooleanProperty,
	default: false,
});

type Flag = "off" | "on" | "failing" | "unreadable";
type Kind = "guarded" | "open" | "scoped";

const Empty = blueprintOf(() => ({}));
const Done = blueprintOf((ctx) => ({ ran: ctx.boolean }));

const ana: Principal = { subject: "ana", scopes: [] };
const principalOf = (user: string | undefined) =>
	user === undefined ? null : ana;

/** A provider that fails, or whose rules cannot be read; none otherwise. */
const brokenProvider = (state: Flag) => {
	if (state === "failing") {
		return {
			rulesOf: async (): Promise<undefined> => {
				throw new Error("down");
			},
		};
	}
	return state === "unreadable"
		? { rulesOf: async () => null as never }
		: undefined;
};

/** The application with its flag as `state` says, and what each use case ran. */
function appOf(state: Flag) {
	const ran: string[] = [];
	const flags = inMemoryFlags();
	const useCase = (name: Kind, access: object) => {
		class Served extends useCaseOf({
			name,
			blueprint: Empty,
			response: Done,
			route: { method: "post", path: `/${name}` },
			access: access as never,
		}) {
			async execute() {
				ran.push(name);
				return { ran: true };
			}
		}
		return Served;
	};
	const guarded = useCase("guarded", { flag: "secretReports" });
	const open = useCase("open", { public: true, flag: "secretReports" });
	const scoped = useCase("scoped", { scopes: ["admin"] });
	const Things = commandOf({
		name: "Things",
		useCases: { guarded, open, scoped },
	});
	const app = applicationOf({
		name: `flags-${state}`,
		flags: { secretReports: reports },
		flagProvider: brokenProvider(state) ?? flags,
		useCases: { guarded, open, scoped },
		commands: { Things },
	});
	const ready =
		state === "on"
			? flags.save(reports, { rules: [{ value: true }] })
			: Promise.resolve();
	return { app, ran, ready, Things: app.commands.Things };
}

/** What a sink answered: the status, and the body it sent. */
interface Answer {
	readonly status: number;
	readonly body: string;
}

type Call = (kind: Kind, user: string | undefined) => Promise<Answer>;
type Command = ReturnType<typeof appOf>["Things"];

const authenticator = ({
	header,
}: {
	header(name: string): string | undefined;
}) => principalOf(header("x-user"));

const headersOf = (user: string | undefined): Record<string, string> =>
	user === undefined ? {} : { "x-user": user };

const built = (command: Command, stage: unknown) =>
	outputOf({
		name: "Things",
		commands: [command],
		pipe: [stage as never],
	}).build() as never;

const closers: (() => void)[] = [];
afterAll(() => {
	for (const close of closers) close();
});

const answered = async (response: Response): Promise<Answer> => ({
	status: response.status,
	body: await response.text(),
});

const fromValue = (reply: object): Answer => ({
	status: (reply as { problem?: { status: number } }).problem?.status ?? 200,
	body: JSON.stringify(reply),
});

/** Every sink that calls an operation for a caller. */
const SINKS: Record<string, (command: Command) => Call> = {
	hono: (command) => {
		const served = built(command, hono({}, { authenticator })) as {
			request(path: string, init: RequestInit): Promise<Response>;
		};
		return async (kind, user) =>
			answered(
				await served.request(`/${kind}`, {
					method: "POST",
					headers: headersOf(user),
				}),
			);
	},
	fastify: (command) => {
		const served = built(command, fastify({}, { authenticator })) as {
			inject(request: object): Promise<{ statusCode: number; body: string }>;
		};
		return async (kind, user) => {
			const { statusCode, body } = await served.inject({
				method: "POST",
				url: `/${kind}`,
				headers: headersOf(user),
			});
			return { status: statusCode, body };
		};
	},
	express: (command) => {
		const served = built(command, express({}, { authenticator })) as {
			listen(port: number): {
				address(): { port: number };
				close(): void;
			};
		};
		const server = served.listen(0);
		closers.push(() => server.close());
		return async (kind, user) =>
			answered(
				await fetch(`http://127.0.0.1:${server.address().port}/${kind}`, {
					method: "POST",
					headers: headersOf(user),
				}),
			);
	},
	elysia: (command) => {
		const served = built(command, elysia({}, { authenticator })) as {
			handle(request: Request): Promise<Response>;
		};
		return async (kind, user) =>
			answered(
				await served.handle(
					new Request(`http://localhost/${kind}`, {
						method: "POST",
						headers: headersOf(user),
					}),
				),
			);
	},
	websocket: (command) => {
		const endpoint = built(command, websocket({}, { authenticator })) as {
			handle(message: object, call: object): Promise<object>;
		};
		return async (kind, user) =>
			fromValue(
				await endpoint.handle(
					{ id: 1, op: `Things.${kind}` },
					{ values: headersOf(user) },
				),
			);
	},
	mcpTools: (command) => {
		const served = built(
			command,
			mcpTools({ name: "things", version: "1" }, { authenticator }),
		) as {
			call(
				name: string,
				args: object,
				extra: object,
			): Promise<{ isError?: true; content: { text: string }[] }>;
		};
		return async (kind, user) => {
			const result = await served.call(
				`things_${kind}`,
				{},
				{ values: headersOf(user) },
			);
			const body = result.content[0]?.text ?? "";
			return {
				status: result.isError ? JSON.parse(body).status : 200,
				body,
			};
		};
	},
	operationToolsOf: (command) => {
		const tools = operationToolsOf(
			outputOf({ name: "Things", commands: [command] }).operations,
		);
		return async (kind, user) =>
			fromValue(
				await tools.call(
					`things_${kind}`,
					{},
					{ principal: principalOf(user) },
				),
			);
	},
};

describe.each(Object.keys(SINKS))("access.flag through %s", (sink) => {
	const callOf = async (state: Flag) => {
		const { ran, ready, Things } = appOf(state);
		await ready;
		return { ran, call: (SINKS[sink] as (c: Command) => Call)(Things) };
	};

	test("off is the 403 of any forbidden, and nothing runs (#373)", async () => {
		const { ran, call } = await callOf("off");
		const scoped = await call("scoped", "ana");
		for (const answer of [
			await call("guarded", "ana"),
			await call("open", undefined),
		]) {
			expect(answer.status).toBe(403);
			// Of the same body as a missing scope, and it names no flag.
			expect(answer.body.replaceAll(/guarded|open/g, "scoped")).toBe(
				scoped.body,
			);
			expect(answer.body).not.toMatch(/flag|secretReports/i);
		}
		expect(ran).toEqual([]);
	});

	test("who calls is asked before the flag (#373)", async () => {
		const { call } = await callOf("off");
		expect((await call("guarded", undefined)).status).toBe(401);
	});

	test("on lets the call through (#373)", async () => {
		const { ran, call } = await callOf("on");
		expect((await call("guarded", "ana")).status).toBe(200);
		expect((await call("open", undefined)).status).toBe(200);
		expect(ran).toEqual(["guarded", "open"]);
	});

	test.each(["failing", "unreadable"] as const)(
		"a provider that is %s closes it with a 503 (#373)",
		async (state) => {
			const { ran, call } = await callOf(state);
			for (const answer of [
				await call("guarded", "ana"),
				await call("open", undefined),
			]) {
				expect(answer.status).toBe(503);
				expect(answer.body).not.toContain("secretReports");
			}
			expect(ran).toEqual([]);
		},
	);
});

/** The sinks no caller asks: a message of a queue, and a job. */
describe.each([
	["off", 0],
	["on", 1],
	["failing", 0],
	["unreadable", 0],
] as const)("access.flag %s", (state, runs) => {
	const shop = () => {
		const ran: string[] = [];
		const flags = inMemoryFlags();
		class Run extends useCaseOf({
			name: "Run",
			blueprint: Empty,
			response: Empty,
			access: { flag: "secretReports" },
		}) {
			async execute() {
				ran.push("ran");
				return {};
			}
		}
		const Deliveries = deliveriesOf();
		const backend = memoryQueue();
		const Things = commandOf({ name: "Things", useCases: { run: Run } });
		const app = applicationOf({
			name: `queued-${state}`,
			provider: inMemoryProvider(),
			entities: { Delivery },
			repositories: { Deliveries },
			useCases: { Run },
			commands: { Things },
			flags: { secretReports: reports },
			flagProvider: brokenProvider(state) ?? flags,
			delivery: { repository: Deliveries },
			queues: { orders: { backend } },
			jobs: { run: { run: Run } },
			outputs: {
				Incoming: outputOf({
					name: "Incoming",
					commands: [Things],
					pipe: [
						messages({
							queue: "orders",
							operation: "Things.run",
							principal: ana,
						}),
					],
				}),
			},
		});
		const ready =
			state === "on"
				? flags.save(reports, { rules: [{ value: true }] })
				: Promise.resolve();
		return { app, ran, ready };
	};

	test("for a job, which runs as no principal (#373)", async () => {
		const { app, ran, ready } = shop();
		await ready;
		await app.jobs.run.enqueue({});
		const outcome = await app.deliveries.drain();
		expect(outcome.done).toBe(runs);
		expect(ran).toHaveLength(runs);
	});

	test("for a message of a queue (#373)", async () => {
		const { app, ran, ready } = shop();
		await ready;
		const incoming = app.outputs.Incoming.build() as {
			handle(message: { id: string; body: string }): Promise<void>;
		};
		const handled = incoming.handle({ id: "m1", body: "{}" });
		if (runs === 1) await handled;
		else {
			await expect(handled).rejects.toMatchObject({
				name: state === "off" ? "Forbidden" : "FlagUnavailable",
			});
		}
		expect(ran).toHaveLength(runs);
	});
});

describe("access.flag of what runs again (#373)", () => {
	test("a live query ends the next time it is read after the flag goes off (#373)", async () => {
		const flags = inMemoryFlags();
		await flags.save(reports, { rules: [{ value: true }] });
		class List extends useCaseOf({
			name: "List",
			blueprint: Empty,
			response: Done,
			route: { method: "get", path: "/list" },
			access: { flag: "secretReports" },
			live: { topics: ["reports"] },
		}) {
			async execute() {
				return { ran: true };
			}
		}
		const Things = commandOf({ name: "Things", useCases: { list: List } });
		const app = applicationOf({
			name: "live-flags",
			flags: { secretReports: reports },
			flagProvider: flags,
			useCases: { List },
			commands: { Things },
		});
		const endpoint = built(
			app.commands.Things as never,
			websocket({ live: { everyMs: 10 } }, { authenticator }),
		) as {
			session(
				socket: { send(text: string): void },
				call: object,
			): { message(text: string): Promise<void>; close(): void };
		};
		const hub = wsHub();
		const sent: { end?: string }[] = [];
		const session = endpoint.session(
			{ send: (text) => sent.push(JSON.parse(text)) },
			{ hub, values: headersOf("ana") },
		);
		closers.push(() => session.close());
		await session.message(JSON.stringify({ id: 1, live: "Things.list" }));
		expect(sent).toEqual([{ id: 1, live: "1" } as never]);
		await flags.save(reports, { rules: [{ value: false }] });
		hub.publish("reports", "{}");
		while (!sent.some(({ end }) => end !== undefined)) await Bun.sleep(5);
		expect(sent.slice(1)).toEqual([{ live: "1", end: "forbidden" } as never]);
	});

	test.each([
		["for everyone", [{ value: true }], 1],
		["for one subject", [{ when: { subjects: ["ana"] }, value: true }], 0],
		["for a share of subjects", [{ percent: 100, value: true }], 0],
	] as const)(
		"a schedule reads a flag on %s as no principal (#373)",
		async (_, rules, done) => {
			const ran: string[] = [];
			const flags = inMemoryFlags();
			await flags.save(reports, { rules });
			class Run extends useCaseOf({
				name: "Run",
				blueprint: Empty,
				response: Empty,
				access: { flag: "secretReports" },
			}) {
				async execute() {
					ran.push("ran");
					return {};
				}
			}
			const clock = manualClock("2027-03-10T12:00:00.000Z");
			const Deliveries = deliveriesOf();
			const app = applicationOf({
				name: "scheduled-flags",
				provider: inMemoryProvider(),
				runtime: { clock },
				entities: { Delivery },
				repositories: { Deliveries },
				useCases: { Run },
				flags: { secretReports: reports },
				flagProvider: flags,
				delivery: { repository: Deliveries },
				jobs: { run: { run: Run, maxAttempts: 1 } },
				schedules: { nightly: { job: "run", cron: "0 3 * * *" } },
			});
			await app.deliveries.drain();
			clock.set("2027-03-11T03:00:00Z");
			const outcome = await app.deliveries.drain();
			expect(outcome.done).toBe(done);
			expect(ran).toHaveLength(done);
		},
	);
});
