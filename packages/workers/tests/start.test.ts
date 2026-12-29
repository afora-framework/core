import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	ExceptionLayers,
	environmentOf,
	exceptionOf,
	InvalidApplicationEnvironment,
	InvalidEnvironment,
	inMemoryProvider,
	providerFrom,
	resetApplication,
} from "@afora/core";
import {
	type ExecutionContextLike,
	type FetchApp,
	type WorkerHandler,
	type WorkerOptions,
	workerOf,
} from "../src/index";

type Factory = (app: FetchApp, options: WorkerOptions) => WorkerHandler;

const app: FetchApp = { fetch: () => new Response("ok") };

/** A context that keeps what it was asked to wait for. */
const contextOf = () => {
	const waited: Promise<unknown>[] = [];
	const ctx: ExecutionContextLike = {
		waitUntil: (promise) => void waited.push(promise),
	};
	return { ctx, waited };
};

const get = (worker: WorkerHandler, env: unknown = {}) =>
	worker.fetch(new Request("https://example.com/"), env, contextOf().ctx);

const deferred = () => {
	let resolve = () => {};
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
};

/** The lines of `console.error`, as one string per call. */
let logged: string[] = [];
let errors: { mockRestore(): void };
beforeEach(() => {
	logged = [];
	errors = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
		logged.push(args.map((arg) => Bun.inspect(arg)).join(" "));
	});
});

const running: { stop(): unknown }[] = [];
afterEach(async () => {
	errors.mockRestore();
	for (const application of running.splice(0)) await application.stop();
	resetApplication();
});

/** A fresh application: its environments read `variables`, its provider `connect`. */
const applicationWith = (
	variables: Record<string, string | undefined>,
	connect: () => unknown = () => {},
) => {
	const Database = environmentOf(
		blueprintOf((ctx) => ({ DATABASE_URL: ctx.url })),
		{ source: () => variables },
	);
	const Mail = environmentOf(
		blueprintOf((ctx) => ({ FROM: ctx.email, PORT: ctx.integer })),
		{ source: () => variables },
	);
	let starts = 0;
	const application = applicationOf({
		name: "app",
		environments: { Database, Mail },
		provider: providerFrom(Database, async () => {
			await connect();
			return inMemoryProvider();
		}),
	});
	running.push(application);
	return {
		application,
		starts: () => starts,
		start: {
			start: () => {
				starts++;
				return application.start();
			},
		},
	};
};

const VALID = {
	DATABASE_URL: "https://db.example.com",
	FROM: "team@example.com",
	PORT: "25",
};

const PROBLEM = {
	type: "about:blank",
	title: "Internal Server Error",
	status: 500,
};

const isProblem = async (response: Response, variables?: string[]) => {
	expect(response.status).toBe(500);
	expect(response.headers.get("content-type")).toBe("application/problem+json");
	expect(response.headers.get("cache-control")).toBe("no-store");
	expect(await response.json()).toEqual(
		variables === undefined ? PROBLEM : { ...PROBLEM, variables },
	);
};

const startsOnce = async (factory: Factory) => {
	let connections = 0;
	const { start, starts } = applicationWith({ ...VALID }, async () => {
		connections++;
		await Bun.sleep(5);
	});
	const worker = factory(app, { start });
	const responses = await Promise.all(
		Array.from({ length: 50 }, () => get(worker)),
	);
	expect(responses.map((response) => response.status)).toEqual(
		Array.from({ length: 50 }, () => 200),
	);
	await get(worker);
	expect(starts()).toBe(1);
	expect(connections).toBe(1);
};

const leaksNothing = async (factory: Factory) => {
	const { start } = applicationWith({ ...VALID }, () => {
		throw new Error("cannot connect to postgres://admin:hunter2@db/notes");
	});
	let called = false;
	const worker = factory(
		{
			fetch: () => {
				called = true;
				return new Response("ok");
			},
		},
		{ start },
	);
	const response = await get(worker);
	const body = await response.clone().text();
	expect(body).not.toContain("hunter2");
	expect(body).not.toContain("cannot connect");
	await isProblem(response);
	expect(called).toBe(false);
	expect(logged).toHaveLength(1);
	expect(logged[0]).not.toContain("hunter2");
	expect(logged[0]).not.toContain("cannot connect");
};

describe("the start", () => {
	test("starts once across 50 concurrent requests (#337)", () =>
		startsOnce(workerOf));

	test("a request waits with waitUntil, and none once started (#337)", async () => {
		const { start } = applicationWith({ ...VALID });
		const worker = workerOf(app, { start });
		const first = contextOf();
		await worker.fetch(new Request("https://example.com/"), {}, first.ctx);
		const second = contextOf();
		await worker.fetch(new Request("https://example.com/"), {}, second.ctx);
		expect(first.waited).toHaveLength(1);
		expect(second.waited).toHaveLength(0);
	});

	test("a failed start is a 500 and the next request retries (#337)", async () => {
		const variables: Record<string, string | undefined> = { ...VALID };
		delete variables.DATABASE_URL;
		const { start, starts } = applicationWith(variables);
		const worker = workerOf(app, { start });

		const both = await Promise.all([get(worker), get(worker)]);
		for (const response of both) await isProblem(response, ["DATABASE_URL"]);
		expect(starts()).toBe(1);
		expect(logged).toHaveLength(1);

		variables.DATABASE_URL = VALID.DATABASE_URL;
		const response = await get(worker);
		expect(response.status).toBe(200);
		expect(starts()).toBe(2);
	});

	test("the 500 names the variables and holds no value (#337)", async () => {
		const { start } = applicationWith({
			DATABASE_URL: "s3cret-url",
			PORT: "s3cret-port",
		});
		const response = await get(workerOf(app, { start }));
		await isProblem(response, ["DATABASE_URL", "FROM", "PORT"]);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toContain("InvalidApplicationEnvironment");
		for (const name of ["DATABASE_URL", "FROM", "PORT"]) {
			expect(logged[0]).toContain(name);
		}
		for (const absent of ["s3cret", "Database", "Mail"]) {
			expect(logged[0]).not.toContain(absent);
		}
	});

	test("an environment loaded by another start names its variables too (#337)", async () => {
		const Env = environmentOf(
			blueprintOf((ctx) => ({ B: ctx.string, A: ctx.string })),
			{ source: () => ({}) },
		);
		const worker = workerOf(app, { start: { start: () => Env.load() } });
		await isProblem(await get(worker), ["A", "B"]);
		expect(logged[0]).toContain("InvalidEnvironment");
	});

	test("a provider error leaks nothing in the body or the console (#337)", () =>
		leaksNothing(workerOf));

	const failingWith = (error: unknown) =>
		workerOf(app, { start: { start: () => Promise.reject(error) } });

	const Wrapper = exceptionOf({
		layer: ExceptionLayers.UseCase,
		name: "KeyRingFailed",
		message: "no key ring",
	});
	const causes = {
		InvalidEnvironment: new InvalidEnvironment({
			source: "environment",
			details: { keys: ["A"] },
		}),
		InvalidApplicationEnvironment: new InvalidApplicationEnvironment({
			source: "app",
			details: { environments: { Env: ["A"] } },
		}),
	};

	for (const [kind, cause] of Object.entries(causes)) {
		test(`an exception over ${kind} publishes none of its details (#337)`, async () => {
			const secret = "sk_live_SECRET";
			const wrapped = [
				new Wrapper({
					source: "p",
					details: { keys: [secret], environments: { e: [secret] } } as never,
					cause,
				}),
				cause.propagate({
					layer: ExceptionLayers.UseCase,
					source: "p",
					name: "Outer",
					details: { keys: [secret], environments: { e: [secret] } },
				}),
				new Wrapper({ source: "p", cause }),
			];
			for (const error of wrapped)
				await isProblem(await get(failingWith(error)));
			expect(logged).toHaveLength(3);
			expect(logged.join()).not.toContain(secret);
		});
	}

	test("an environment error passed to an upper layer still names its variables (#337)", async () => {
		const error = causes.InvalidEnvironment.propagate({
			layer: ExceptionLayers.UseCase,
			source: "p",
		});
		await isProblem(await get(failingWith(error)), ["A"]);
	});

	test("only strings that are not empty are names of variables (#337)", async () => {
		const error = new InvalidEnvironment({
			source: "environment",
			details: { keys: ["B", "", 1, { url: "s3cret" }, null, "A"] as never },
		});
		await isProblem(await get(failingWith(error)), ["A", "B"]);
	});

	test("a name that is not a plain identifier is not logged (#337)", async () => {
		const throwing = new Error("s3cret");
		Object.defineProperty(throwing, "name", {
			get: () => {
				throw new Error("s3cret");
			},
		});
		const odd = [
			"Error\nforged s3cret",
			"postgres://admin:s3cret@db",
			"a".repeat(101),
			"",
			Symbol("s3cret"),
			{ toString: () => "s3cret" },
		].map((name) => Object.assign(new Error("s3cret"), { name }));
		for (const error of [...odd, throwing]) {
			await isProblem(await get(failingWith(error)));
		}
		expect(logged).toHaveLength(odd.length + 1);
		for (const line of logged) {
			expect(line).toContain("the start failed: UnknownError");
			expect(line).not.toContain("s3cret");
		}
	});

	test("an error that cannot be read is still a 500 (#337)", async () => {
		const trapped = new Proxy(new Error("s3cret"), {
			getPrototypeOf: () => {
				throw new Error("s3cret");
			},
		});
		const unreadable = new InvalidEnvironment({
			source: "environment",
			details: { keys: ["A"] },
		});
		Object.defineProperty(unreadable, "details", {
			get: () => {
				throw new Error("s3cret");
			},
		});
		for (const error of [trapped, unreadable]) {
			await isProblem(await get(failingWith(error)));
		}
		expect(logged.join()).not.toContain("s3cret");
	});

	test("a thrown value that is not an error is not printed (#337)", async () => {
		const worker = workerOf(app, {
			start: {
				start: () => Promise.reject("postgres://admin:hunter2@db/notes"),
			},
		});
		await isProblem(await get(worker));
		expect(logged).toHaveLength(1);
		expect(logged[0]).not.toContain("hunter2");
	});

	test("a hung start answers 500 to each waiter and is not started twice (#337)", async () => {
		const connected = deferred();
		const { start, starts } = applicationWith(
			{ ...VALID },
			() => connected.promise,
		);
		const worker = workerOf(app, { start, startTimeoutMs: 20 });

		const both = await Promise.all([get(worker), get(worker)]);
		for (const response of both) await isProblem(response);
		await isProblem(await get(worker));
		expect(starts()).toBe(1);
		expect(logged).toHaveLength(1);
		expect(logged[0]).toContain("StartTimedOut");

		connected.resolve();
		expect((await get(worker)).status).toBe(200);
		expect(starts()).toBe(1);
	});

	test("a second env is not re-read (#337)", async () => {
		process.env.WORKERS_337_SECOND = "first";
		try {
			const Env = environmentOf(
				blueprintOf((ctx) => ({ WORKERS_337_SECOND: ctx.string })),
			);
			const application = applicationOf({
				name: "app",
				environments: { Env },
			});
			running.push(application);
			const seen: unknown[] = [];
			const worker = workerOf(
				{
					fetch: (_request, env) => {
						seen.push(env);
						return new Response();
					},
				},
				{ start: application },
			);
			const first = { WORKERS_337_SECOND: "first" };
			const second = { WORKERS_337_SECOND: "second" };
			await get(worker, first);
			process.env.WORKERS_337_SECOND = "second";
			await get(worker, second);
			expect(application.get(Env).WORKERS_337_SECOND).toBe("first");
			expect(seen[0]).toBe(first);
			expect(seen[1]).toBe(second);
		} finally {
			delete process.env.WORKERS_337_SECOND;
		}
	});

	test("without the platform flag the console says which flag is missing (#337)", async () => {
		const failing = () => {
			const Env = environmentOf(
				blueprintOf((ctx) => ({
					WORKERS_337_URL: ctx.string,
					WORKERS_337_KEY: ctx.string,
				})),
			);
			return workerOf(app, { start: { start: () => Env.load() } });
		};
		const env = { WORKERS_337_URL: "s3cret", BUCKET: {} };

		await isProblem(await get(failing(), env), [
			"WORKERS_337_KEY",
			"WORKERS_337_URL",
		]);
		expect(logged[0]).toContain("nodejs_compat");
		expect(logged[0]).toContain("2025-04-01");
		expect(logged[0]).not.toContain("s3cret");

		// The platform filled `process.env`: the variable is only missing.
		process.env.WORKERS_337_URL = "s3cret";
		try {
			await get(failing(), env);
			expect(logged[1]).not.toContain("nodejs_compat");
		} finally {
			delete process.env.WORKERS_337_URL;
		}
		// No string binding to look for.
		await get(failing(), { BUCKET: {} });
		expect(logged[2]).not.toContain("nodejs_compat");
	});
});

// Two wrong handlers, to see that the tests above can fail.
describe("negative controls", () => {
	const leaking: Factory = (inner, { start }) => ({
		async fetch(request, env, ctx) {
			try {
				await start?.start();
			} catch (error) {
				const detail = (error as Error).message;
				console.error(detail);
				return Response.json(
					{ ...PROBLEM, detail },
					{ status: 500, headers: { "cache-control": "no-store" } },
				);
			}
			return inner.fetch(request, env, ctx);
		},
	});
	const unmemoized: Factory = (inner, { start }) => ({
		async fetch(request, env, ctx) {
			await start?.start();
			return inner.fetch(request, env, ctx);
		},
	});

	test("error.message in detail fails the leak test (#337)", async () => {
		await expect(leaksNothing(leaking)).rejects.toThrow("hunter2");
	});

	test("a start per request fails the once test (#337)", async () => {
		await expect(startsOnce(unmemoized)).rejects.toThrow("Expected: 1");
	});
});
