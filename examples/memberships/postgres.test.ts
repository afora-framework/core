import { describe, expect, test } from "bun:test";
import { probeOf, scratch } from "./load/scratch.ts";
import { fill } from "./scenario.ts";
import { databaseOf } from "./src/database.ts";

const URL_OF_POSTGRES = process.env.MEMBERSHIPS_PG_URL;

describe.skipIf(!URL_OF_POSTGRES)("Postgres", () => {
	test("the scenario fills on Postgres (#694)", async () => {
		const database = await scratch("postgres");
		const store = databaseOf(database.url);
		try {
			const { worldOf } = await import("./harness.ts");
			const world = await worldOf({ store });
			const made = await fill(world);
			const found = await world.stored.Memberships.findById(
				made.readers.active,
			);
			expect(found?.status).toBe("active");
		} finally {
			await store.close?.();
			await database.drop();
		}
	}, 30_000);

	test("app.stop closes the pool (#694)", async () => {
		const database = await scratch("postgres");
		// A process of its own, which makes its provider from the variable as
		// `server.ts` does, and counts while it is still alive: an exit would
		// close the connections whatever `stop` did.
		const script = `
			import { probeOf } from "./load/scratch.ts";
			const { app } = await import("./src/app.ts");
			const probe = probeOf(process.env.MEMBERSHIPS_DB);
			const open = async () => (await probe\`
				select count(*)::int as count from pg_stat_activity
				where application_name = 'memberships' and datname = current_database()\`)[0].count;
			const before = await open();
			await app.stop();
			// The server drops a backend a moment after its client is gone.
			let after = await open();
			for (let tries = 0; tries < 100 && after > 0; tries++) {
				await Bun.sleep(20);
				after = await open();
			}
			await probe.end();
			console.log(JSON.stringify({ before, after }));
		`;
		try {
			const child = Bun.spawn([process.execPath, "-e", script], {
				cwd: import.meta.dir,
				env: {
					...process.env,
					JWT_SECRET: "a-test-secret-of-at-least-32-characters",
					PAYMENTS_WEBHOOK_SECRET: `whsec_${btoa("a-webhook-secret-of-the-test-only")}`,
					MEMBERSHIPS_DB: database.url,
				},
				stdout: "pipe",
				stderr: "inherit",
			});
			const printed = await new Response(child.stdout).text();
			const { before, after } = JSON.parse(
				printed.trim().split("\n").at(-1) as string,
			);
			expect(before).toBeGreaterThan(0);
			expect(after).toBe(0);
		} finally {
			await database.drop();
		}
	}, 30_000);

	test("the password of the URL is in no error (#694)", async () => {
		const secret = "a-password-that-must-not-be-told";
		const wrong = new URL(URL_OF_POSTGRES as string);
		wrong.password = secret;
		const failures: unknown[] = [];
		for (const url of [wrong.href, `postgres://u:${secret}@[not-a-host`]) {
			try {
				const store = databaseOf(url);
				const { worldOf } = await import("./harness.ts");
				await worldOf({ store });
			} catch (error) {
				failures.push(error);
			}
		}
		expect(failures).toHaveLength(2);
		expect(Bun.inspect(failures)).not.toContain(secret);
	}, 30_000);
});
