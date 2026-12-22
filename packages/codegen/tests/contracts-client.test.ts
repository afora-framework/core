import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { outputOf } from "@afora/core";
import { contractsDocumentOf } from "@afora/core/adapters";
import { Value } from "typebox/value";
import {
	generate,
	generateClient,
	InvalidSpecError,
	validateSpec,
} from "../src";
import type { Spec } from "../src/spec/types";
import { ABSENT, servedContracts } from "./contracts-fixture";
import { makeProject, removeProject, run } from "./project";
import { AccountsApp } from "./roundtrip/apps/accounts";
import { SchoolApp } from "./roundtrip/apps/school";
import { StorefrontApp } from "./roundtrip/apps/storefront";

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const SCHEMA = JSON.parse(
	await readFile(resolve(import.meta.dir, "../afora.schema.json"), "utf8"),
);

const dirs: string[] = [];
async function temp() {
	const dir = await makeProject([]);
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(dirs.splice(0).map(removeProject));
});

/** A server answering each path with the body and type given for it. */
const answers = new Map<string, { body: string; type?: string }>();
const server = Bun.serve({
	port: 0,
	async fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname === "/slow") {
			await Bun.sleep(3_000);
			return Response.json({ version: 1 });
		}
		if (pathname === "/stalled") {
			// The headers at once, then a body that never ends.
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('{"version":1,'));
					},
				}),
				{ headers: { "content-type": "application/json" } },
			);
		}
		if (pathname === "/endless") {
			// Chunked, with no content-length, past any limit.
			let sent = 0;
			return new Response(
				new ReadableStream({
					pull(controller) {
						if (sent++ > 1_000) controller.close();
						else controller.enqueue(new Uint8Array(1_024).fill(32));
					},
				}),
				{ headers: { "content-type": "application/json" } },
			);
		}
		if (pathname === "/to-file") {
			return new Response(null, {
				status: 302,
				headers: { location: "file:///etc/hosts" },
			});
		}
		const answer = answers.get(pathname);
		if (!answer) return new Response("missing", { status: 404 });
		return new Response(answer.body, {
			headers: { "content-type": answer.type ?? "application/json" },
		});
	},
});
afterAll(() => server.stop(true));
const urlOf = (path: string) => `http://127.0.0.1:${server.port}${path}`;

const all = servedContracts({ contracts: { access: "all" } });

describe("the served contracts are a spec (#311)", () => {
	test("validate against afora.schema.json and validateSpec (#311)", () => {
		for (const document of [servedContracts(), all]) {
			expect(Value.Check(SCHEMA, document)).toBe(true);
			expect(validateSpec(document)).toEqual([]);
		}
	});

	test("afora-codegen check accepts them (#311)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "contracts.json"), JSON.stringify(all));
		const checked = await run(dir, "bun", CLI, "check", "contracts.json");
		expect(checked.output).toContain("is valid");
		expect(checked.code).toBe(0);
	});

	test("hold no repository, provider, environment, step, import or message (#311)", () => {
		const text = JSON.stringify(all);
		for (const absent of ABSENT) expect(text).not.toContain(absent);
	});

	test("a use case without implementation generates its contract (#311)", async () => {
		const files = generate(all as unknown as Spec);
		const text = files.map((file) => file.contents).join("\n");
		expect(text).toContain("contractOf({");
		const dir = await makeProject(files);
		dirs.push(dir);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	});

	test("a contract cannot be run by a command, nor take context or dependencies (#311)", () => {
		const issues = validateSpec({
			version: 1,
			useCases: {
				Ping: {
					input: { fields: {} },
					response: { fields: {} },
					context: { fields: {} },
				},
			},
			commands: { Api: { useCases: { ping: "Ping" } } },
		}).map((issue) => `${issue.code}@${issue.path.join(".")}`);
		expect(issues).toContain("contract_only@useCases.Ping.context");
		expect(issues).toContain("contract_only@commands.Api.useCases.ping");
	});
});

describe("afora-codegen client (#311)", () => {
	test("writes contracts and a client that type-check, from a file (#311)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "contracts.json"), JSON.stringify(all));
		const made = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			"contracts.json",
			"--out",
			"src/client",
		);
		expect(made.output).toContain("wrote");
		expect(made.code).toBe(0);
		const contracts = await readFile(
			join(dir, "src/client/contracts.ts"),
			"utf8",
		);
		expect(contracts).toContain('from "@afora/core/client"');
		expect(contracts).not.toMatch(/from "@afora\/core"/);
		expect(contracts).toContain("export const AddNote = contractOf({");
		await writeFile(
			join(dir, "src/use.ts"),
			[
				'import { handlerTransport } from "@afora/core/client";',
				'import { client } from "./client/client";',
				"const api = client({",
				"\ttransport: handlerTransport({ fetch: async () => new Response() }),",
				"});",
				'export const added = api.AddNote({ title: "Hi", status: "draft" });',
				"export const title: Promise<string> = added.then(({ note }) => note.title);",
				'export const read = api.ReadNote({ id: "1" });',
				"// @ts-expect-error: the status is one of the enum",
				'api.AddNote({ title: "Hi", status: "gone" });',
			].join("\n"),
		);
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
	});

	test("writes the same from the URL of the contracts (#311)", async () => {
		answers.set("/contracts", { body: JSON.stringify(all) });
		const dir = await temp();
		const made = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			urlOf("/contracts"),
			"--out",
			"src/api",
		);
		expect(made.code).toBe(0);
		expect((await readdir(join(dir, "src/api"))).sort()).toEqual([
			"client.ts",
			"contracts.ts",
		]);
		const fromFile = generateClient(
			all as unknown as Spec,
			{},
			{
				dir: "src/api",
			},
		);
		for (const file of fromFile.files) {
			expect(await readFile(join(dir, file.path), "utf8")).toBe(file.contents);
		}
	});

	test("an answer that is not JSON, too large or not a valid spec exits 1 and writes nothing (#311)", async () => {
		answers.set("/html", { body: "<html>hi</html>", type: "text/html" });
		answers.set("/large", {
			body: JSON.stringify({ version: 1, pad: "x".repeat(1_000_001) }),
		});
		answers.set("/invalid", {
			body: JSON.stringify({ version: 1, useCases: { Bad: { input: 1 } } }),
		});
		answers.set("/extends", {
			body: JSON.stringify({ version: 1, extends: ["./other.json"] }),
		});
		const dir = await temp();
		const cases: [string, string[], string][] = [
			["/html", [], "did not answer JSON"],
			["/large", [], "more than 1000000 bytes"],
			["/contracts", ["--max-bytes", "10"], "more than 10 bytes"],
			["/invalid", [], "useCases.Bad"],
			["/extends", [], "invalid_extends"],
			["/nothing", [], "answered 404"],
		];
		answers.set("/contracts", { body: JSON.stringify(all) });
		for (const [path, extra, said] of cases) {
			const failed = await run(
				dir,
				"bun",
				CLI,
				"client",
				"--from",
				urlOf(path),
				...extra,
			);
			expect(failed.output).toContain(said);
			expect(failed.code).toBe(1);
		}
		expect(existsSync(join(dir, "src"))).toBe(false);
	});

	test("misuse exits 2 (#311)", async () => {
		const dir = await temp();
		for (const args of [
			[],
			["--from"],
			["--from", "a.json", "--max-bytes", "lots"],
			["--from", "a.json", "extra"],
			["--from", "ftp://example.com/a.json"],
		]) {
			const misused = await run(dir, "bun", CLI, "client", ...args);
			expect(misused.code).toBe(2);
		}
	});

	test("a use case it cannot call is reported, and fails without --allow-skipped (#311)", () => {
		const result = generateClient({
			version: 1,
			useCases: {
				Quiet: { input: { fields: {} }, response: { fields: {} } },
			},
		} as Spec);
		expect(result.issues.map((issue) => issue.code)).toEqual([
			"client_no_route",
		]);
	});
});

describe("client --from, after review (#311)", () => {
	test("dir drops any number of trailing slashes in linear time (#311)", () => {
		const spec = {
			version: 1,
			useCases: {
				Quiet: { input: { fields: {} }, response: { fields: {} } },
			},
		} as Spec;
		const slashes = "/".repeat(100_000);
		const started = performance.now();
		const inner = generateClient(spec, {}, { dir: `src${slashes}client` });
		const trailing = generateClient(
			spec,
			{},
			{
				dir: `src/client${slashes}`,
			},
		);
		expect(performance.now() - started).toBeLessThan(1_000);
		expect(inner.files[0]?.path).toBe(`src${slashes}client/contracts.ts`);
		expect(trailing.files.map((file) => file.path)).toEqual([
			"src/client/contracts.ts",
			"src/client/client.ts",
		]);
	});

	test("a server too slow, or a body that stalls, exits 1 after --timeout and writes nothing (#311)", async () => {
		const dir = await temp();
		for (const path of ["/slow", "/stalled"]) {
			const failed = await run(
				dir,
				"bun",
				CLI,
				"client",
				"--from",
				urlOf(path),
				"--timeout",
				"300",
			);
			expect(failed.output).toContain("did not answer in 300 ms");
			expect(failed.output).toContain("Nothing was written");
			expect(failed.code).toBe(1);
		}
		expect(existsSync(join(dir, "src"))).toBe(false);
		const misused = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			"a.json",
			"--timeout",
			"soon",
		);
		expect(misused.code).toBe(2);
	});

	test("a chunked body with no content-length stops at --max-bytes; a redirect out of http(s) is refused (#311)", async () => {
		const dir = await temp();
		const large = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			urlOf("/endless"),
			"--max-bytes",
			"4096",
		);
		expect(large.output).toContain("more than 4096 bytes");
		expect(large.code).toBe(1);
		const redirected = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			urlOf("/to-file"),
		);
		expect(redirected.output).toContain("Nothing was written");
		expect(redirected.code).toBe(1);
		expect(existsSync(join(dir, "src"))).toBe(false);
	});

	test("takes the catalogs, as generate does (#311)", async () => {
		const dir = await temp();
		await writeFile(
			join(dir, "spec.json"),
			JSON.stringify({
				version: 1,
				entities: { Note: { fields: { t: "text" } } },
				repositories: {
					Notes: {
						entity: "Note",
						actions: ["create"],
						provider: { use: "dynamo", options: {} },
					},
				},
				useCases: {
					Add: {
						route: { method: "post", path: "/n" },
						input: { fields: { t: "text" } },
						response: { fields: { ok: "boolean" } },
						implementation: { steps: [{ return: { ok: true } }] },
					},
				},
			}),
		);
		await writeFile(
			join(dir, "catalogs.ts"),
			'export const providers = [{ name: "dynamo", module: "@afora/dynamodb", export: "dynamoProvider" }];\n',
		);
		const without = await run(dir, "bun", CLI, "client", "--from", "spec.json");
		expect(without.output).toContain("unknown_provider");
		expect(without.code).toBe(1);
		const made = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			"spec.json",
			"--providers",
			"./catalogs.ts",
		);
		expect(made.output).toContain("wrote");
		expect(made.code).toBe(0);
		expect(existsSync(join(dir, "src/client/client.ts"))).toBe(true);
	});

	test("generateClient validates the spec and throws InvalidSpecError (#311)", () => {
		const bad = {
			version: 1,
			useCases: {
				bad: {
					route: { method: "post", path: "/x" },
					input: { fields: {} },
					response: { fields: {} },
				},
			},
		} as unknown as Spec;
		expect(() => generateClient(bad)).toThrow(InvalidSpecError);
	});

	test("the contracts of realistic applications are valid specs (#311)", () => {
		for (const app of [AccountsApp, SchoolApp, StorefrontApp]) {
			const { operations } = outputOf({ name: "Api", commands: app });
			for (const access of ["public", "all"] as const) {
				const document = contractsDocumentOf(operations, {
					contracts: { access },
				});
				expect(validateSpec(document)).toEqual([]);
				expect(Value.Check(SCHEMA, document)).toBe(true);
			}
		}
	});
});
