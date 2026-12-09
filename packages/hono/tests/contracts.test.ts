import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { outputOf } from "@afora/core";
import { handlerTransport } from "@afora/core/client";
import type { Hono } from "hono";
import { ABSENT, app } from "../../codegen/tests/contracts-fixture";
import { hono } from "../src/index";

const CLI = resolve(import.meta.dir, "../../codegen/src/cli.ts");
const SCRATCH = resolve(import.meta.dir, ".tmp");
const dirs: string[] = [];
afterAll(async () => {
	await Promise.all(
		dirs.map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

const serve = (options: Parameters<typeof hono>[0] = {}) =>
	outputOf({
		name: "Api",
		commands: app,
		pipe: [hono(options)],
	}).build() as Hono;

describe("hono sink: contracts (#311)", () => {
	test("serves the contracts with the option, and 404 without it (#311)", async () => {
		const served = await serve({ contracts: {} }).request("/.afora/contracts");
		expect(served.status).toBe(200);
		const text = await served.text();
		const document = JSON.parse(text);
		expect(Object.keys(document.useCases).sort()).toEqual([
			"AddNote",
			"ListNotes",
			"ReadNote",
		]);
		for (const absent of ABSENT) expect(text).not.toContain(absent);
		const all = await serve({ contracts: { access: "all" } }).request(
			"/.afora/contracts",
		);
		const listed = (await all.json()) as { useCases: object };
		expect(Object.keys(listed.useCases)).toContain("Purge");
		const absent = await serve().request("/.afora/contracts");
		expect(absent.status).toBe(404);
	});

	test("the client written from them calls the same server (#311)", async () => {
		const server = serve({ contracts: { access: "all" } });
		const document = await (await server.request("/.afora/contracts")).text();
		await mkdir(SCRATCH, { recursive: true });
		const dir = await mkdtemp(join(SCRATCH, "contracts-"));
		dirs.push(dir);
		await writeFile(join(dir, "contracts.json"), document);
		const proc = Bun.spawn(
			["bun", CLI, "client", "--from", "contracts.json", "--out", "client"],
			{ cwd: dir, stdout: "pipe", stderr: "pipe" },
		);
		const output = `${await new Response(proc.stdout).text()}${await new Response(proc.stderr).text()}`;
		expect(output).toContain("wrote");
		expect(await proc.exited).toBe(0);

		const { client } = await import(join(dir, "client/client.ts"));
		const { NoteMissing } = await import(join(dir, "client/contracts.ts"));
		const api = client({ transport: handlerTransport(server) });
		const { note } = await api.AddNote({
			title: "Hello",
			status: "draft",
			pin: "1234",
		});
		expect(note.title).toBe("Hello");
		// A sensitive key is masked on the way out, and the client takes the mask.
		expect(note.address).toEqual({ street: "Main", pin: "********" });
		const { note: read } = await api.ReadNote({ id: note.id });
		expect(read.id).toBe(note.id);
		expect(await api.ListNotes({})).toEqual([]);
		await expect(
			api.ReadNote({ id: crypto.randomUUID() }),
		).rejects.toBeInstanceOf(NoteMissing);
		await expect(
			api.AddNote({ title: "Hi", status: "gone" }),
		).rejects.toThrow();
	});
});
