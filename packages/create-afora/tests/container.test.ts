/**
 * What makes a template run in a container, checked without building
 * anything: the files a user gets, those npm ships, and how the server of a
 * template ends on a signal. The images themselves are built and run by
 * scripts/images.ts, a job of CI.
 */
import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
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

/** A server with the shutdown of a template, whose requests take `ms`. */
const server = (ms: number) => `
import { shutdownOn } from ${JSON.stringify(join(TEMPLATES_DIR, "memory/src/shutdown.ts"))};
const server = Bun.serve({
	port: 0,
	fetch: async () => {
		console.log("request");
		await Bun.sleep(${ms});
		return new Response("done");
	},
});
shutdownOn(() => server.stop(), () => console.log("stopped"), 1500);
console.log(server.url.href);
`;

async function start(ms: number) {
	const child = Bun.spawn([process.execPath, "-e", server(ms)], {
		stdout: "pipe",
	});
	const reader = child.stdout.getReader();
	let out = "";
	const until = async (text: string) => {
		while (!out.includes(text)) {
			const { value, done } = await reader.read();
			if (done) throw new Error(`The server ended: ${out}`);
			out += new TextDecoder().decode(value);
		}
	};
	await until("\n");
	const url = out.slice(0, out.indexOf("\n"));
	const rest = async () => {
		for (;;) {
			const { value, done } = await reader.read();
			if (done) return out;
			out += new TextDecoder().decode(value);
		}
	};
	return { child, url, until, rest };
}

describe("a termination signal", () => {
	test("lets an open request end, stops the application and exits 0 (#680)", async () => {
		const { child, url, until, rest } = await start(300);
		const answer = fetch(url).then((response) => response.text());
		await until("request");
		child.kill("SIGTERM");
		expect(await answer).toBe("done");
		expect(await rest()).toContain("stopped");
		expect(await child.exited).toBe(0);
	}, 20_000);

	test("ends the process after the time limit when a request does not end (#680)", async () => {
		const { child, url, until } = await start(600_000);
		const answer = fetch(url).then(
			() => "answered",
			() => "dropped",
		);
		await until("request");
		child.kill("SIGTERM");
		expect(await child.exited).toBe(1);
		expect(await answer).toBe("dropped");
	}, 20_000);

	test("is handled by the same file in every template (#680)", async () => {
		const [first, ...others] = await Promise.all(
			TEMPLATE_NAMES.map((template) => read(template, "src/shutdown.ts")),
		);
		for (const other of others) expect(other).toBe(first as string);
	});
});
