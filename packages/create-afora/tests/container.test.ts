/**
 * What makes a template run in a container, checked without building
 * anything: the files a user gets, those npm ships, and how the server of a
 * template ends on a signal. The images themselves are built and run by
 * scripts/images.ts, a job of CI.
 */
import { describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Agent, get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sh } from "../scripts/project";
import { templateFiles } from "../src/copy";
import { TEMPLATE_NAMES, TEMPLATES_DIR } from "../src/templates";

const read = (template: string, file: string) =>
	readFile(join(TEMPLATES_DIR, template, file), "utf8");

describe.each(TEMPLATE_NAMES)("the container files of %s", (template) => {
	test("a project gets a Dockerfile and a .dockerignore (#680)", async () => {
		const files = (await templateFiles(join(TEMPLATES_DIR, template))).map(
			(file) => file.to,
		);
		expect(files).toContain("Dockerfile");
		expect(files).toContain(".dockerignore");
		expect(files).toContain("src/shutdown.ts");
	});

	test("its images have two stages, pinned bases and a user that is not root (#680)", async () => {
		const files = (await templateFiles(join(TEMPLATES_DIR, template))).filter(
			(file) => file.to.startsWith("Dockerfile"),
		);
		for (const { from } of files) {
			const text = await read(template, from);
			const bases = [...text.matchAll(/^FROM (\S+)/gm)].map(
				(match) => match[1],
			);
			expect(bases.length, from).toBe(2);
			for (const base of bases)
				expect(base, from).toMatch(/:\d+\.\d+\.\d+-alpine$/);
			expect(text, from).toMatch(/^USER (bun|node)$/m);
			// Bun writes NODE_ENV into a bundle unless told to leave the environment alone.
			if (text.includes("bun build"))
				expect(text, from).toContain("--env disable");
		}
	});
});

test("the npm package of create-afora holds the Dockerfiles and the ignore files (#680)", () => {
	const packed = sh(
		["bun", "pm", "pack", "--dry-run", "--ignore-scripts"],
		join(import.meta.dir, ".."),
	).output;
	for (const template of TEMPLATE_NAMES) {
		expect(packed).toContain(`templates/${template}/Dockerfile`);
		expect(packed).toContain(`templates/${template}/_dockerignore`);
	}
});

const SHUTDOWN = join(TEMPLATES_DIR, "memory/src/shutdown.ts");

/**
 * A server with the shutdown of a template: /slow takes `ms`, /stream never
 * ends, and `start` is how long the application takes to start.
 */
const script = (
	runtime: "bun" | "node",
	{ ms = 300, start = 0, stop = "" } = {},
) => `
import { createServer } from "node:http";
import { bunServer, nodeServer, onStopSignal } from ${JSON.stringify(SHUTDOWN)};
const serving = onStopSignal(1500);
console.log("starting");
await new Promise((done) => setTimeout(done, ${start}));
const stop = async () => { ${stop} console.log("stopped"); };
const slow = () => new Promise((done) => setTimeout(done, ${ms}));
if (${JSON.stringify(runtime)} === "bun") {
	const server = Bun.serve({
		port: 0,
		idleTimeout: 60,
		fetch: async (request) => {
			const path = new URL(request.url).pathname;
			if (path === "/stream") {
				return new Response(new ReadableStream({ start: (c) => c.enqueue("x") }));
			}
			if (path === "/slow") { console.log("request"); await slow(); }
			return new Response("done");
		},
	});
	serving(bunServer(server), stop);
	console.log("url " + server.url.href);
} else {
	const server = createServer(async (request, response) => {
		if (request.url === "/stream") return void response.write("x");
		if (request.url === "/slow") { console.log("request"); await slow(); }
		response.end("done");
	});
	server.listen(0, "127.0.0.1", () => {
		console.log("url http://127.0.0.1:" + server.address().port + "/");
		serving(nodeServer(server), stop);
	});
}
`;

async function started(
	runtime: "bun" | "node",
	options: Parameters<typeof script>[1] = {},
	waitFor = /url (\S+)\n/,
) {
	const dir = await mkdtemp(join(tmpdir(), "create-afora-stop-"));
	await writeFile(join(dir, "server.ts"), script(runtime, options));
	// Node gets it as Dockerfile.node would: built into one file.
	if (runtime === "node") {
		const built = sh(
			["bun", "build", "server.ts", "--target", "node", "--outfile", "s.mjs"],
			dir,
		);
		if (built.code !== 0) throw new Error(built.output);
	}
	const child = Bun.spawn(
		runtime === "bun" ? [process.execPath, "server.ts"] : ["node", "s.mjs"],
		{ cwd: dir, stdout: "pipe", stderr: "ignore" },
	);
	const reader = child.stdout.getReader();
	let out = "";
	const read = async () => {
		const { value, done } = await reader.read();
		if (!done) out += new TextDecoder().decode(value);
		return !done;
	};
	const until = async (text: RegExp) => {
		while (!text.test(out)) {
			if (!(await read())) throw new Error(`The server ended: ${out}`);
		}
	};
	await until(waitFor);
	const url = /url (\S+)/.exec(out)?.[1] ?? "";
	const end = async () => {
		const code = await child.exited;
		while (await read());
		await rm(dir, { recursive: true, force: true });
		return { code, stopped: out.includes("stopped") };
	};
	return { child, url, until, end };
}

describe.each(["bun", "node"] as const)(
	"a termination signal on %s",
	(runtime) => {
		test("lets an open request end, stops the application and exits 0 (#680)", async () => {
			const { child, url, until, end } = await started(runtime);
			const answer = fetch(`${url}slow`).then((response) => response.text());
			await until(/request/);
			child.kill("SIGTERM");
			expect(await answer).toBe("done");
			expect(await end()).toEqual({ code: 0, stopped: true });
		}, 30_000);

		test("ends while a client keeps sending on its connection (#680)", async () => {
			const { child, url, until, end } = await started(runtime);
			const agent = new Agent({ keepAlive: true, maxSockets: 1 });
			const send = (path: string) =>
				new Promise<void>((done) => {
					get(`${url}${path}`, { agent }, (response) => {
						response.resume();
						response.on("end", () => done());
					}).on("error", () => done());
				});
			const first = send("slow");
			await until(/request/);
			child.kill("SIGTERM");
			let gone = false;
			const busy = (async () => {
				await first;
				while (!gone) {
					await send("");
					await Bun.sleep(20);
				}
			})();
			expect(await end()).toEqual({ code: 0, stopped: true });
			gone = true;
			await busy;
			agent.destroy();
		}, 30_000);

		test("cuts an open stream and still stops the application (#680)", async () => {
			const { child, url, end } = await started(runtime);
			const response = await fetch(`${url}stream`);
			const reader = response.body?.getReader();
			await reader?.read();
			child.kill("SIGTERM");
			expect(await end()).toEqual({ code: 0, stopped: true });
			await reader?.cancel().catch(() => undefined);
		}, 30_000);

		test("that arrives while the application starts is not lost (#680)", async () => {
			const { child, end } = await started(runtime, { start: 300 }, /starting/);
			child.kill("SIGTERM");
			expect(await end()).toEqual({ code: 0, stopped: true });
		}, 30_000);

		test("exits 1 when the application does not stop in time (#680)", async () => {
			const { child, end } = await started(runtime, {
				stop: "await new Promise((done) => setTimeout(done, 600_000));",
			});
			child.kill("SIGTERM");
			expect(await end()).toEqual({ code: 1, stopped: false });
		}, 30_000);
	},
);

describe("the files of the templates", () => {
	test("is handled by the same file in every template (#680)", async () => {
		const [first, ...others] = await Promise.all(
			TEMPLATE_NAMES.map((template) => read(template, "src/shutdown.ts")),
		);
		for (const other of others) expect(other).toBe(first as string);
	});
});

test.each(TEMPLATE_NAMES)(
	"the .dockerignore of %s leaves out every .env, at any depth (#680)",
	async (template) => {
		const lines = (await read(template, "_dockerignore")).split("\n");
		expect(lines).toContain("**/.env");
		expect(lines).toContain("**/.env.*");
	},
);

test("the default stop limit is under the 10 s docker stop gives (#680)", async () => {
	for (const template of ["memory", "drizzle", "dynamodb"]) {
		const source = await Bun.file(
			join(TEMPLATES_DIR, template, "src/shutdown.ts"),
		).text();
		expect(source).toContain("SHUTDOWN_TIMEOUT_MS) || 9000");
	}
});
