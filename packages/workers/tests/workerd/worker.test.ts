/**
 * The package in workerd, where a module worker runs. The binary is the one
 * `@afora/mcp` installs for its own tests.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const PLATFORMS: Record<string, string> = {
	"darwin-arm64": "darwin-arm64",
	"darwin-x64": "darwin-64",
	"linux-arm64": "linux-arm64",
	"linux-x64": "linux-64",
};

function workerdBinary(): string {
	const platform = PLATFORMS[`${process.platform}-${process.arch}`];
	const mcp = join(import.meta.dir, "../../../mcp");
	const root = dirname(Bun.resolveSync("workerd/package.json", mcp));
	const manifest = `@cloudflare/workerd-${platform}/package.json`;
	return join(dirname(Bun.resolveSync(manifest, root)), "bin/workerd");
}

const freePort = () => {
	const server = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: { data() {} },
	});
	const { port } = server;
	server.stop(true);
	return port;
};

/** What the worker called, as `<isolate>/<what>`. */
const calls: string[] = [];
/** What the next `connect` of an isolate does in place of succeeding. */
const next = new Map<string, () => Promise<Response>>();

const outside = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		const [, isolate, what] = new URL(request.url).pathname.split("/");
		calls.push(`${isolate}/${what}`);
		// A start that takes a while.
		if (what === "connect") {
			const planned = next.get(isolate as string);
			next.delete(isolate as string);
			if (planned !== undefined) return planned();
			await Bun.sleep(1_000);
		}
		return new Response("done");
	},
});

const callsOf = (isolate: string, what: string) =>
	calls.filter((call) => call === `${isolate}/${what}`).length;

const dir = await mkdtemp(join(tmpdir(), "afora-workers-workerd-"));
for (const name of ["worker", "elysia"]) {
	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, `${name}.ts`)],
		target: "browser",
		format: "esm",
	});
	await writeFile(
		join(dir, `${name}.js`),
		await (built.outputs[0] as Blob).text(),
	);
}

const running: { kill(signal: "SIGKILL"): void; exited: Promise<number> }[] =
	[];
afterAll(async () => {
	for (const workerd of running) workerd.kill("SIGKILL");
	await Promise.all(running.map((workerd) => workerd.exited));
	await outside.stop(true);
	await rm(dir, { recursive: true, force: true });
});

let isolates = 0;

/** A new workerd, so a new isolate with an application not yet started. */
async function start(date: string, module = "worker") {
	const isolate = `i${++isolates}`;
	const port = freePort();
	const config = join(dir, `${isolate}.capnp`);
	await writeFile(
		config,
		`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .worker),
    (name = "greeter", worker = .greeter),
    (name = "net", network = (allow = ["private", "public"])),
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const worker :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "${module}.js") ],
  compatibilityDate = "${date}",
  compatibilityFlags = ["nodejs_compat"],
  bindings = [
    (name = "DATABASE_URL", text = "https://db.example.com"),
    (name = "OUTSIDE", text = "${outside.url.href}${isolate}/"),
    (name = "GREETER", service = "greeter"),
  ],
  globalOutbound = "net",
);
const greeter :Workerd.Worker = (
  serviceWorkerScript = "addEventListener('fetch', (event) => event.respondWith(new Response('hello')))",
  compatibilityDate = "${date}",
);
`,
	);
	running.push(
		Bun.spawn([workerdBinary(), "serve", config], {
			stdout: "ignore",
			stderr: "ignore",
		}),
	);
	const base = `http://127.0.0.1:${port}`;
	for (let i = 0; ; i++) {
		try {
			await fetch(`${base}/ping`);
			return { isolate, base, url: `${base}/read` };
		} catch (error) {
			if (i > 100) throw error;
			await Bun.sleep(100);
		}
	}
}

/** The status and the body of a request, or the name of what ended it. */
const ask = async (
	url: string,
	{ ms = 5_000, headers = {} as Record<string, string> } = {},
) => {
	try {
		const response = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(ms),
		});
		return { status: response.status, body: await response.json() };
	} catch (error) {
		return (error as Error).name;
	}
};

const OK = {
	status: 200,
	body: { database: "https://db.example.com", greeting: "hello" },
};

/** The problem of a start that failed for no variable. */
const FAILED = {
	status: 500,
	body: { type: "about:blank", title: "Internal Server Error", status: 500 },
};

const until = async (done: () => boolean) => {
	for (let i = 0; i < 100 && !done(); i++) await Bun.sleep(20);
};

/** The first date with `process.env` filled, and a current one. */
const FLOOR = "2025-04-01";
const CURRENT = "2026-12-01";

describe("workerOf in workerd", () => {
	test("in workerd a missing variable is a 500 and the next request succeeds (#337)", async () => {
		const { isolate, url } = await start(CURRENT);
		const headers = { "x-without": "DATABASE_URL" };
		expect(await ask(url, { headers })).toEqual({
			status: 500,
			body: {
				type: "about:blank",
				title: "Internal Server Error",
				status: 500,
				variables: ["DATABASE_URL"],
			},
		});
		expect(callsOf(isolate, "connect")).toBe(0);
		expect(await ask(url)).toEqual(OK);
		expect(callsOf(isolate, "connect")).toBe(1);
	}, 20_000);

	for (const date of [FLOOR, CURRENT]) {
		describe(`with the compatibility date ${date}`, () => {
			test("in workerd an environment reads the bindings through process.env (#337)", async () => {
				const { url } = await start(date);
				expect(await ask(url)).toEqual(OK);
			}, 20_000);

			test("in workerd the app starts once and a service sees the bindings (#337)", async () => {
				const { isolate, url } = await start(date);
				const together = await Promise.all(
					Array.from({ length: 10 }, () => ask(url)),
				);
				expect(together).toEqual(Array.from({ length: 10 }, () => OK));
				expect(await ask(url)).toEqual(OK);
				expect(callsOf(isolate, "connect")).toBe(1);
				// What `ctx.waitUntil` sends after each response.
				await until(() => callsOf(isolate, "deferred") === 11);
				expect(callsOf(isolate, "deferred")).toBe(11);
			}, 20_000);

			test("in workerd requests that arrive during start all succeed, also when the first client leaves (#337)", async () => {
				const { isolate, url } = await start(date);
				const first = ask(url, { ms: 300 });
				await until(() => callsOf(isolate, "connect") === 1);
				const during = Promise.all([ask(url), ask(url), ask(url)]);
				expect(await first).toBe("TimeoutError");
				expect(await during).toEqual([OK, OK, OK]);
				expect(await ask(url)).toEqual(OK);
				expect(callsOf(isolate, "connect")).toBe(1);
			}, 20_000);

			test("in workerd a start outlives its first client when nobody else waits for it (#893)", async () => {
				const { isolate, url } = await start(date);
				next.set(isolate, async () => {
					await Bun.sleep(2_000);
					return new Response("done");
				});
				expect(await ask(url, { ms: 300 })).toBe("TimeoutError");
				// The start ends with no request open.
				await Bun.sleep(3_000);
				expect(await ask(url)).toEqual(OK);
				expect(callsOf(isolate, "connect")).toBe(1);
			}, 20_000);

			test("in workerd a failed start answers each waiter and the next request tries again (#337)", async () => {
				const { isolate, url } = await start(date);
				next.set(isolate, async () => {
					await Bun.sleep(1_000);
					return new Response("down", { status: 503 });
				});
				const first = ask(url, { ms: 300 });
				await until(() => callsOf(isolate, "connect") === 1);
				const during = Promise.all(Array.from({ length: 5 }, () => ask(url)));
				expect(await first).toBe("TimeoutError");
				expect(await during).toEqual(Array.from({ length: 5 }, () => FAILED));
				expect(callsOf(isolate, "connect")).toBe(1);
				expect(await ask(url)).toEqual(OK);
				expect(callsOf(isolate, "connect")).toBe(2);
			}, 20_000);

			test("in workerd a hung start answers each waiter and is not started twice (#337)", async () => {
				const { isolate, url } = await start(date);
				let connect = () => {};
				const held = new Promise<Response>((resolve) => {
					connect = () => resolve(new Response("done"));
				});
				next.set(isolate, () => held);
				const headers = { "x-impatient": "yes" };
				const waiters = await Promise.all(
					Array.from({ length: 5 }, () => ask(url, { headers })),
				);
				expect(waiters).toEqual(Array.from({ length: 5 }, () => FAILED));
				expect(await ask(url, { headers })).toEqual(FAILED);
				expect(callsOf(isolate, "connect")).toBe(1);
				connect();
				expect(await ask(url)).toEqual(OK);
				expect(callsOf(isolate, "connect")).toBe(1);
			}, 20_000);
		});
	}

	// `precompile` builds its functions while the worker loads, which workerd
	// allows from this date on.
	for (const date of ["2025-06-01", CURRENT]) {
		test(`in workerd the Elysia output answers with the date ${date} (#337)`, async () => {
			const { base, url } = await start(date, "elysia");
			const database = "https://db.example.com";
			expect(await ask(url)).toEqual({ status: 200, body: { database } });
			const post = async (body: unknown) => {
				const response = await fetch(`${base}/notes`, {
					method: "post",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
					signal: AbortSignal.timeout(5_000),
				});
				return { status: response.status, body: await response.json() };
			};
			expect(await post({ title: "first" })).toEqual({
				status: 200,
				body: { title: "first", database },
			});
			expect(await post({ title: 1 })).toMatchObject({
				status: 400,
				body: { issues: [{ path: ["title"] }] },
			});
		}, 20_000);
	}
});
