/**
 * Runs `executorContract` against `cloudflareExecutor` on workerd: builds
 * `parent.ts`, starts workerd with a Worker Loader binding, asks the parent
 * Worker to run the cases, and stops workerd. `bun run test:mcp:workerd`
 * at the root; the CI runs it on Linux.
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
	"win32-x64": "windows-64",
};

/** The workerd binary of the platform package the `workerd` devDependency installs. */
function workerdBinary(): string {
	const platform = PLATFORMS[`${process.platform}-${process.arch}`];
	if (!platform)
		throw new Error(
			`workerd has no build for ${process.platform}-${process.arch}`,
		);
	const root = dirname(
		Bun.resolveSync("workerd/package.json", import.meta.dir),
	);
	const pkg = Bun.resolveSync(
		`@cloudflare/workerd-${platform}/package.json`,
		root,
	);
	return join(
		dirname(pkg),
		"bin",
		process.platform === "win32" ? "workerd.exe" : "workerd",
	);
}

const freePort = () => {
	const server = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: { data() {} },
	});
	const port = server.port;
	server.stop(true);
	return port;
};

const dir = await mkdtemp(join(tmpdir(), "afora-workerd-"));
const built = await Bun.build({
	entrypoints: [join(import.meta.dir, "parent.ts")],
	target: "browser",
	format: "esm",
	external: ["cloudflare:workers"],
});
if (!built.success)
	throw new AggregateError(built.logs, "parent.ts did not build");
await writeFile(
	join(dir, "parent.js"),
	await (built.outputs[0] as Blob).text(),
);
const port = freePort();
await writeFile(
	join(dir, "config.capnp"),
	`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [ (name = "main", worker = .parent) ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "main") ],
);
const parent :Workerd.Worker = (
  modules = [ (name = "parent.js", esModule = embed "parent.js") ],
  compatibilityDate = "2026-11-01",
  bindings = [ (name = "LOADER", workerLoader = ()) ],
);
`,
);
const workerd = Bun.spawn(
	[workerdBinary(), "serve", "--experimental", join(dir, "config.capnp")],
	{
		stdout: "pipe",
		stderr: "pipe",
	},
);
afterAll(async () => {
	workerd.kill("SIGKILL");
	await workerd.exited;
	await rm(dir, { recursive: true, force: true });
});

let results: { name: string; ok: boolean; error?: string }[] = [];
let failure: string | undefined;
try {
	const deadline = Date.now() + 15_000;
	for (;;) {
		try {
			const response = await fetch(`http://127.0.0.1:${port}/`, {
				signal: AbortSignal.timeout(60_000),
			});
			results = (await response.json()) as typeof results;
			break;
		} catch (error) {
			if (workerd.exitCode !== null || Date.now() > deadline) throw error;
			await Bun.sleep(100);
		}
	}
} catch (error) {
	const stderr = await new Response(workerd.stderr).text().catch(() => "");
	failure = `workerd gave no results: ${error instanceof Error ? error.message : String(error)}\n${stderr}`;
}

describe("cloudflareExecutor on workerd (#317)", () => {
	test("workerd ran the cases (#317)", () => {
		expect(failure).toBeUndefined();
		expect(results.length > 0).toBe(true);
	});
	for (const result of results) {
		test(result.name, () => {
			expect(result.error).toBeUndefined();
			expect(result.ok).toBe(true);
		});
	}
});
