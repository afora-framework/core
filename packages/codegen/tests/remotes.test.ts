import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Value } from "typebox/value";
import {
	generate,
	InvalidSpecError,
	normalizeSpec,
	remoteDocumentIssues,
	type Spec,
	specSchema,
	validateSpec,
} from "../src";
import { fetchDocument } from "../src/remote-fetch";
import { servedContracts } from "./contracts-fixture";
import { BIOME, makeProject, removeProject, run } from "./project";

const BIOME_CONFIG = JSON.stringify({
	formatter: { indentStyle: "tab" },
	javascript: { formatter: { quoteStyle: "double" } },
	linter: { rules: { preset: "recommended" } },
	assist: { actions: { source: { organizeImports: "on" } } },
});

const CLI = resolve(import.meta.dir, "../src/cli.ts");
const SRC = resolve(import.meta.dir, "../src");

const dirs: string[] = [];
async function temp(extra: Record<string, string> = {}) {
	const dir = await makeProject([], extra);
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(dirs.splice(0).map(removeProject));
});

const contracts = servedContracts({ contracts: { access: "all" } });

/** Every request the server got, by path: `check` must add none. */
const hits: string[] = [];
/** What the server answers at a path, when not a fixed route below. */
const answers = new Map<string, unknown>();
/** The `accept-encoding` of each request. */
const asked: (string | null)[] = [];
const server = Bun.serve({
	port: 0,
	async fetch(request): Promise<Response> {
		const { pathname } = new URL(request.url);
		hits.push(pathname);
		asked.push(request.headers.get("accept-encoding"));
		if (pathname === "/same-origin") {
			return new Response(null, {
				status: 302,
				headers: { location: "/.afora/contracts" },
			});
		}
		if (pathname === "/other-origin") {
			// localhost is the same machine, but another origin than 127.0.0.1.
			return new Response(null, {
				status: 302,
				headers: {
					location: `http://localhost:${server.port}/.afora/contracts`,
				},
			});
		}
		if (pathname === "/to-file") {
			return new Response(null, {
				status: 302,
				headers: { location: "file:///etc/hosts" },
			});
		}
		if (pathname === "/large") {
			return new Response(" ".repeat(10_000), {
				headers: { "content-type": "application/json" },
			});
		}
		if (pathname === "/encoded") {
			return new Response(Bun.gzipSync(JSON.stringify(contracts)), {
				headers: { "content-encoding": "gzip" },
			});
		}
		if (pathname === "/slow") {
			await Bun.sleep(2_000);
			return Response.json(contracts);
		}
		const answer = answers.get(pathname);
		if (answer === undefined) return new Response("missing", { status: 404 });
		return Response.json(answer);
	},
});
afterAll(() => server.stop(true));
const urlOf = (path: string) => `http://127.0.0.1:${server.port}${path}`;
answers.set("/.afora/contracts", contracts);

/** A shop that calls the notes application through a remote. */
const shopSpec = (spec: string, extra: Record<string, unknown> = {}) => ({
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	remotes: {
		notes: {
			spec,
			baseUrl: { env: "NOTES_URL" },
			headers: { authorization: { env: "NOTES_TOKEN", prefix: "Bearer " } },
			...extra,
		},
	},
	useCases: {
		Remember: {
			input: { fields: { title: "text" } },
			response: { fields: { id: "string" } },
			dependencies: { notes: "notes" },
			implementation: { import: "../handlers/remember#Remember" },
		},
	},
	commands: { Shop: { useCases: { remember: "Remember" } } },
});

const REMEMBER_TS = `import { RememberBase } from "../domain/remember.use-case";

export class Remember extends RememberBase {
	override async execute() {
		const { note } = await this.dependencies.notes.AddNote({
			title: this.input.title,
			status: "draft",
		});
		return { id: note.id };
	}
}
`;

async function shop(spec: string, extra: Record<string, unknown> = {}) {
	const dir = await temp({ "src/handlers/remember.ts": REMEMBER_TS });
	await writeFile(
		join(dir, "afora.json"),
		JSON.stringify(shopSpec(spec, extra), null, "\t"),
	);
	return dir;
}

/** Nothing was written: no generated code, no pin. */
const nothingWritten = (dir: string) => {
	expect(existsSync(join(dir, "src/domain"))).toBe(false);
	expect(existsSync(join(dir, "afora.remotes.lock.json"))).toBe(false);
};

describe("remotes: the spec (#315)", () => {
	test("is an additive key of version 1, in the schema and the validator (#315)", () => {
		const spec = shopSpec(urlOf("/.afora/contracts"));
		expect(validateSpec(spec)).toEqual([]);
		expect(Value.Check(specSchema, spec)).toBe(true);
		// normalizeSpec keeps it, so afora_spec_write does not drop it.
		expect(normalizeSpec(spec as Spec).remotes).toEqual(spec.remotes);
	});

	const codes = (remote: Record<string, unknown>, extra = {}) =>
		validateSpec({ version: 1, remotes: { notes: remote }, ...extra }).map(
			(issue) => `${issue.code}@${issue.path.join(".")}`,
		);
	const ok = {
		spec: "https://notes.example.com/.afora/contracts",
		baseUrl: "https://notes.example.com",
	};

	test("a file:, javascript: or http: URL to another host is refused before anything is read (#315)", () => {
		for (const spec of [
			"file:///etc/hosts",
			"javascript:alert(1)",
			"http://notes.example.com/.afora/contracts",
			"data:application/json,{}",
		]) {
			expect(codes({ ...ok, spec })).toEqual([
				"invalid_remote_url@remotes.notes.spec",
			]);
		}
		for (const baseUrl of [
			"file:///tmp",
			"javascript:alert(1)",
			"http://notes.example.com",
		]) {
			expect(codes({ ...ok, baseUrl })).toEqual([
				"invalid_remote_url@remotes.notes.baseUrl",
			]);
		}
		expect(
			codes({
				...ok,
				spec: "http://127.0.0.1:1/x",
				baseUrl: "http://localhost:1",
			}),
		).toEqual([]);
	});

	test("a local document is a JSON file inside the project (#315)", () => {
		expect(codes({ ...ok, spec: "./contracts/notes.json" })).toEqual([]);
		for (const spec of [
			"../notes.json",
			"/etc/notes.json",
			"./notes.ts",
			"./a\\..\\b.json",
		]) {
			expect(codes({ ...ok, spec })).toEqual([
				"invalid_remote_url@remotes.notes.spec",
			]);
		}
	});

	test("credentials are named from the environment, never written in the spec (#315)", () => {
		expect(
			codes({ ...ok, headers: { authorization: "Bearer s3cr3t" } }),
		).toEqual(["remote_credential@remotes.notes.headers.authorization"]);
		expect(
			codes({ ...ok, spec: "https://user:pass@notes.example.com/c" }),
		).toEqual(["invalid_remote_url@remotes.notes.spec"]);
		expect(
			codes({ ...ok, headers: { authorization: { env: "NOTES_TOKEN" } } }),
		).toEqual([]);
		expect(codes({ ...ok, headers: { host: { env: "X" } } })).toEqual([
			"invalid_remote@remotes.notes.headers.host",
		]);
	});

	test("a remote is data: an import, a name of a service or of a declaration is refused (#315)", () => {
		expect(codes({ ...ok, import: "./notes.ts#notes" })).toEqual([
			"remote_code@remotes.notes.import",
		]);
		expect(
			codes(ok, { services: { notes: { import: "./s.ts#notes" } } }),
		).toEqual(["duplicate_name@remotes.notes"]);
		expect(
			validateSpec({ version: 1, remotes: { contracts: ok } }).map(
				(issue) => issue.code,
			),
		).toEqual(["invalid_name"]);
	});

	test("generate() writes nothing for a remote whose contracts it was not given (#315)", () => {
		const spec = shopSpec(urlOf("/.afora/contracts")) as Spec;
		try {
			generate(spec);
			throw new Error("generated");
		} catch (error) {
			expect(error).toBeInstanceOf(InvalidSpecError);
			expect(
				(error as InvalidSpecError).issues.map((issue) => issue.code),
			).toEqual(["remote_unpinned"]);
		}
	});
});

describe("remotes: generate and check (#315)", () => {
	test("generate writes the service and a pin; check passes with no network while the pin matches, and fails with a diff when a file changed (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		const made = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(made.output).toContain("afora.remotes.lock.json");
		expect(made.code).toBe(0);
		const service = await readFile(
			join(dir, "src/domain/remotes/notes.ts"),
			"utf8",
		);
		expect(service).toContain('remoteServiceOf("notes", contracts');
		expect(service).toContain('env("NOTES_URL")');
		expect(service).toContain(
			`authorization: \`Bearer \${env("NOTES_TOKEN")}\``,
		);
		const app = await readFile(join(dir, "src/domain/application.ts"), "utf8");
		expect(app).toContain("notes: notes.factory");
		const pin = JSON.parse(
			await readFile(join(dir, "afora.remotes.lock.json"), "utf8"),
		);
		expect(pin.lockVersion).toBe(1);
		expect(pin.remotes.notes.spec).toBe(urlOf("/.afora/contracts"));
		expect(pin.remotes.notes.document).toEqual(contracts);
		expect(pin.remotes.notes.sha256).toMatch(/^[0-9a-f]{64}$/);

		// The generated code, the use case calling the remote included, type-checks.
		const tsc = await run(dir, "bunx", "tsc", "--noEmit", "-p", dir);
		expect(tsc.output).toBe("");
		expect(tsc.code).toBe(0);
		// And is clean for Biome, as every generated file.
		await writeFile(join(dir, "biome.json"), BIOME_CONFIG);
		const biome = await run(
			dir,
			BIOME,
			"check",
			`--config-path=${dir}`,
			join(dir, "src/domain/remotes"),
		);
		expect(biome.output).not.toContain("error");
		expect(biome.code).toBe(0);

		// check reads no network: the remote may change or vanish.
		const before = hits.length;
		answers.delete("/.afora/contracts");
		try {
			const checked = await run(dir, "bun", CLI, "check", "--no-discover");
			expect(checked.output).toContain("is valid");
			expect(checked.code).toBe(0);
			const again = await run(
				dir,
				"bun",
				CLI,
				"generate",
				"--check",
				"--no-discover",
			);
			expect(again.output).toContain("up to date");
			expect(again.code).toBe(0);
		} finally {
			answers.set("/.afora/contracts", contracts);
		}
		expect(hits.length).toBe(before);

		// A generated file changed: a diff, exit 1.
		const path = join(dir, "src/domain/remotes/notes.contracts.ts");
		const text = await readFile(path, "utf8");
		await writeFile(path, text.replace('path: "/notes"', 'path: "/elsewhere"'));
		const drifted = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(drifted.output).toContain(
			"--- src/domain/remotes/notes.contracts.ts (on disk)",
		);
		expect(drifted.output).toContain(
			'-\troute: { method: "post", path: "/elsewhere"',
		);
		expect(drifted.output).toContain(
			'+\troute: { method: "post", path: "/notes"',
		);
		expect(drifted.code).toBe(1);
		await writeFile(path, text);

		// The pin edited by hand: its hash no longer matches.
		pin.remotes.notes.document.useCases.Purge.route.path = "/all";
		await writeFile(join(dir, "afora.remotes.lock.json"), JSON.stringify(pin));
		const edited = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(edited.output).toContain("remote_pin");
		expect(edited.code).toBe(1);
	}, 120_000);

	test("a remote changed upstream is a diff in the pin, written only by generate (#315)", async () => {
		answers.set("/v2", contracts);
		const dir = await shop(urlOf("/v2"));
		expect((await run(dir, "bun", CLI, "generate", "--no-discover")).code).toBe(
			0,
		);
		const first = await readFile(join(dir, "afora.remotes.lock.json"), "utf8");
		const changed = structuredClone(contracts) as {
			useCases: Record<string, { description?: string }>;
		};
		(changed.useCases.AddNote as { description?: string }).description =
			"Writes a note, v2.";
		answers.set("/v2", changed);
		expect((await run(dir, "bun", CLI, "check", "--no-discover")).code).toBe(0);
		expect(await readFile(join(dir, "afora.remotes.lock.json"), "utf8")).toBe(
			first,
		);
		const regenerated = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(regenerated.output).toContain("wrote");
		expect(
			await readFile(join(dir, "afora.remotes.lock.json"), "utf8"),
		).toContain("Writes a note, v2.");
	});

	test("a same-origin redirect and a local JSON file are read (#315)", async () => {
		const redirected = await shop(urlOf("/same-origin"));
		expect(
			(await run(redirected, "bun", CLI, "generate", "--no-discover")).code,
		).toBe(0);
		const local = await shop("./notes.contracts.json");
		await writeFile(
			join(local, "notes.contracts.json"),
			JSON.stringify(contracts),
		);
		const made = await run(local, "bun", CLI, "generate", "--no-discover");
		expect(made.code).toBe(0);
		expect(existsSync(join(local, "src/domain/remotes/notes.ts"))).toBe(true);
	});

	test("a remote taken out of the spec takes its files and its pin with it (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		expect((await run(dir, "bun", CLI, "generate", "--no-discover")).code).toBe(
			0,
		);
		const spec = shopSpec("unused") as Record<string, unknown>;
		delete spec.remotes;
		spec.useCases = {};
		spec.commands = {};
		await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
		const made = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(made.output).toContain("removed src/domain/remotes/notes.ts");
		expect(made.code).toBe(0);
		expect(existsSync(join(dir, "src/domain/remotes/notes.contracts.ts"))).toBe(
			false,
		);
		expect(existsSync(join(dir, "afora.remotes.lock.json"))).toBe(false);
	});

	test("check without a pin fails and names generate (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		const checked = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(checked.output).toContain("remote_unpinned");
		expect(checked.code).toBe(1);
	});
});

describe("remotes: refusals (#315)", () => {
	const codeDocs: [string, Record<string, unknown>, string][] = [
		[
			"an import",
			{ ...contracts, services: { mail: { import: "./mail.ts#mail" } } },
			"remotes.notes.document.services.mail.import",
		],
		[
			"a run step",
			{
				version: 1,
				useCases: {
					Ping: {
						route: { method: "post", path: "/ping" },
						input: { fields: {} },
						response: { fields: {} },
						implementation: {
							steps: [{ run: "x", fn: { import: "./x.ts#x" } }, { return: {} }],
						},
					},
				},
			},
			"remotes.notes.document.useCases.Ping.implementation",
		],
		[
			"a step naming code",
			{
				version: 1,
				useCases: {
					Ping: {
						route: { method: "post", path: "/ping" },
						input: { fields: {} },
						response: { fields: {} },
						steps: [{ invoke: "$x", method: "run" }],
					},
				},
			},
			"remotes.notes.document.useCases.Ping.steps",
		],
		[
			"extends",
			{ ...contracts, extends: ["../secrets/afora.json"] },
			"remotes.notes.document.extends",
		],
	];
	for (const [what, document, path] of codeDocs) {
		test(`a remote document with ${what} is rejected with remote_code, and nothing is written (#315)`, async () => {
			const at = `/code-${what.replace(/ /g, "-")}`;
			answers.set(at, document);
			const dir = await shop(urlOf(at));
			const failed = await run(dir, "bun", CLI, "generate", "--no-discover");
			expect(failed.output).toContain(`${path}: [remote_code]`);
			expect(failed.output).toContain("Nothing was written");
			expect(failed.code).toBe(1);
			nothingWritten(dir);
		});
	}

	test("a field named import or run is a name, not code (#315)", async () => {
		const document = {
			version: 1,
			useCases: {
				Go: {
					route: { method: "post", path: "/go" },
					input: { fields: { import: "string", run: "integer" } },
					response: { fields: {} },
				},
			},
		};
		answers.set("/field-names", document);
		const dir = await shop(urlOf("/field-names"));
		await writeFile(
			join(dir, "src/handlers/remember.ts"),
			REMEMBER_TS.replace(
				/const \{ note \}[\s\S]*?return \{ id: note.id \};/,
				'await this.dependencies.notes.Go({ import: "x", run: 1 });\n\t\treturn { id: "x" };',
			),
		);
		const made = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(made.code).toBe(0);
	});

	for (const [what, spec] of [
		["a file: URL", "file:///etc/hosts"],
		["a javascript: URL", "javascript:alert(1)"],
		[
			"an http: URL to a host that is not loopback",
			"http://notes.example.com/.afora/contracts",
		],
	] as const) {
		test(`${what} exits 1 and writes nothing (#315)`, async () => {
			const dir = await shop(spec);
			const failed = await run(dir, "bun", CLI, "generate", "--no-discover");
			expect(failed.output).toContain("invalid_remote_url");
			expect(failed.code).toBe(1);
			nothingWritten(dir);
		});
	}

	for (const [what, path, args, said] of [
		[
			"an oversized body",
			"/large",
			["--max-bytes", "1000"],
			"more than 1000 bytes",
		],
		[
			"a redirect to another origin",
			"/other-origin",
			[],
			"redirects to another origin",
		],
		["a redirect to file:", "/to-file", [], "redirects to another origin"],
		["a timeout", "/slow", ["--timeout", "200"], "did not answer in 200 ms"],
	] as const) {
		test(`${what} exits 1 and writes nothing (#315)`, async () => {
			const dir = await shop(urlOf(path));
			const failed = await run(
				dir,
				"bun",
				CLI,
				"generate",
				"--no-discover",
				...args,
			);
			expect(failed.output).toContain(said);
			expect(failed.output).toContain("Nothing was written");
			expect(failed.code).toBe(1);
			nothingWritten(dir);
		});
	}

	test("SEC-117: a document is asked for without encoding, and an encoded one is not read", async () => {
		const limits = { maxBytes: 1_000_000, timeout: 5_000 };
		expect(await fetchDocument(urlOf("/.afora/contracts"), limits)).toEqual({
			text: JSON.stringify(contracts),
		});
		expect(asked.at(-1)).toBe("identity");
		expect(await fetchDocument(urlOf("/encoded"), limits)).toEqual({
			reason: expect.stringContaining("answered with an encoded body"),
		});
	});

	test("a local document outside the project, or through a link out of it, is not read (#315)", async () => {
		const dir = await shop("./notes.json");
		await symlink("/etc/hosts", join(dir, "notes.json"));
		const failed = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(failed.code).toBe(1);
		nothingWritten(dir);
	});
});

describe("remotes: no code from the network (#315)", () => {
	test("the fetch path never imports, evaluates or compiles what it reads (#315)", async () => {
		const main = await readFile(join(SRC, "main.ts"), "utf8");
		/** The text of the function `name` of main.ts, to its closing brace at the start of a line. */
		const fn = (name: string) => {
			const start = main.indexOf(`async function ${name}(`);
			expect(start).toBeGreaterThan(-1);
			return main.slice(start, main.indexOf("\n}\n", start));
		};
		const sources = [
			await readFile(join(SRC, "remote-fetch.ts"), "utf8"),
			await readFile(join(SRC, "remotes.ts"), "utf8"),
			fn("readRemotes"),
			fn("remotesMatchPin"),
			fn("client"),
		];
		for (const source of sources) {
			expect(source).not.toContain("import(");
			expect(source).not.toMatch(/\beval\s*\(/);
			expect(source).not.toContain("new Function");
			expect(source).not.toContain("Function(");
			expect(source).not.toContain("require(");
		}
	});
});

describe("remotes, after review (#315)", () => {
	test("a pin that is a symbolic link is refused: nothing outside the project is read, written or removed (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		const victim = join(dir, "..", `victim-${Date.now()}.txt`);
		await writeFile(victim, "keep me\n");
		dirs.push(victim);
		await symlink(victim, join(dir, "afora.remotes.lock.json"));
		const made = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(made.output).toContain("refused ");
		expect(made.output).toContain("symlink");
		expect(made.output).toContain("Nothing was written");
		expect(made.code).toBe(1);
		expect(await readFile(victim, "utf8")).toBe("keep me\n");
		expect(existsSync(join(dir, "src/domain"))).toBe(false);
		const checked = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(checked.output).toContain("symlink");
		expect(checked.code).toBe(1);
		// With no remote left, the link is not removed either.
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({ version: 1, name: "shop" }),
		);
		const plain = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(plain.code).toBe(1);
		expect(await readFile(victim, "utf8")).toBe("keep me\n");
	});

	test("remote_code reads the document by position: a variant tagged run is data, an import in a service is code (#315)", () => {
		const document = {
			version: 1,
			blueprints: {
				Running: { fields: { km: "integer" } },
				Walking: { fields: { steps: "integer" } },
			},
			useCases: {
				Move: {
					route: { method: "post", path: "/move" },
					input: {
						fields: {
							how: {
								variant: {
									key: "kind",
									of: { run: "Running", steps: "Walking" },
								},
							},
							use: { type: "string", with: { pattern: "^import$" } },
						},
					},
					response: { fields: {} },
				},
			},
		};
		expect(remoteDocumentIssues(document, "moves")).toEqual([]);
		const codes = (value: unknown) =>
			remoteDocumentIssues(value, "moves").map(
				(found) => `${found.code}@${found.path.slice(3).join(".")}`,
			);
		expect(
			codes({ ...document, services: { mail: { import: "./mail.ts#mail" } } }),
		).toEqual(["remote_code@services.mail.import"]);
		expect(
			codes({ ...document, services: { mail: { use: "smtpMail" } } }),
		).toEqual(["remote_code@services.mail.use"]);
	});

	test("check --out reads the files where generate --out wrote them (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		const made = await run(
			dir,
			"bun",
			CLI,
			"generate",
			"--no-discover",
			"--out",
			"gen",
		);
		expect(made.code).toBe(0);
		expect(existsSync(join(dir, "gen/remotes/notes.ts"))).toBe(true);
		const checked = await run(
			dir,
			"bun",
			CLI,
			"check",
			"--no-discover",
			"--out",
			"gen",
		);
		expect(checked.output).toContain("is valid");
		expect(checked.code).toBe(0);
	});

	test("generate --check reports a pin no remote needs as stale (#315)", async () => {
		const dir = await temp();
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({ version: 1, name: "plain" }),
		);
		expect((await run(dir, "bun", CLI, "generate", "--no-discover")).code).toBe(
			0,
		);
		await writeFile(
			join(dir, "afora.remotes.lock.json"),
			JSON.stringify({ lockVersion: 1, remotes: {} }),
		);
		const checked = await run(
			dir,
			"bun",
			CLI,
			"generate",
			"--check",
			"--no-discover",
		);
		expect(checked.output).toContain("stale ");
		expect(checked.output).toContain("afora.remotes.lock.json");
		expect(checked.code).toBe(1);
		expect(existsSync(join(dir, "afora.remotes.lock.json"))).toBe(true);
	});

	test("client --from a URL refuses a document with code, as generate does (#315)", async () => {
		answers.set("/client-code", {
			...contracts,
			services: { mail: { import: "./mail.ts#mail" } },
		});
		const dir = await temp();
		const failed = await run(
			dir,
			"bun",
			CLI,
			"client",
			"--from",
			urlOf("/client-code"),
		);
		expect(failed.output).toContain("[remote_code]");
		expect(failed.output).toContain("Nothing was written");
		expect(failed.code).toBe(1);
		expect(existsSync(join(dir, "src/client"))).toBe(false);
	});

	test("a remote named with a reserved word is refused (#315)", () => {
		for (const name of ["delete", "class", "await", "yield"]) {
			expect(
				validateSpec({
					version: 1,
					remotes: {
						[name]: {
							spec: "https://x.example.com/c",
							baseUrl: "https://x.example.com",
						},
					},
				}).map((found) => `${found.code}@${found.path.join(".")}`),
			).toEqual([`invalid_name@remotes.${name}`]);
		}
	});

	test("generate reports the use cases of a remote a client cannot call, as client does (#315)", async () => {
		answers.set("/no-route", {
			...contracts,
			useCases: {
				...(contracts.useCases as Record<string, unknown>),
				Quiet: { input: { fields: {} }, response: { fields: {} } },
			},
		});
		const dir = await shop(urlOf("/no-route"));
		const made = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(made.output).toContain(
			"skipped remotes.notes.document.useCases.Quiet: [client_no_route]",
		);
		expect(made.output).toContain("not in their services");
		expect(made.code).toBe(0);
		const checked = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(checked.output).toContain("[client_no_route]");
		expect(checked.code).toBe(0);
	});
});

describe("remotes, after the second review (#315)", () => {
	test("the hooks of the options of a standard use case are code; its other options are data (#315)", () => {
		const document = {
			version: 1,
			entities: { Note: { fields: { title: "text" } } },
			repositories: { Notes: { entity: "Note", actions: ["create"] } },
			useCases: {
				AddNote: {
					generic: "create",
					repository: "Notes",
					route: { method: "post", path: "/notes" },
					options: {
						as: "note",
						before: { import: "./hooks.ts#before" },
						after: { import: "./hooks.ts#after" },
					},
				},
			},
		};
		expect(
			remoteDocumentIssues(document, "notes").map(
				(found) => `${found.code}@${found.path.slice(3).join(".")}`,
			),
		).toEqual([
			"remote_code@useCases.AddNote.options.before",
			"remote_code@useCases.AddNote.options.after",
		]);
	});

	test("a pin that is a dangling symbolic link is refused, not a crash, and a spec without remotes is not stopped by it (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		await symlink(
			join(dir, "nowhere.json"),
			join(dir, "afora.remotes.lock.json"),
		);
		for (const args of [["generate"], ["check"], ["generate", "--check"]]) {
			const failed = await run(dir, "bun", CLI, ...args, "--no-discover");
			expect(failed.output).toContain("refused afora.remotes.lock.json:");
			expect(failed.output).toContain("dangling");
			expect(failed.output).not.toContain("ENOENT");
			expect(failed.code).toBe(1);
		}
		expect(existsSync(join(dir, "src/domain"))).toBe(false);
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({ version: 1, name: "plain" }),
		);
		const plain = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(plain.code).toBe(0);
		const checked = await run(dir, "bun", CLI, "check", "--no-discover");
		expect(checked.code).toBe(0);
	});

	test("the pin is written through a file beside it, renamed over it, and printed as the other files are (#315)", async () => {
		const dir = await shop(urlOf("/.afora/contracts"));
		const made = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(made.code).toBe(0);
		expect(made.output).toContain("\nwrote afora.remotes.lock.json\n");
		expect(made.output).not.toContain(`wrote ${dir}`);
		expect(
			(await readdir(dir)).filter((name) => name.endsWith(".tmp")),
		).toEqual([]);
		const spec = shopSpec("unused") as Record<string, unknown>;
		delete spec.remotes;
		spec.useCases = {};
		spec.commands = {};
		await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
		const removed = await run(dir, "bun", CLI, "generate", "--no-discover");
		expect(removed.output).toContain("\nremoved afora.remotes.lock.json\n");
	});
});
