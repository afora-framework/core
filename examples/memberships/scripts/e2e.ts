/**
 * The reference application from end to end, in its image: compose, a database
 * of its own in a running Postgres (`E2E_POSTGRES_URL`) and a local SMTP sink
 * (Mailpit, with STARTTLS). Needs Docker, openssl and the built packages.
 *
 *   bun scripts/e2e.ts
 *
 * It removes the containers, the volume, the image and the database it made.
 */
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readStatus } from "../src/status.ts";
import { contextOf, EXAMPLE } from "./context.ts";
import { answers, COMPOSE, must, sh } from "./docker.ts";
import { databaseFor, secretsOfRun } from "./local.ts";
import { incidentsOf, pageOf } from "./status-page.ts";

const NAME = `afora-b8-ref-e2e-${process.pid}`;
const IMAGE = `${NAME}:test`;
const SINK = `${NAME}-mail`;
const MAILPIT =
	"axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721";

function expect(what: string, actual: unknown, expected: unknown) {
	if (JSON.stringify(actual) !== JSON.stringify(expected)) {
		throw new Error(
			`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
		);
	}
}

/**
 * Waits for `done` to be true. The time is counted in tries and not on the
 * clock: a machine that sleeps in the middle has not waited.
 */
async function until(what: string, done: () => Promise<boolean>, ms = 60_000) {
	let tries = ms / 250;
	while (!(await done())) {
		if (tries-- <= 0) throw new Error(`Timed out waiting for ${what}.`);
		await Bun.sleep(250);
	}
}

const dir = await mkdtemp(join(tmpdir(), `${NAME}-`));
const database = await databaseFor(NAME.replaceAll("-", "_"));
const secrets = secretsOfRun();
let env: Record<string, string> = {};
let override = "";
const argv = () => [
	"docker",
	"compose",
	"--project-name",
	NAME,
	"--file",
	COMPOSE,
	"--file",
	override,
];
const compose = (...args: string[]) => must([...argv(), ...args], { env });
const published = (port: number) =>
	`http://${compose("port", "app", String(port))}`;
let url = "";
let control = "";
const up = async () => {
	compose("up", "--detach", "--no-deps", "app");
	url = published(3000);
	control = published(3999);
	expect("the start", await answers(() => `${url}/ready`, 120_000), true);
};

/** `Answer` is what the route is expected to answer when it succeeds. */
async function call<Answer = unknown>(
	path: string,
	body?: unknown,
	token?: string,
): Promise<Answer> {
	const response = await fetch(`${url}/api${path}`, {
		method: body === undefined ? "GET" : "POST",
		headers: {
			...(body !== undefined && { "content-type": "application/json" }),
			...(token && { authorization: `Bearer ${token}` }),
		},
		...(body !== undefined && { body: JSON.stringify(body) }),
	});
	const answer: unknown = await response.json();
	if (!response.ok) {
		throw new Error(`${path}: ${response.status} ${JSON.stringify(answer)}`);
	}
	return answer as Answer;
}

interface Webhook {
	readonly headers: Record<string, string>;
	readonly body: string;
}

const send = async ({ headers, body }: Webhook) =>
	(
		await fetch(`${url}/api/billing/webhook`, {
			method: "POST",
			headers: { "content-type": "application/json", ...headers },
			body,
		})
	).status;

async function signIn(name: string, roles: "writer" | "reader") {
	const account = {
		name,
		email: `${name}@example.com`,
		password: `${name}-S3cret-pass!`,
	};
	if (roles === "writer") {
		compose(
			"exec",
			"--no-TTY",
			"--env",
			`WRITER=${JSON.stringify(account)}`,
			"app",
			"bun",
			"scripts/e2e-writer.ts",
		);
	} else {
		await call("/register", account);
	}
	const { token } = await call<{ token: string }>("/login", {
		email: account.email,
		password: account.password,
	});
	return { ...account, token };
}

/** A new reader who opened a checkout and paid it: the webhook that says so. */
async function paying(name: string, planId: string) {
	const reader = await signIn(name, "reader");
	const { redirectUrl } = await call<{ redirectUrl: string }>(
		"/memberships/subscribe",
		{ planId },
		reader.token,
	);
	const response = await fetch(control, {
		method: "POST",
		body: JSON.stringify({ redirectUrl }),
	});
	return { ...reader, webhook: (await response.json()) as Webhook };
}

const isActive = async (token: string) => {
	const { membership } = await call<{ membership: { status: string } }>(
		"/memberships/mine",
		undefined,
		token,
	);
	return membership.status === "active";
};

/** The table of an entity, found by its name whatever its casing. */
async function tableOf(name: string): Promise<string> {
	const found = await database.query`
		select tablename from pg_tables
		where schemaname = 'public' and lower(replace(tablename, '_', '')) in (${name}, ${`${name}s`})`;
	expect(`one table of ${name}`, found.length, 1);
	return `"${found[0].tablename}"`;
}
const count = async (table: string) =>
	(await database.query.unsafe(`select count(*)::int as n from ${table}`))[0]
		.n as number;

let mailApi = "";
const mailsTo = async (email: string) => {
	const response = await fetch(`${mailApi}/api/v1/messages?limit=200`);
	const { messages } = (await response.json()) as {
		messages: { To: { Address: string }[] }[];
	};
	return messages.filter((each) => each.To.some((to) => to.Address === email))
		.length;
};

try {
	// The sink: a certificate of one day for the name a container reaches it by.
	const cert = join(dir, "mail.pem");
	const key = join(dir, "mail.key");
	must([
		...[
			"openssl",
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-days",
			"1",
		],
		...["-subj", "/CN=host.docker.internal"],
		...["-addext", "subjectAltName=DNS:host.docker.internal"],
		...["-keyout", key, "-out", cert],
	]);
	// Read by the users of the containers, in a directory of this user alone.
	await chmod(cert, 0o644);
	await chmod(key, 0o644);
	must([
		...["docker", "run", "--detach", "--name", SINK],
		...["--publish", "0.0.0.0::1025", "--publish", "127.0.0.1::8025"],
		...["--volume", `${cert}:/certs/mail.pem:ro`],
		...["--volume", `${key}:/certs/mail.key:ro`],
		...["--env", "MP_SMTP_TLS_CERT=/certs/mail.pem"],
		...["--env", "MP_SMTP_TLS_KEY=/certs/mail.key"],
		...["--env", "MP_SMTP_REQUIRE_STARTTLS=true"],
		...["--env", "MP_SMTP_AUTH_ACCEPT_ANY=true"],
		MAILPIT,
	]);
	const portOf = (port: number) =>
		must(["docker", "port", SINK, String(port)])
			.split("\n")[0]
			?.split(":")
			.at(-1) as string;
	mailApi = `http://127.0.0.1:${portOf(8025)}`;

	override = join(dir, "e2e.yaml");
	const mounted = (name: string) =>
		`${join(EXAMPLE, "scripts", name)}:/app/scripts/${name}:ro`;
	await writeFile(
		override,
		JSON.stringify({
			services: {
				app: {
					command: ["bun", "scripts/e2e-target.ts"],
					ports: ["127.0.0.1::3999"],
					volumes: [
						mounted("e2e-target.ts"),
						mounted("e2e-writer.ts"),
						`${cert}:/certs/mail.pem:ro`,
					],
				},
			},
		}),
	);
	env = {
		...secrets,
		APP_IMAGE: IMAGE,
		APP_VERSION: "e2e",
		MEMBERSHIPS_DB: database.url,
		PORT: "0",
		MAIL_FROM: "news@example.com",
		SMTP_HOST: "host.docker.internal",
		SMTP_PORT: portOf(1025),
		SMTP_USER: "e2e",
		SMTP_PASS: "e2e",
		NODE_EXTRA_CA_CERTS: "/certs/mail.pem",
	};

	const context = join(dir, "context");
	await contextOf(context);
	must(["docker", "build", "--tag", IMAGE, context]);
	await up();

	const writer = await signIn("writer", "writer");
	const { plan } = await call<{ plan: { id: string } }>(
		"/plans",
		{ name: "Monthly", price: 1900, gatewayPlanId: "plan_monthly" },
		writer.token,
	);
	const payments = await tableOf("payment");

	// The same webhook twice, and again once it was applied.
	const ana = await paying("ana", plan.id);
	expect("the webhook", await send(ana.webhook), 200);
	expect("the webhook repeated", await send(ana.webhook), 200);
	await until("ana", () => isActive(ana.token));
	expect("the webhook after it was applied", await send(ana.webhook), 200);
	await Bun.sleep(3000);
	expect("payments after a repeated webhook", await count(payments), 1);
	console.log("ok: a webhook repeated is applied once, on Postgres (#693)");

	// The first insert of a payment fails after it was written: it rolls back.
	await database.query.unsafe(`
		create sequence fail_once;
		create function fail_once() returns trigger language plpgsql as
		$$ begin if nextval('fail_once') = 1 then raise 'once'; end if; return new; end $$;
		create trigger fail_once after insert on ${payments}
		for each row execute function fail_once();`);
	const bia = await paying("bia", plan.id);
	expect("the webhook", await send(bia.webhook), 200);
	await until("bia", () => isActive(bia.token), 120_000);
	expect("payments after a rollback", await count(payments), 2);
	expect(
		"the failed attempt ran",
		Number(
			(await database.query`select last_value from fail_once`)[0].last_value,
		) >= 2,
		true,
	);
	await database.query.unsafe(`drop trigger fail_once on ${payments}`);
	console.log(
		"ok: a rolled-back transaction is done again, once, on Postgres (#693)",
	);

	// An edition is sent while another reader pays.
	const caio = await paying("caio", plan.id);
	const { edition } = await call<{ edition: { id: string } }>(
		"/editions",
		{ title: "First", body: "Hello." },
		writer.token,
	);
	await call(
		`/editions/${edition.id}/schedule`,
		{ sendAt: new Date(Date.now() + 1000).toISOString() },
		writer.token,
	);
	await Bun.sleep(800);
	expect("the webhook", await send(caio.webhook), 200);
	await until("caio", () => isActive(caio.token));
	await until(
		"the mails",
		async () =>
			(await mailsTo(ana.email)) > 0 && (await mailsTo(bia.email)) > 0,
	);
	await Bun.sleep(3000);
	expect("mails to ana", await mailsTo(ana.email), 1);
	expect("mails to bia", await mailsTo(bia.email), 1);
	expect("caio is not sent it twice", (await mailsTo(caio.email)) <= 1, true);
	expect("payments", await count(payments), 3);
	console.log("ok: a job runs during a payment, on Postgres (#693)");

	// SIGTERM with half of a webhook sent.
	const duda = await paying("duda", plan.id);
	const { headers, body } = duda.webhook;
	let answer = "";
	const closed = Promise.withResolvers<void>();
	const socket = await Bun.connect({
		hostname: "127.0.0.1",
		port: Number(new URL(url).port),
		socket: {
			data: (_, chunk) => {
				answer += chunk.toString();
			},
			close: () => closed.resolve(),
		},
	});
	const lines = Object.entries(headers).map(
		([name, value]) => `${name}: ${value}`,
	);
	socket.write(
		`POST /api/billing/webhook HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n${lines.join("\r\n")}\r\n\r\n${body.slice(0, 10)}`,
	);
	await Bun.sleep(300);
	const container = compose("ps", "--quiet", "app");
	const stopping = Bun.spawn(["docker", "stop", "--timeout", "15", container], {
		stdout: "ignore",
	});
	await Bun.sleep(1000);
	socket.write(body.slice(10));
	await Promise.race([closed.promise, Bun.sleep(10_000)]);
	await stopping.exited;
	expect("the open request", answer.split("\r\n")[0], "HTTP/1.1 200 OK");
	expect(
		"exit code",
		must(["docker", "inspect", "-f", "{{.State.ExitCode}}", container]),
		"0",
	);
	await up();
	// The memory gateway forgot the subscription, so the event waits, stored.
	const events = await tableOf("gatewayevent");
	expect("events kept across the stop", await count(events), 4);
	console.log(
		"ok: stop with a request open keeps what it answered, on Postgres (#693)",
	);

	// The page, from the traces of the requests above.
	const file = join(dir, "status.jsonl");
	compose("cp", "app:/app/data/status.jsonl", file);
	const page = pageOf({
		lines: await readStatus(file),
		incidents: await incidentsOf(join(EXAMPLE, "incidents")),
		now: Date.now(),
	});
	expect("the page", page.includes("POST /api/billing/webhook"), true);
	const text = `${await Bun.file(file).text()}${page}`;
	const hidden = [
		...[ana, bia, caio, duda].flatMap((each) => [
			each.email,
			each.password,
			each.token,
		]),
		...Object.values(secrets),
		database.url,
		edition.id,
	];
	expect(
		"personal data and secrets",
		hidden.filter((each) => text.includes(each)),
		[],
	);
	console.log(
		"ok: the status page holds no personal data and no secret (#693)",
	);
} catch (error) {
	console.error(sh([...argv(), "logs", "--tail", "60", "app"], { env }).output);
	// What was queued and kept, to tell why: the data of the test alone.
	for (const table of ["delivery", "gatewayevent", "membership"]) {
		const rows = await tableOf(table)
			.then((name) => database.query.unsafe(`select * from ${name}`))
			.catch((failed: Error) => failed.message);
		console.error(table, rows);
	}
	throw error;
} finally {
	sh([...argv(), "down", "--volumes", "--timeout", "15"], { env });
	sh(["docker", "rm", "--force", "--volumes", SINK]);
	sh(["docker", "rmi", "--force", IMAGE]);
	await database.drop();
	await rm(dir, { recursive: true, force: true });
}
