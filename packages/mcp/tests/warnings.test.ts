import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ticketSalesSpec } from "../../codegen/tests/fixtures";
import { type Connected, connect, makeProject, removeProject } from "./project";

const projects: string[] = [];
const clients: Connected[] = [];
afterEach(async () => {
	await Promise.all(clients.splice(0).map((client) => client.close()));
});
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

async function setup(files: Record<string, string> = {}) {
	const dir = await makeProject(files);
	projects.push(dir);
	const client = await connect({ project: dir });
	clients.push(client);
	return { dir, client };
}

// biome-ignore lint/suspicious/noExplicitAny: a spec the tests change
type Draft = Record<string, any>;

const RULE = "read_then_write_without_transaction@commands.Sales.useCases.buy";
const codes = (warnings: { code: string; path: string[] }[]) =>
	warnings.map((warning) => `${warning.code}@${warning.path.join(".")}`);

describe("the warnings of a spec", () => {
	test("afora_spec_validate returns warnings beside issues and valid stays true (#425)", async () => {
		const { client } = await setup({
			"afora.json": JSON.stringify(ticketSalesSpec),
		});
		const onDisk = await client.call("afora_spec_validate");
		expect(onDisk.data.valid).toBe(true);
		expect(onDisk.data.issues).toEqual([]);
		expect(codes(onDisk.data.warnings)).toEqual([RULE]);
		expect(onDisk.data.warnings[0].message).toContain('"transaction": true');

		const draft = await client.call("afora_spec_validate", {
			spec: ticketSalesSpec,
		});
		expect(draft.data.valid).toBe(true);
		expect(codes(draft.data.warnings)).toEqual([RULE]);

		const held = structuredClone(ticketSalesSpec) as Draft;
		held.commands.Sales.transaction = true;
		const none = await client.call("afora_spec_validate", { spec: held });
		expect(none.data).toEqual({ valid: true, issues: [], warnings: [] });
	});

	test("afora_spec_upsert writes a spec that has only warnings and returns them (#425)", async () => {
		const { commands, ...rest } = ticketSalesSpec as Draft;
		const { dir, client } = await setup({
			"afora.json": JSON.stringify(rest),
		});
		const upserted = await client.call("afora_spec_upsert", {
			kind: "command",
			name: "Sales",
			declaration: commands.Sales,
		});
		expect(upserted.data.written).toBe(true);
		expect(upserted.data.valid).toBe(true);
		expect(codes(upserted.data.warnings)).toEqual([RULE]);
		const written = JSON.parse(await readFile(join(dir, "afora.json"), "utf8"));
		expect(written.commands.Sales).toEqual(commands.Sales);
	});

	test("afora_generate returns the warnings and generates (#425)", async () => {
		const { client } = await setup({
			"afora.json": JSON.stringify(ticketSalesSpec),
		});
		const generated = await client.call("afora_generate", { dryRun: true });
		expect(generated.data.generated).toBe(true);
		expect(codes(generated.data.warnings)).toEqual([RULE]);
	});
});
