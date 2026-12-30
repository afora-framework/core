/**
 * Each template as a user gets it: made by create-afora in a temporary
 * directory and installed, with the @afora/* packages of this repository
 * packed from their builds (run `bun run build:packages` at the root first),
 * the rest from the registry. Then `check` (afora check and afora generate
 * --check), `generate` (the generated files must equal the committed ones),
 * the type check, the tests of the template on Bun, and a smoke of the
 * project built for Node, run by the `node` on the PATH (22 in CI).
 *
 * The dynamodb template's own tests need DynamoDB Local: they run when
 * DYNAMODB_ENDPOINT is set (as in CI), and are skipped otherwise.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	filesUnder,
	packWorkspace,
	projectOf,
	sh,
	tempDir,
} from "../scripts/project";
import { TEMPLATE_NAMES, TEMPLATES_DIR } from "../src/templates";

const MINUTE = 60_000;

/** What each template generates and commits, besides src/domain/. */
const GENERATED: Readonly<Record<string, readonly string[]>> = {
	memory: ["src/domain"],
	drizzle: ["src/domain", "drizzle"],
	dynamodb: ["src/domain"],
};

/** The templates whose code runs on Node: drizzle opens bun:sqlite. */
const ON_NODE = new Set(["memory", "dynamodb"]);

/** Imports the application, starts it, reads its OpenAPI document and sends an invalid body. */
const SMOKE = `import { App } from "./src/domain/index.ts";

await App.start();
const api = App.outputs.Api.build();
const docs = await api.request("/openapi.json");
const invalid = await api.request("/api/users", {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify({ name: "Ana", email: "nope" }),
});
await App.stop();
if (docs.status !== 200 || invalid.status !== 400) {
	console.error(\`unexpected statuses: \${docs.status} \${invalid.status}\`);
	process.exit(1);
}
console.log(\`ok on node \${process.version}\`);
`;

/** The templates with a server of their own for Node (Dockerfile.node). */
const NODE_SERVER = ON_NODE;

/** A port nothing listens on. */
const freePort = () => {
	const server = Bun.serve({ port: 0, fetch: () => new Response() });
	const { port } = server;
	server.stop(true);
	return String(port);
};

/**
 * Starts the server `command` in `dir`, asks /health and /ready, then ends it
 * with SIGTERM: what each answered and the exit code.
 */
async function served(
	command: readonly string[],
	dir: string,
	env: Record<string, string>,
) {
	const port = freePort();
	const child = Bun.spawn([...command], {
		cwd: dir,
		env: { ...process.env, NODE_ENV: "", ...env, PORT: port },
		stdout: "ignore",
		stderr: "inherit",
	});
	const get = async (path: string) => {
		for (let attempt = 0; ; attempt++) {
			try {
				const response = await fetch(`http://127.0.0.1:${port}${path}`);
				return { status: response.status, body: await response.json() };
			} catch (error) {
				if (attempt >= 200 || child.exitCode !== null) throw error;
				await Bun.sleep(50);
			}
		}
	};
	try {
		const health = await get("/health");
		const ready = await get("/ready");
		child.kill("SIGTERM");
		return { health, ready, code: await child.exited };
	} finally {
		child.kill("SIGKILL");
	}
}

/**
 * How `template` reaches its database here: the dynamodb one has a table only
 * with DYNAMODB_ENDPOINT, and is otherwise pointed at nothing.
 */
function databaseOf(
	template: string,
	dir: string,
): {
	env: Record<string, string>;
	ready: { status: number; body: object };
} {
	const ready = { status: 200, body: { status: "ready", failed: [] } };
	if (template !== "dynamodb") return { env: {}, ready };
	if (process.env.DYNAMODB_ENDPOINT) {
		expectOk(sh(["bun", "run", "db:create"], dir, { NODE_ENV: "" }));
		return { env: {}, ready };
	}
	return {
		env: { DYNAMODB_ENDPOINT: "http://127.0.0.1:1" },
		ready: {
			status: 503,
			body: { status: "unavailable", failed: ["default"] },
		},
	};
}

let tarballs: Record<string, string>;
beforeAll(async () => {
	tarballs = packWorkspace(await tempDir("packs"));
}, 2 * MINUTE);

const expectOk = (result: { code: number; output: string }) => {
	if (result.code !== 0) throw new Error(result.output);
	return result.output;
};

describe.each(TEMPLATE_NAMES)("the template %s", (template) => {
	let dir: string;
	beforeAll(async () => {
		dir = await projectOf(template, await tempDir(template), tarballs);
	}, 5 * MINUTE);

	test(
		`check, then generate: the generated files equal the committed ones (#320)`,
		async () => {
			expect(expectOk(sh(["bun", "run", "check"], dir))).toContain("is valid.");
			expect(expectOk(sh(["bun", "run", "generate"], dir))).toContain(
				"Everything is up to date.",
			);
			for (const path of GENERATED[template] ?? []) {
				const committed = await filesUnder(join(TEMPLATES_DIR, template, path));
				expect(committed.length, path).toBeGreaterThan(0);
				expect(await filesUnder(join(dir, path)), path).toEqual(committed);
				for (const file of committed)
					expect(await readFile(join(dir, path, file), "utf8"), file).toBe(
						await readFile(join(TEMPLATES_DIR, template, path, file), "utf8"),
					);
			}
			if (template === "drizzle") {
				// drizzle-kit finds no change of the tables: the migration is up to date.
				expect(
					expectOk(sh(["bunx", "drizzle-kit", "generate"], dir)),
				).toContain("No schema changes");
				expect(await filesUnder(join(dir, "drizzle"))).toEqual(
					await filesUnder(join(TEMPLATES_DIR, template, "drizzle")),
				);
			}
		},
		2 * MINUTE,
	);

	test(
		"the project type-checks",
		() => {
			expectOk(sh(["bun", "run", "typecheck"], dir));
		},
		MINUTE,
	);

	const needsDynamo = template === "dynamodb" && !process.env.DYNAMODB_ENDPOINT;
	test.skipIf(needsDynamo)(
		"its tests pass on Bun (#320)",
		() => {
			const output = expectOk(sh(["bun", "run", "test"], dir));
			expect(output).toContain(" 0 fail");
		},
		2 * MINUTE,
	);

	test.skipIf(!ON_NODE.has(template))(
		"its application, built for Node, starts and serves on Node (#320)",
		async () => {
			await writeFile(join(dir, "smoke.ts"), SMOKE);
			expectOk(
				sh(
					[
						"bun",
						"build",
						"smoke.ts",
						"--target",
						"node",
						"--outfile",
						"dist/smoke.mjs",
					],
					dir,
				),
			);
			expect(expectOk(sh(["node", "dist/smoke.mjs"], dir))).toContain(
				"ok on node v",
			);
		},
		2 * MINUTE,
	);

	test(
		"its server answers /health and /ready, and ends on SIGTERM (#680)",
		async () => {
			const { env, ready } = databaseOf(template, dir);
			expect(
				await served([process.execPath, "src/server.ts"], dir, env),
			).toEqual({
				health: { status: 200, body: { status: "ok" } },
				ready,
				code: 0,
			});
		},
		2 * MINUTE,
	);

	test.skipIf(!NODE_SERVER.has(template))(
		"its server for Node, built as Dockerfile.node builds it, does the same (#680)",
		async () => {
			const { env, ready } = databaseOf(template, dir);
			expectOk(
				sh(
					[
						...["bun", "build", "src/server.node.ts", "--env", "disable"],
						...["--target", "node"],
						...["--outfile", "dist/server.mjs"],
					],
					dir,
				),
			);
			expect(await served(["node", "dist/server.mjs"], dir, env)).toEqual({
				health: { status: 200, body: { status: "ok" } },
				ready,
				code: 0,
			});
		},
		2 * MINUTE,
	);
});

/** The servers the template with MySQL is run against, those CI sets. */
const SERVERS = [
	["MySQL", process.env.AFORA_MYSQL_URL],
	["MariaDB", process.env.AFORA_MARIADB_URL],
] as const;

// GitHub sets GITHUB_JOB, so a variable lost cannot leave these out of the
// required job.
test("the required job runs the mysql project on both servers (#681)", () => {
	if (process.env.GITHUB_JOB !== "packages") return;
	for (const [, url] of SERVERS) expect(url).toBeTruthy();
});

/** Runs one statement on the server of `url`, with the mysql2 of the project. */
const statement = (dir: string, url: string, sql: string) =>
	expectOk(
		sh(
			[
				process.execPath,
				"-e",
				'const { createConnection } = require("mysql2/promise"); const [url, sql] = process.argv.slice(1); const connection = await createConnection(url); await connection.query(sql); await connection.end();',
				url,
				sql,
			],
			dir,
		),
	);

describe.skipIf(SERVERS.every(([, url]) => !url))(
	"the template drizzle with MySQL",
	() => {
		let dir: string;
		beforeAll(async () => {
			dir = await projectOf(
				"drizzle",
				await tempDir("drizzle-mysql"),
				tarballs,
				"app",
				["--database", "mysql"],
			);
		}, 5 * MINUTE);

		test(
			"check and generate give the committed files, and it type-checks (#681)",
			async () => {
				expect(expectOk(sh(["bun", "run", "check"], dir))).toContain(
					"is valid.",
				);
				expect(expectOk(sh(["bun", "run", "generate"], dir))).toContain(
					"Everything is up to date.",
				);
				expect(
					expectOk(sh(["bunx", "drizzle-kit", "generate"], dir)),
				).toContain("No schema changes");
				expectOk(sh(["bun", "run", "typecheck"], dir));
			},
			2 * MINUTE,
		);

		for (const [server, url] of SERVERS) {
			test.skipIf(!url)(
				`the mysql project migrates, passes its tests and serves on ${server} (#681)`,
				async () => {
					const database = `afora_template_${process.pid}`;
					const target = new URL(url as string);
					target.pathname = "";
					const root = target.href;
					target.pathname = database;
					const env = { DATABASE_URL: target.href };
					statement(dir, root, `drop database if exists ${database}`);
					statement(dir, root, `create database ${database}`);
					try {
						// Twice: a database that is up to date is left as it is.
						for (let time = 0; time < 2; time++)
							expectOk(sh(["bun", "run", "db:migrate"], dir, env));
						for (let time = 0; time < 2; time++)
							expect(expectOk(sh(["bun", "run", "test"], dir, env))).toContain(
								" 0 fail",
							);
						expect(
							await served([process.execPath, "src/server.ts"], dir, env),
						).toEqual({
							health: { status: 200, body: { status: "ok" } },
							ready: { status: 200, body: { status: "ready", failed: [] } },
							code: 0,
						});
					} finally {
						statement(dir, root, `drop database if exists ${database}`);
					}
				},
				3 * MINUTE,
			);
		}
	},
);
