import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServiceCatalogEntry } from "@afora/codegen";
import { main, serverOptionsOf } from "../src/cli";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const SERVICES: readonly ServiceCatalogEntry[] = [
	{
		name: "memoryMail",
		module: "./mail",
		export: "memoryMail",
		description: "Keeps every mail in memory.",
		options: {
			type: "object",
			properties: { from: { type: "string" } },
			additionalProperties: false,
		},
	},
];

describe("afora-mcp: services by catalog (#313)", () => {
	test("afora_catalog lists the services of --services, with their options (#313)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		const client = await connect({ project: dir, services: SERVICES });
		clients.push(client);
		const catalog = await client.call("afora_catalog", { section: "all" });
		expect(catalog.data.services).toEqual([
			{
				name: "memoryMail",
				module: "./mail",
				export: "memoryMail",
				description: "Keeps every mail in memory.",
				options: {
					type: "object",
					properties: { from: { type: "string" } },
					additionalProperties: false,
				},
			},
		]);
		const bare = await connect({ project: dir });
		clients.push(bare);
		expect(
			(await bare.call("afora_catalog", { section: "all" })).data.services,
		).toEqual([]);
	});

	test("a spec naming a service of the catalog validates with it and not without it (#313)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		const spec = {
			version: 1,
			services: { mail: { use: "memoryMail", options: { from: "a@b.co" } } },
		};
		const client = await connect({ project: dir, services: SERVICES });
		clients.push(client);
		const ok = await client.call("afora_spec_validate", { spec });
		expect(ok.data.issues ?? []).toEqual([]);
		const bare = await connect({ project: dir });
		clients.push(bare);
		const bad = await bare.call("afora_spec_validate", { spec });
		expect(
			bad.data.issues.map(
				(issue: { code: string; path: string[] }) =>
					`${issue.code}@${issue.path.join(".")}`,
			),
		).toContain("unknown_service@services.mail.use");
	});

	test("afora-mcp refuses a --services module without the export (#313)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		await writeFile(join(dir, "wrong.mjs"), "export const services = 3;");
		const errors: string[] = [];
		const original = console.error;
		console.error = (...args: unknown[]) => void errors.push(args.join(" "));
		try {
			const code = await main(["--project", dir, "--services", "wrong.mjs"]);
			expect(code).toBe(1);
		} finally {
			console.error = original;
		}
		expect(errors.join("\n")).toContain("must export `services`");
	});

	test("afora-mcp loads --services from a path resolved against --project, and afora_catalog lists it (#313)", async () => {
		const dir = await makeProject();
		projects.push(dir);
		await writeFile(
			join(dir, "afora.services.mjs"),
			`export const services = ${JSON.stringify(SERVICES)};`,
		);
		// From another directory: the path is the project's, not the cwd's.
		const options = await serverOptionsOf({
			project: dir,
			services: "afora.services.mjs",
		});
		expect(options.services).toEqual([...SERVICES]);
		const client = await connect(options);
		clients.push(client);
		const catalog = await client.call("afora_catalog", { section: "all" });
		expect(
			catalog.data.services.map((entry: { name: string }) => entry.name),
		).toEqual(["memoryMail"]);
	});
});
