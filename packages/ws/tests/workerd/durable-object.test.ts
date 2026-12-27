/**
 * The recipe for a Durable Object on workerd: builds `worker.ts`, starts
 * workerd, asks the object to run `hubContract`, and follows a topic over a
 * real socket. The binary is the one `@afora/mcp` installs for its own tests.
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

const dir = await mkdtemp(join(tmpdir(), "afora-ws-workerd-"));
const built = await Bun.build({
	entrypoints: [join(import.meta.dir, "worker.ts")],
	target: "browser",
	format: "esm",
	external: ["cloudflare:workers"],
});
await writeFile(
	join(dir, "worker.js"),
	await (built.outputs[0] as Blob).text(),
);
const port = freePort();
await writeFile(
	join(dir, "config.capnp"),
	`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .worker) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const worker :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "worker.js") ],
  compatibilityDate = "2026-11-01",
  bindings = [ (name = "REALTIME", durableObjectNamespace = "Realtime") ],
  durableObjectNamespaces = [ (className = "Realtime", uniqueKey = "afora-ws") ],
  durableObjectStorage = (inMemory = void),
);
`,
);
const workerd = Bun.spawn(
	[workerdBinary(), "serve", "--experimental", join(dir, "config.capnp")],
	{ stdout: "ignore", stderr: "pipe" },
);
afterAll(async () => {
	workerd.kill("SIGKILL");
	await workerd.exited;
	await rm(dir, { recursive: true, force: true });
});

let results: { name: string; error?: string }[] = [];
let failure: string | undefined;
const deadline = Date.now() + 15_000;
for (;;) {
	try {
		const response = await fetch(`http://127.0.0.1:${port}/kit`, {
			signal: AbortSignal.timeout(30_000),
		});
		const text = await response.text();
		if (!response.ok) failure = `workerd answered ${response.status}: ${text}`;
		else results = JSON.parse(text);
		break;
	} catch (error) {
		if (workerd.exitCode === null && Date.now() < deadline) {
			await Bun.sleep(100);
			continue;
		}
		workerd.kill("SIGKILL");
		failure = `${error}\n${await new Response(workerd.stderr).text()}`;
		break;
	}
}

describe("the recipe for a Durable Object, on workerd", () => {
	test("workerd ran hubContract (#673)", () => {
		expect(failure).toBeUndefined();
		expect(results.length).toBeGreaterThan(5);
	});
	for (const { name, error } of results) {
		test(name, () => expect(error).toBeUndefined());
	}

	test("a command called on one socket reaches another through the object (#673)", async () => {
		const open = async () => {
			const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
			const received: Record<string, unknown>[] = [];
			socket.addEventListener("message", (event) => {
				received.push(JSON.parse(String(event.data)));
			});
			await new Promise((resolve) => socket.addEventListener("open", resolve));
			return { socket, received };
		};
		const [watcher, writer] = [await open(), await open()];
		watcher.socket.send(JSON.stringify({ id: 1, subscribe: "tasks" }));
		while (watcher.received.length < 1) await Bun.sleep(5);
		writer.socket.send(
			JSON.stringify({ id: 2, op: "Tasks.create", input: { title: "Live" } }),
		);
		while (watcher.received.length < 2) await Bun.sleep(5);
		expect(watcher.received[1]).toMatchObject({
			topic: "tasks",
			event: { name: "task.created", entity: { title: "Live" } },
		});
		watcher.socket.close();
		writer.socket.close();
	});
});
