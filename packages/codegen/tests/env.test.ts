import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { environmentVariablesOf, type Spec } from "../src";
import { type CodegenEvent, linesOf, main } from "../src/main";

const spec: Spec = {
	version: 1,
	name: "env",
	environments: {
		Database: {
			fields: {
				DATABASE_URL: "url",
				POOL: "integer?",
				MODE: { enum: ["dev", "prod"], default: "dev" },
			},
		},
		Mail: { fields: { DATABASE_URL: "url?", SMTP_KEY: "string" } },
	},
	remotes: {
		billing: {
			document: "./billing.json",
			baseUrl: { env: "BILLING_URL" },
			headers: { authorization: { env: "BILLING_KEY", prefix: "Bearer " } },
		},
	},
} as unknown as Spec;

const dirs: string[] = [];
afterAll(async () => {
	for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const run = async (args: string[]) => {
	const events: CodegenEvent[] = [];
	const code = await main(args, { reporter: (event) => events.push(event) });
	return {
		code,
		text: events
			.flatMap((event) => linesOf(event).map((line) => line.text))
			.join("\n"),
	};
};

describe("afora env", () => {
	test("lists each variable the application declares, once, and where (#680)", () => {
		expect(environmentVariablesOf(spec)).toEqual([
			{
				name: "BILLING_KEY",
				required: true,
				from: ["remotes.billing.headers.authorization"],
			},
			{
				name: "BILLING_URL",
				required: true,
				from: ["remotes.billing.baseUrl"],
			},
			{
				name: "DATABASE_URL",
				required: true,
				from: ["environments.Database", "environments.Mail"],
			},
			{ name: "MODE", required: false, from: ["environments.Database"] },
			{ name: "POOL", required: false, from: ["environments.Database"] },
			{ name: "SMTP_KEY", required: true, from: ["environments.Mail"] },
		]);
	});

	test("reads the specs extended at any depth (#680)", () => {
		const fields = (name: string) =>
			({
				version: 1,
				environments: { E: { fields: { [name]: "string" } } },
			}) as unknown as Spec;
		const own = { version: 1, extends: ["./a.json"] } as unknown as Spec;
		expect(
			environmentVariablesOf(own, {
				"./a.json": {
					spec: fields("FIRST"),
					extends: { "./b.json": { spec: fields("SECOND") } },
				},
			}).map(({ name }) => name),
		).toEqual(["FIRST", "SECOND"]);
	});

	test("the command prints names, never a value, as a list, dotenv or JSON (#680)", async () => {
		const dir = await mkdtemp(join(tmpdir(), "afora-env-"));
		dirs.push(dir);
		const file = join(dir, "afora.json");
		await writeFile(
			file,
			JSON.stringify({
				version: 1,
				name: "env",
				environments: {
					Env: {
						fields: { TOKEN: "string", REGION: { enum: ["a"], default: "a" } },
					},
				},
			}),
		);
		process.env.TOKEN = "s3cr3t-value";
		try {
			const list = await run(["env", file]);
			expect(list.code).toBe(0);
			expect(list.text).toContain("TOKEN");
			const dotenv = await run(["env", file, "--format", "dotenv"]);
			expect(dotenv.text).toContain("TOKEN=\n");
			const json = await run(["env", file, "--format", "json"]);
			expect(
				JSON.parse(json.text).map((v: { name: string }) => v.name),
			).toEqual(["REGION", "TOKEN"]);
			for (const { text } of [list, dotenv, json]) {
				expect(text).not.toContain("s3cr3t-value");
				expect(text).not.toContain('"a"');
			}
			expect((await run(["env", file, "--format", "yaml"])).code).toBe(2);
		} finally {
			delete process.env.TOKEN;
		}
	});
});
