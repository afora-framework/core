import { afterAll, describe, expect, test } from "bun:test";
import { catalog } from "@afora/codegen";
import { type Connected, connect, makeProject, removeProject } from "./project";

let opened: { dir: string; client: Connected } | undefined;
async function client(): Promise<Connected> {
	if (!opened) {
		const dir = await makeProject();
		opened = { dir, client: await connect({ project: dir, discover: false }) };
	}
	return opened.client;
}
afterAll(async () => {
	if (opened) {
		await opened.client.close();
		await removeProject(opened.dir);
	}
});

describe("afora_catalog by section and name", () => {
	test("with no arguments, the whole catalog, as before", async () => {
		const { data } = await (await client()).call("afora_catalog");
		// Every section of @afora/codegen's catalog, with the providers and services of the server.
		for (const [key, value] of Object.entries(catalog())) {
			if (key === "stages" || key === "policies") continue;
			expect(data[key]).toEqual(JSON.parse(JSON.stringify(value)));
		}
		expect(data.providers[0].name).toBe("inMemory");
		expect(data.services).toEqual([]);
		expect(data).not.toHaveProperty("sections");
		expect(data).not.toHaveProperty("entries");
	});

	test('section "index" lists the sections with their sizes', async () => {
		const c = await client();
		const { data: full } = await c.call("afora_catalog");
		const { data } = await c.call("afora_catalog", { section: "index" });
		const sections = data.sections.map((s: { section: string }) => s.section);
		expect(sections).toContain("properties");
		expect(sections).toContain("ensureKinds");
		expect(sections).toContain("useCases");
		expect(sections).toContain("providers");
		for (const entry of data.sections) {
			expect(entry.entries).toBe(full[entry.section].length);
			expect(entry.chars).toBe(JSON.stringify(full[entry.section]).length);
		}
		expect(JSON.stringify(data).length).toBeLessThan(
			JSON.stringify(full).length / 10,
		);
	});

	test("a section gives its entries, the same as in the whole catalog", async () => {
		const c = await client();
		const { data: full } = await c.call("afora_catalog");
		for (const section of ["properties", "repositoryActions", "ensureKinds"]) {
			const { data } = await c.call("afora_catalog", { section });
			expect(data).toEqual({ section, entries: full[section] });
		}
	});

	test("a name gives its entries, in a section or across them", async () => {
		const c = await client();
		const email = await c.call("afora_catalog", {
			section: "properties",
			name: "email",
		});
		expect(email.data.entries).toHaveLength(1);
		expect(email.data.entries[0].name).toBe("email");
		const lessThan = await c.call("afora_catalog", { name: "lessThan" });
		expect(lessThan.data.entries).toEqual([
			{
				section: "ensureKinds",
				entry: expect.objectContaining({ kind: "lessThan" }),
			},
		]);
		const action = await c.call("afora_catalog", {
			section: "repositoryActions",
			name: "findPage",
		});
		expect(action.data.entries[0].action).toBe("findPage");
		const exception = await c.call("afora_catalog", {
			name: "RepositoryUniqueViolation",
		});
		expect(exception.data.entries[0].section).toBe("coreExceptions");
	});

	test("an unknown section or name is refused, saying what exists", async () => {
		const c = await client();
		const section = await c.call("afora_catalog", { section: "tables" });
		expect(section.isError).toBe(true);
		expect(section.data).toContain('There is no section "tables"');
		expect(section.data).toContain("properties");
		const name = await c.call("afora_catalog", {
			section: "properties",
			name: "Email",
		});
		expect(name.isError).toBe(true);
		expect(name.data).toContain('No entry is named "Email" in properties');
	});

	test('section "index" with a name is refused, not answered as if the name were not there', async () => {
		const c = await client();
		const result = await c.call("afora_catalog", {
			section: "index",
			name: "email",
		});
		expect(result.isError).toBe(true);
		expect(result.data).toContain('`name` does not go with section "index"');
	});
});

describe("afora_catalog keeps what is wrong with the catalog in every answer", () => {
	test("catalogIssues comes with the index, a section and a name, and is not a section", async () => {
		// The project's own package.json has an "afora" field that is not an object.
		const dir = await makeProject({
			"package.json": JSON.stringify({ name: "app", afora: "providers" }),
		});
		const c = await connect({ project: dir });
		try {
			const whole = await c.call("afora_catalog");
			expect(whole.data.catalogIssues).toEqual([
				expect.objectContaining({ code: "invalid_afora_field" }),
			]);
			const answers = [
				await c.call("afora_catalog", { section: "index" }),
				await c.call("afora_catalog", { section: "providers" }),
				await c.call("afora_catalog", { name: "email" }),
				await c.call("afora_catalog", {
					section: "properties",
					name: "email",
				}),
			];
			for (const { isError, data } of answers) {
				expect(isError).toBe(false);
				expect(data.catalogIssues).toEqual(whole.data.catalogIssues);
			}
			const sections = answers[0]?.data.sections.map(
				(entry: { section: string }) => entry.section,
			);
			expect(sections).not.toContain("catalogIssues");
			const asSection = await c.call("afora_catalog", {
				section: "catalogIssues",
			});
			expect(asSection.isError).toBe(true);
		} finally {
			await c.close();
			await removeProject(dir);
		}
	});
});
