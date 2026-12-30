/**
 * Builds the image of the reference application and runs it with compose,
 * against a database of its own in a running Postgres (`E2E_POSTGRES_URL`).
 * Needs Docker and the built packages (see scripts/context.ts).
 *
 *   bun scripts/image-test.ts
 *
 * It removes the containers, the volume, the image and the database it made.
 */
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contextOf, EXAMPLE } from "./context.ts";
import { addressOf, answers, composeOf, must, sh } from "./docker.ts";
import { databaseFor, secretsOfRun } from "./local.ts";

const NAME = `afora-b8-ref-img-${process.pid}`;
const IMAGE = `${NAME}:test`;

function expect(what: string, actual: unknown, expected: unknown) {
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(
			`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
		);
	}
}

const database = await databaseFor(NAME.replaceAll("-", "_"));
const context = await mkdtemp(join(tmpdir(), `${NAME}-`));
const env = {
	...secretsOfRun(),
	APP_IMAGE: IMAGE,
	APP_VERSION: "test",
	MEMBERSHIPS_DB: database.url,
	PORT: "0",
};
// The .env a reader makes from the example, with its secrets filled in: the
// values of the process win over it, so what it leaves empty is what is tried.
const envFile = join(context, ".env.filled");
await writeFile(
	envFile,
	(await readFile(join(EXAMPLE, ".env.example"), "utf8"))
		.replace(/^JWT_SECRET=$/m, `JWT_SECRET=${env.JWT_SECRET}`)
		.replace(
			/^PAYMENTS_WEBHOOK_SECRET=$/m,
			`PAYMENTS_WEBHOOK_SECRET=${env.PAYMENTS_WEBHOOK_SECRET}`,
		),
);
const compose = (...args: string[]) =>
	must([...composeOf(NAME), "--env-file", envFile, ...args], { env });
let url = "";
const get = async (path: string) => {
	const response = await fetch(`${url}${path}`);
	return [response.status, await response.json()];
};
const up = async () => {
	compose("up", "--detach", "--no-deps", "app");
	url = addressOf(NAME, env);
	expect("the start", await answers(() => `${url}/ready`, 120_000), true);
};
const tables = async () =>
	(
		await database.query`
			select relname, oid::int as oid from pg_class
			where relkind = 'r' and relnamespace = 'public'::regnamespace
			order by relname`
	).map((row: { relname: string; oid: number }) => `${row.relname}:${row.oid}`);
const account = {
	name: "Ana",
	email: "ana@example.com",
	password: "Ana-S3cret-pass!",
};

try {
	await contextOf(context);
	must(["docker", "build", "--tag", IMAGE, context]);
	await up();
	const container = compose("ps", "--quiet", "app");

	expect("/health", await get("/health"), [200, { status: "ok" }]);
	expect("/ready", await get("/ready"), [200, { status: "ready", failed: [] }]);
	expect(
		"root",
		must(["docker", "exec", container, "id", "-u"]) === "0",
		false,
	);
	await database.away(true);
	// The answer of /ready is kept for a second.
	await Bun.sleep(1500);
	const [status, body] = (await get("/ready")) as [number, { status: string }];
	expect(
		"/ready with no database",
		[status, body.status],
		[503, "unavailable"],
	);
	expect("/health with no database", (await get("/health"))[0], 200);
	await database.away(false);
	expect("ready again", await answers(() => `${url}/ready`, 15_000), true);
	console.log(
		"ok: the image answers /health and /ready, and 503 with the database away (#693)",
	);

	const registered = await fetch(`${url}/api/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(account),
	});
	expect("register", registered.status, 200);
	const before = await tables();
	expect("the migration made tables", before.length > 0, true);

	// A request whose body is half sent when SIGTERM arrives.
	const sent = JSON.stringify({
		email: account.email,
		password: account.password,
	});
	const port = Number(new URL(url).port);
	let answer = "";
	const closed = Promise.withResolvers<void>();
	const socket = await Bun.connect({
		hostname: "127.0.0.1",
		port,
		socket: {
			data: (_, chunk) => {
				answer += chunk.toString();
			},
			close: () => closed.resolve(),
		},
	});
	socket.write(
		`POST /api/login HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${sent.length}\r\nconnection: close\r\n\r\n${sent.slice(0, 10)}`,
	);
	await Bun.sleep(300);
	const stopping = Bun.spawn(["docker", "stop", "--timeout", "15", container], {
		stdout: "ignore",
	});
	await Bun.sleep(1000);
	socket.write(sent.slice(10));
	await Promise.race([closed.promise, Bun.sleep(10_000)]);
	await stopping.exited;
	expect("the open request", answer.split("\r\n")[0], "HTTP/1.1 200 OK");
	expect(
		"exit code",
		must(["docker", "inspect", "-f", "{{.State.ExitCode}}", container]),
		"0",
	);
	console.log("ok: SIGTERM with a request open answers it and exits 0 (#693)");

	await up();
	const login = await fetch(`${url}/api/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: sent,
	});
	expect("the account after a restart", login.status, 200);
	expect("the tables after a restart", await tables(), before);
	const file = compose("exec", "--no-TTY", "app", "cat", "data/status.jsonl");
	expect("status lines", file.includes("POST /api/login"), true);
	console.log(
		"ok: started again, the data is kept and the migration is not applied again (#693)",
	);
} catch (error) {
	console.error(sh([...composeOf(NAME), "ps", "--all"], { env }).output);
	console.error(sh([...composeOf(NAME), "logs", "app"], { env }).output);
	throw error;
} finally {
	sh([...composeOf(NAME), "down", "--volumes", "--timeout", "15"], { env });
	sh(["docker", "rmi", "--force", IMAGE]);
	await database.drop();
	await rm(context, { recursive: true, force: true });
}
