import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { type Connected, connect, makeProject, removeProject } from "./project";

const ROOT = resolve(import.meta.dir, "../../..");
const EXAMPLE = join(ROOT, "examples/agent-built/afora.json");
const HONO = {
	stages: [
		{ name: "hono", module: "@afora/hono", export: "hono", kind: "sink" },
	],
} as const;
const TSCONFIG = JSON.stringify({
	compilerOptions: {
		module: "Preserve",
		moduleResolution: "bundler",
		paths: {
			"@afora/core": [join(ROOT, "src/index.ts")],
			"@afora/core/testing": [join(ROOT, "src/testing/index.ts")],
			"@afora/core/adapters": [join(ROOT, "src/adapters.ts")],
			"@afora/core/experimental": [join(ROOT, "src/experimental.ts")],
			"@afora/hono": [join(ROOT, "packages/hono/src/index.ts")],
		},
	},
});
// biome-ignore lint/suspicious/noExplicitAny: a spec changed by each test
const example = (): any => JSON.parse(readFileSync(EXAMPLE, "utf8"));

async function probing(
	spec: unknown,
	files: Record<string, string> = {},
): Promise<{ dir: string; client: Connected }> {
	const dir = await makeProject({
		"tsconfig.json": TSCONFIG,
		"afora.json": JSON.stringify(spec),
		...files,
	});
	return { dir, client: await connect({ project: dir, probe: true, ...HONO }) };
}
async function probed(spec: unknown, files?: Record<string, string>) {
	const { dir, client } = await probing(spec, files);
	try {
		const answer = await client.call("afora_probe");
		return { ...answer, left: (await readdir(dir)).sort() };
	} finally {
		await client.close();
		await removeProject(dir);
	}
}

describe("afora_probe (#468)", () => {
	test("is opt-in: a server without `probe` has no such tool (#468)", async () => {
		const dir = await makeProject();
		const plain = await connect({ project: dir });
		const { tools } = await plain.client.listTools();
		expect(tools.map(({ name }) => name)).not.toContain("afora_probe");
		expect((await plain.call("afora_probe")).isError).toBe(true);
		await plain.close();
		const asked = await connect({ project: dir, probe: true });
		const listed = await asked.client.listTools();
		const tool = listed.tools.find(({ name }) => name === "afora_probe");
		expect(JSON.stringify(tool).length / 4).toBeLessThan(120);
		await asked.close();
		await removeProject(dir);
	});

	test("what was not checked is not said to hold (#468)", async () => {
		const spec = example();
		// No value is known for this pattern, so no organizer is made.
		spec.properties.Code = {
			base: "string",
			with: { pattern: "^(?=.*Q)[A-Z]{7}-(?:\\d{3})+$" },
		};
		spec.entities.Organizer.fields.code = "Code";
		const { data } = await probed(spec);
		expect(data.skipped.length).toBeGreaterThan(0);
		expect(data.failed).toBeUndefined();
		expect(data).not.toHaveProperty("ok");
		expect(data.partial).toBe(true);
	}, 60_000);

	test("no subprocess installs a package that is missing (#468)", async () => {
		// Outside any node_modules, where Bun would download what is imported.
		const dir = await mkdtemp(join(tmpdir(), "afora-no-install-"));
		await writeFile(join(dir, "afora.json"), JSON.stringify(example()));
		await writeFile(
			join(dir, "app.ts"),
			'import isNumber from "is-number";\nexport const App = isNumber(1);\n',
		);
		const client = await connect({ project: dir, probe: true, ...HONO });
		try {
			const probe = await client.call("afora_probe");
			expect(probe.isError).toBe(true);
			expect(probe.data).toContain("could not be probed");
			expect(probe.data).toMatch(/cannot find (?:package|module)/i);
			const extracted = await client.call("afora_extract", {
				app: "app.ts#App",
			});
			expect(extracted.isError).toBe(true);
			// Installed, the module would load, and be no application.
			expect(extracted.data).toMatch(/import/i);
			expect(extracted.data).not.toMatch(/not an application/i);
		} finally {
			await client.close();
			await removeProject(dir);
		}
	}, 60_000);

	test("an application that holds gives no finding, and leaves nothing behind (#468)", async () => {
		const { data, left } = await probed(example());
		expect(data).toEqual({ ok: true, checks: expect.any(Number) });
		expect(data.checks).toBeGreaterThan(100);
		expect(JSON.stringify(data).length / 4).toBeLessThan(20);
		expect(left).toEqual(["afora.json", "node_modules", "tsconfig.json"]);
	}, 60_000);

	test("a limit that calls made at once pass is told, and only it (#468)", async () => {
		const spec = example();
		const { steps } = spec.useCases.BuyTicket.implementation;
		// Counts first and stores after, with nothing that isolates the two.
		const [stored, counted, ensured] = steps.splice(3, 3);
		counted.find = "tickets.count";
		counted.args = [{ where: { event: "$event" } }];
		counted.as = "sold";
		steps.splice(
			3,
			0,
			counted,
			{
				ensure: "lessThan",
				value: "$sold",
				other: "$event.capacity",
				error: ensured.error,
			},
			stored,
		);
		spec.repositories.Tickets.actions = ["create", "count"];
		spec.commands.BoxOffice.transaction = undefined;
		const { data } = await probed(spec);
		expect(data.ok).toBe(false);
		expect(data.failed).toEqual([
			{
				check: "limit",
				operation: "BoxOffice.buyTicket",
				expected: expect.stringContaining('"capacity"'),
				got: expect.stringContaining("one by one 201, 201, 422, 422"),
			},
		]);
	}, 60_000);

	test("runs no code of the project: a spec that imports it is refused (#468)", async () => {
		const marker = join(import.meta.dir, ".tmp", `probe-ran-${process.pid}`);
		const code = `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "ran");\nexport class Buy {}\n`;
		const spec = example();
		spec.useCases.BuyTicket.implementation = {
			import: "../handlers/buy.ts#Buy",
		};
		const { isError, data } = await probed(spec, {
			"src/handlers/buy.ts": code,
		});
		expect(isError).toBe(true);
		expect(data).toContain("../handlers/buy");
		expect(existsSync(marker)).toBe(false);
	}, 60_000);

	test("a database of the project is not opened: the repositories are in memory (#468)", async () => {
		const spec = example();
		spec.provider = { import: "./db.ts#provider" };
		const { data } = await probed(spec, {
			"src/domain/db.ts": "throw new Error('opened');",
		});
		expect(data.ok).toBe(true);
	}, 60_000);

	test("says what an invalid or an absent spec lacks (#468)", async () => {
		const invalid = await probed({ version: 1, entities: { A: 1 } });
		expect(invalid.isError).toBe(true);
		expect(invalid.data).toContain("Only a valid spec is probed");
	});
});

describe("each check of the probe finds what it is for (#468)", () => {
	const dir = join(import.meta.dir, ".tmp", `probe-checks-${process.pid}`);
	// biome-ignore lint/suspicious/noExplicitAny: the application generated below
	let App: any;
	beforeAll(async () => {
		const { generate, loadSpec } = await import("@afora/codegen");
		const { spec, extended } = await loadSpec(EXAMPLE);
		for (const { path, contents } of generate(spec, extended, HONO)) {
			await Bun.write(join(dir, path), contents);
		}
		await Bun.write(join(dir, "tsconfig.json"), TSCONFIG);
		process.env.JWT_SECRET = "s".repeat(64);
		({ App } = await import(join(dir, "src/domain/index.ts")));
	});
	afterAll(() => removeProject(dir));

	/** Argon2 in shape and not in cost: each probe signs up a dozen callers. */
	const hash = async (plain: string) =>
		`$argon2id$v=19$m=65536,t=2,p=1$c29tZXNhbHRzb21lc2FsdA$${new Bun.CryptoHasher(
			"sha256",
		)
			.update(plain)
			.digest("base64")
			.replace(/=+$/, "")}`;
	const hasher = {
		hash,
		verify: async (plain: string, held: string) => (await hash(plain)) === held,
	};

	/** The kinds of the findings when each answer goes through `broken`. */
	const kinds = async (
		broken: (response: Response, request: Request) => Promise<Response>,
	) => {
		const { probe } = await import("../src/probe-checks");
		const { testApplicationOf } = await import(
			join(ROOT, "src/testing/index.ts")
		);
		const app = await testApplicationOf(App, { runtime: { hasher } });
		const api = app.outputs.Api.build();
		const { failed } = await probe({
			description: App.describe(),
			env: process.env,
			handlers: {
				Api: async (request) =>
					broken(await api.fetch(request.clone()), request),
			},
		});
		return [...new Set(failed.map(({ check }) => check))];
	};
	const open = (status: number) => async (response: Response) =>
		response.status === status ? Response.json({}) : response;

	test("nothing, when nothing is broken (#468)", async () => {
		expect(await kinds(async (response) => response)).toEqual([]);
	}, 60_000);

	test("probe asks for the second factor (#668)", async () => {
		const spec = example();
		spec.useCases.CreateEvent.access.secondFactor = true;
		// The caller the probe lets through signed in with one: nothing is left unchecked.
		const { data } = await probed(spec);
		expect(data).toEqual({ ok: true, checks: expect.any(Number) });

		const { generate, loadSpec } = await import("@afora/codegen");
		const at = join(dir, "factor");
		await Bun.write(join(at, "afora.json"), JSON.stringify(spec));
		const loaded = await loadSpec(join(at, "afora.json"));
		for (const file of generate(loaded.spec, loaded.extended, HONO)) {
			await Bun.write(join(at, file.path), file.contents);
		}
		const { probe } = await import("../src/probe-checks");
		const { testApplicationOf } = await import(
			join(ROOT, "src/testing/index.ts")
		);
		const Factored = (await import(join(at, "src/domain/index.ts"))).App;
		const app = await testApplicationOf(Factored, { runtime: { hasher } });
		const api = app.outputs.Api.build();
		// An application that lets a sign-in without the factor through.
		const { failed } = await probe({
			description: Factored.describe(),
			env: process.env,
			handlers: {
				Api: async (request) => open(403)(await api.fetch(request)),
			},
		});
		expect(failed).toEqual([
			{
				check: "access",
				operation: "BoxOffice.createEvent",
				expected: "403 for a caller without a second factor",
				got: expect.any(String),
			},
		]);
	}, 60_000);

	const BROKEN: [
		kind: string,
		broken: (response: Response, request: Request) => Promise<Response>,
	][] = [
		["access", open(401)],
		["owner", open(404)],
		["input", open(400)],
		["conflict", open(409)],
		[
			"masked",
			async (response) =>
				new Response(
					(await response.text()).replaceAll("********", "a hash of it"),
					response,
				),
		],
		[
			"errors",
			async (response) =>
				response.status === 400
					? new Response("bad", { status: 400 })
					: response,
		],
		[
			"errors",
			async (response) =>
				response.status === 404
					? Response.json({ status: 500, title: "x" }, { status: 500 })
					: response,
		],
	];
	test("limit (#468)", async () => {
		let refused = 0;
		// The two refused one by one stay so; those made at once pass.
		const found = await kinds(async (response) =>
			response.status === 422 && ++refused > 2 ? Response.json({}) : response,
		);
		expect(found).toEqual(["limit"]);
	}, 60_000);
	for (const [kind, broken] of BROKEN) {
		test(`${kind} (#468)`, async () => {
			expect(await kinds(broken)).toContain(kind as never);
		}, 60_000);
	}
});
