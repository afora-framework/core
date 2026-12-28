/**
 * The adapter loads and asks on workerd, against a server of this machine
 * with simulated answers. The binary is the one `@afora/mcp` installs for its
 * own tests.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chunk, completion, end, sseOf, streamed } from "../chat-fake";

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

test("it loads and answers on workerd (#491)", async () => {
	const api = Bun.serve({
		port: 0,
		hostname: "127.0.0.1",
		async fetch(request) {
			const { stream } = (await request.json()) as { stream?: true };
			return stream
				? streamed(
						sseOf([
							chunk({ content: "Par" }),
							chunk({ content: "is." }),
							...end(),
						]),
					)
				: completion({ content: "Paris." });
		},
	});
	const dir = await mkdtemp(join(tmpdir(), "afora-ai-openrouter-workerd-"));
	let workerd: ReturnType<typeof Bun.spawn> | undefined;
	afterAll(async () => {
		workerd?.kill("SIGKILL");
		await workerd?.exited;
		await api.stop(true);
		await rm(dir, { recursive: true, force: true });
	});

	const built = await Bun.build({
		entrypoints: [join(import.meta.dir, "openrouter-worker.ts")],
		target: "browser",
		format: "esm",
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
  services = [
    (name = "main", worker = .worker),
    (name = "net", network = (allow = ["private", "public"])),
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const worker :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "worker.js") ],
  compatibilityDate = "2024-01-01",
  bindings = [ (name = "OUTSIDE", text = "${api.url.href}") ],
  globalOutbound = "net",
);
`,
	);
	workerd = Bun.spawn([workerdBinary(), "serve", join(dir, "config.capnp")], {
		stdout: "ignore",
		stderr: "ignore",
	});
	const base = `http://127.0.0.1:${port}`;
	for (let i = 0; ; i++) {
		try {
			await fetch(`${base}/ping`);
			break;
		} catch (error) {
			if (i > 100) throw error;
			await Bun.sleep(100);
		}
	}
	const response = await fetch(base);
	expect(await response.text()).toBe("Paris.|Paris.");
}, 30_000);
