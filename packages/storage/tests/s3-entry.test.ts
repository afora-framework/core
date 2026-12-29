import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { applicationOf, blueprintOf, commandOf, useCaseOf } from "@afora/core";
import { Storage } from "@afora/storage";
import * as s3 from "@afora/storage/s3";
import * as std from "@afora/storage/std";
import { TEST_CREDENTIALS } from "./fixtures/s3-server";

const PUBLIC = ["s3Storage", "s3StorageService", "S3Credentials"] as const;

class Link extends useCaseOf({
	name: "Link",
	blueprint: blueprintOf((ctx) => ({ key: ctx.string })),
	response: blueprintOf((ctx) => ({ url: ctx.string })),
	dependencies: { storage: Storage },
}) {
	override async execute({ storage = this.dependencies.storage } = {}) {
		return { url: (await storage.url(this.input.key)) ?? "" };
	}
}

/** A URL of an application built from `./std`, its credentials in the process. */
async function linked(
	token?: string,
	builder = std.s3StorageService,
): Promise<string> {
	const saved = { ...process.env };
	process.env.AWS_ACCESS_KEY_ID = TEST_CREDENTIALS.accessKeyId;
	process.env.AWS_SECRET_ACCESS_KEY = TEST_CREDENTIALS.secretAccessKey;
	if (token === undefined) delete process.env.AWS_SESSION_TOKEN;
	else process.env.AWS_SESSION_TOKEN = token;
	try {
		const App = applicationOf({
			name: "files",
			services: {
				storage: builder({
					bucket: "uploads",
					region: "us-east-1",
				}),
			},
			commands: {
				Files: commandOf({ name: "Files", useCases: { link: Link } }),
			},
		});
		const { url } = await App.commands.Files.run("link", {
			key: "invoices/a.pdf",
		});
		return url;
	} finally {
		process.env = saved;
	}
}

describe("the entry @afora/storage/s3", () => {
	test("both entries give the same objects (#485)", () => {
		expect(Object.keys(s3).sort()).toEqual([...PUBLIC].sort());
		for (const name of PUBLIC) expect(std[name]).toBe(s3[name] as never);
	});

	// A process of its own: here both entries, and all they import, are loaded.
	test("the s3 entry loads with no getBuiltinModule (#485)", async () => {
		const entry = join(import.meta.dir, "../src/s3.ts");
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`process.getBuiltinModule = undefined;
				const s3 = await import(${JSON.stringify(entry)});
				console.log(typeof s3.s3Storage, typeof s3.s3StorageService);`,
			],
			{ cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe" },
		);
		const [code, out, err] = await Promise.all([
			child.exited,
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		expect(err).toBe("");
		expect({ code, out }).toEqual({ code: 0, out: "function function\n" });
	});

	test("an empty AWS_SESSION_TOKEN signs no token (#485)", async () => {
		// A copy of its own: `S3Credentials` keeps what it first loaded.
		const fresh: typeof s3 = await import(`../src/s3.ts?empty=${Date.now()}`);
		expect(await linked("", fresh.s3StorageService)).not.toContain(
			"X-Amz-Security-Token",
		);
	});

	test("an application importing from std runs unchanged (#485)", async () => {
		expect(await linked()).toStartWith(
			"https://uploads.s3.us-east-1.amazonaws.com/invoices/a.pdf?",
		);
	});
	test("the catalog entry keeps name, module and options (#485)", () => {
		expect(std.services.find(({ name }) => name === "s3Storage")).toEqual({
			name: "s3Storage",
			module: "@afora/storage/std",
			export: "s3StorageService",
			methods: {
				put: [2, 3],
				get: 1,
				delete: 1,
				exists: 1,
				url: [1, 2],
				uploadUrl: 2,
				stat: 1,
			},
			description:
				"A file storage on S3 or a compatible service such as R2 or MinIO, signed with SigV4 over fetch. The credentials are read from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN.",
			options: {
				type: "object",
				additionalProperties: false,
				required: ["bucket", "region"],
				properties: {
					bucket: { type: "string" },
					region: { type: "string" },
					endpoint: { type: "string" },
					forcePathStyle: { type: "boolean" },
					insecure: { type: "boolean" },
				},
			},
		});
	});
});
