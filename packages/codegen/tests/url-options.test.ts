import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blueprintOf, Url } from "@afora/core";
import {
	extractSpec,
	generate,
	generateValidators,
	type Spec,
	validateSpec,
} from "../src";
import { makeProject, removeProject, run } from "./project";

const projects: string[] = [];
afterAll(async () => {
	await Promise.all(projects.map(removeProject));
});

const spec = (options: Record<string, unknown>): Spec => ({
	version: 1,
	name: "hooks",
	properties: { Target: { base: "url", with: options } },
	entities: {
		Hook: {
			fields: {
				target: { type: "url", with: options },
				other: "Target",
			},
		},
	},
});

describe("url options in afora.json", () => {
	test("takes hosts and protocols, and generates them (#275)", () => {
		const given = { protocols: ["https:"], hosts: "public" };
		expect(validateSpec(spec(given))).toEqual([]);
		const code = generate(spec(given))
			.map((file) => file.contents)
			.join("\n");
		expect(code).toContain('hosts: "public"');
		expect(code).toContain('protocols: ["https:"]');
		expect(code).toContain("ctx.url.with(");
	});

	test("extracts them back from the generated application, and checks them in the validators (#275)", async () => {
		const given = { protocols: ["https:"], hosts: "public" };
		const full: Spec = {
			...spec(given),
			output: { dir: "src/domain" },
			provider: "inMemory",
			repositories: { Hooks: { entity: "Hook", actions: ["create"] } },
			useCases: { CreateHook: { generic: "create", repository: "Hooks" } },
			commands: { Api: { useCases: { add: "CreateHook" } } },
		};
		const dir = await makeProject(generate(full), {});
		projects.push(dir);
		expect(await run(dir, "bun", "check")).toMatchObject({ code: 0 });
		const { App } = await import(join(dir, "src/domain/index.ts"));
		const again = extractSpec(App) as Spec;
		expect(validateSpec(again)).toEqual([]);
		expect(JSON.stringify(again)).toContain('"hosts":"public"');
		expect(JSON.stringify(again)).toContain('"protocols":["https:"]');
		expect(generate(again)).toEqual(generate(full));
	}, 60_000);

	test("the validators check hosts as the blueprint does (#275)", async () => {
		const given = {
			fields: { to: { type: "url", with: { hosts: "public" } } },
		};
		const { files, issues } = generateValidators({
			version: 1,
			name: "hooks",
			blueprints: { Hook: given },
		});
		expect(issues).toEqual([]);
		const dir = await mkdtemp(join(tmpdir(), "afora-url-"));
		projects.push(dir);
		for (const file of files) {
			await Bun.write(join(dir, file.path), file.contents);
		}
		const { Hook } = await import(join(dir, "src/domain/validators/hook.ts"));
		const Core = blueprintOf(() => ({ to: Url.with({ hosts: "public" }) }));
		for (const to of [
			"https://example.com",
			"http://0x7f000001",
			"http://[::ffff:10.0.0.1]",
			"http://[2606:4700:4700::1111]",
			"http://[2002:a00:1::]",
			"http://LOCALHOST./",
			"http://example.com\\@127.0.0.1/",
			"mongodb://db.example.com,127.0.0.1/app",
			"http://0x7f000001..",
			"mailto:a@example.com",
			"not a url",
		]) {
			const expected = Core.safeParse({ to });
			const given = Hook.safeParse({ to });
			expect(given.value).toEqual((expected as { value?: unknown }).value);
			expect(given.issues).toEqual(
				expected.issues?.map(({ code, message, path, source }) => ({
					code,
					message,
					path,
					source,
				})),
			);
		}
	});

	test("refuses values they do not take, and keeps them to url (#275)", () => {
		for (const options of [
			{ hosts: "private" },
			{ hosts: true },
			{ protocols: [] },
			{ protocols: ["https"] },
			{ protocols: "https:" },
		]) {
			expect(validateSpec(spec(options))[0]?.code).toBe("invalid_with");
		}
		expect(
			validateSpec({
				version: 1,
				name: "a",
				blueprints: {
					B: { fields: { e: { type: "email", with: { hosts: "public" } } } },
				},
			})[0]?.code,
		).toBe("invalid_with");
	});
});
