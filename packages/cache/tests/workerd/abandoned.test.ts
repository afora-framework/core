/**
 * On workerd, a request whose client left never finishes what it started: the
 * requests after it must not wait for it. The binary is the one `@afora/mcp`
 * installs for its own tests.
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

/** What the Worker calls: a slow source, and a Redis whose SET is slow. */
const outside = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		if (request.url.endsWith("/slow")) {
			await Bun.sleep(1_000);
			return new Response("done");
		}
		const [name] = (await request.json()) as string[];
		if (name === "SET") await Bun.sleep(1_000);
		return Response.json({ result: name === "GET" ? null : "OK" });
	},
});

const dir = await mkdtemp(join(tmpdir(), "afora-cache-workerd-"));
const built = await Bun.build({
	entrypoints: [join(import.meta.dir, "worker.ts")],
	target: "browser",
	format: "esm",
});
await writeFile(
	join(dir, "worker.js"),
	await (built.outputs[0] as Blob).text(),
);

const running: { kill(signal: "SIGKILL"): void; exited: Promise<number> }[] =
	[];
afterAll(async () => {
	for (const workerd of running) workerd.kill("SIGKILL");
	await Promise.all(running.map((workerd) => workerd.exited));
	await outside.stop(true);
	await rm(dir, { recursive: true, force: true });
});

async function start(date: string): Promise<string> {
	const port = freePort();
	const config = join(dir, `${date}.capnp`);
	await writeFile(
		config,
		`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .worker),
    (name = "net", network = (allow = ["private", "public"])),
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const worker :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "worker.js") ],
  compatibilityDate = "${date}",
  bindings = [ (name = "OUTSIDE", text = "${outside.url.href}") ],
  globalOutbound = "net",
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
			return base;
		} catch (error) {
			if (i > 100) throw error;
			await Bun.sleep(100);
		}
	}
}

/** The answer of a request, or what ended it. */
const ask = async (url: string, ms = 4_000) => {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(ms) });
		return `${response.status} ${(await response.text()).slice(0, 80)}`;
	} catch (error) {
		return (error as Error).name;
	}
};

for (const date of ["2024-01-01", "2026-01-01"]) {
	describe(`a request that leaves, with the compatibility date ${date}`, async () => {
		const base = await start(date);
		for (const which of ["memory", "redis"]) {
			test(`while it produces, leaves the key of ${which}Cache usable (#336)`, async () => {
				const url = `${base}/${which}?k=produce`;
				expect(await ask(url, 300)).toBe("TimeoutError");
				await Bun.sleep(200);
				const later = await Promise.all([ask(url), ask(url), ask(url)]);
				expect(later).toEqual(["200 made", "200 made", "200 made"]);
				expect(await ask(url)).toBe("200 made");
			}, 20_000);
		}
		test("while it writes, leaves the key usable by remember and set (#336)", async () => {
			const url = `${base}/redis?k=write`;
			expect(await ask(url, 1_500)).toBe("TimeoutError");
			await Bun.sleep(200);
			expect(await ask(url)).toBe("200 made");
			expect(await ask(`${base}/redis/set?k=write`)).toBe("200 set");
		}, 20_000);
	});
}
