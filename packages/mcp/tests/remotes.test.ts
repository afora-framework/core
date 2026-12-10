import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { documentHash } from "@afora/codegen";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
	server.stop(true);
});

/** The contracts a deployed notes application serves. */
const contracts = {
	version: 1,
	useCases: {
		AddNote: {
			route: { method: "post", path: "/notes", status: 201 },
			input: { fields: { title: "text" } },
			response: { fields: { id: "string" } },
		},
	},
};

/** Every request the server got: no tool may add one. */
let hits = 0;
const server = Bun.serve({
	port: 0,
	fetch() {
		hits++;
		return Response.json(contracts);
	},
});

const spec = {
	version: 1,
	name: "shop",
	remotes: {
		notes: {
			spec: `http://127.0.0.1:${server.port}/.afora/contracts`,
			baseUrl: "https://notes.example.com",
			headers: { authorization: { env: "NOTES_TOKEN", prefix: "Bearer " } },
		},
	},
};

describe("afora-mcp: remotes are never fetched (#315)", () => {
	test("afora_spec_validate, afora_spec_write, afora_project and afora_generate read no network; generate uses the pin (#315)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		const client = await connect({ project: dir });
		clients.push(client);

		const validated = await client.call("afora_spec_validate", { spec });
		expect(validated.data.issues ?? []).toEqual([]);
		const written = await client.call("afora_spec_write", { spec });
		expect(written.data.issues ?? []).toEqual([]);
		await client.call("afora_project");

		// No pin yet: nothing generated, and afora generate is named.
		const unpinned = await client.call("afora_generate", { dryRun: true });
		expect(unpinned.data.generated).toBe(false);
		expect(
			unpinned.data.issues.map((issue: { code: string }) => issue.code),
		).toEqual(["remote_unpinned"]);
		expect(unpinned.data.hint).toContain("afora generate");

		// With the pin afora generate writes, the service is generated from it.
		await writeFile(
			join(dir, "afora.remotes.lock.json"),
			JSON.stringify({
				lockVersion: 1,
				remotes: {
					notes: {
						spec: spec.remotes.notes.spec,
						sha256: documentHash(contracts),
						document: contracts,
					},
				},
			}),
		);
		const generated = await client.call("afora_generate", { dryRun: true });
		expect(generated.data.generated).toBe(true);
		const paths = generated.data.files.map(
			(file: { path: string }) => file.path,
		);
		expect(paths).toContain("src/domain/remotes/notes.ts");
		expect(paths).toContain("src/domain/remotes/notes.contracts.ts");

		expect(hits).toBe(0);
	});

	test("a remote document with code in the pin is refused with remote_code (#315)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
		const document = {
			...contracts,
			services: { mail: { import: "./mail.ts#mail" } },
		};
		await writeFile(
			join(dir, "afora.remotes.lock.json"),
			JSON.stringify({
				lockVersion: 1,
				remotes: {
					notes: {
						spec: spec.remotes.notes.spec,
						sha256: documentHash(document),
						document,
					},
				},
			}),
		);
		const client = await connect({ project: dir });
		clients.push(client);
		const refused = await client.call("afora_generate", { dryRun: true });
		expect(refused.data.generated).toBe(false);
		expect(
			refused.data.issues.map((issue: { code: string }) => issue.code),
		).toEqual(["remote_code"]);
		expect(hits).toBe(0);
	});

	test("a pin that is a dangling symbolic link is reported as refused, not as missing (#315)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
		await symlink(
			join(dir, "nowhere.json"),
			join(dir, "afora.remotes.lock.json"),
		);
		const client = await connect({ project: dir });
		clients.push(client);
		const refused = await client.call("afora_generate", { dryRun: true });
		expect(refused.data.generated).toBe(false);
		const issues = refused.data.issues as { code: string; message: string }[];
		expect(issues.map((issue) => issue.code)).toEqual(["remote_pin"]);
		expect(issues[0]?.message).toContain("dangling");
		expect(hits).toBe(0);
	});
});
