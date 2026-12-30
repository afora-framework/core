// What the tests of the image share: names, secrets of one run and a database
// of their own in a Postgres that is already running.
import { SQL } from "bun";

/**
 * The server the tests make their database in: `E2E_POSTGRES_URL`, a role that
 * may create one.
 */
const ADMIN =
	process.env.E2E_POSTGRES_URL ??
	"postgres://postgres:afora@127.0.0.1:15432/postgres";

const random = () =>
	Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64");

export const secretsOfRun = () => ({
	JWT_SECRET: random(),
	PAYMENTS_WEBHOOK_SECRET: `whsec_${random()}`,
});

/** A database called `name`, with the URL a container reaches it by. */
export async function databaseFor(name: string) {
	const admin = new SQL(ADMIN, { max: 1 });
	await admin.unsafe(`create database ${name}`);
	const here = new URL(ADMIN);
	here.pathname = `/${name}`;
	const there = new URL(here);
	if (["localhost", "127.0.0.1"].includes(there.hostname)) {
		there.hostname = "host.docker.internal";
	}
	const query = new SQL(here.href, { max: 1 });
	return {
		url: there.href,
		query,
		/** Refuses connections, or takes them again. */
		async away(is: boolean) {
			await admin.unsafe(`alter database ${name} allow_connections ${!is}`);
			if (is) {
				await admin.unsafe(
					`select pg_terminate_backend(pid) from pg_stat_activity where datname = '${name}'`,
				);
			}
		},
		async drop() {
			await query.end();
			await admin.unsafe(`drop database if exists ${name} with (force)`);
			await admin.end();
		},
	};
}
