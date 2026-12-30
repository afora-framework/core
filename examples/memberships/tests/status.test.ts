import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageOf } from "../scripts/status-page.ts";
import { readStatus, statusOf } from "../src/status.ts";

const ROOT = join(import.meta.dir, "..");
const dir = await mkdtemp(join(tmpdir(), "memberships-status-"));
afterAll(() => rm(dir, { recursive: true, force: true }));

/** Values of a request that must be in no file and on no page. */
const CANARIES = {
	email: "canary-email@secret.example",
	name: "CanaryName",
	password: "Canary-Passw0rd!",
	path: "canary-path-id",
	query: "canary-query",
	header: "canary-header",
	body: "canary-body",
	unknown: "canary-unknown-route",
};

const leaked = (text: string, values: readonly string[]) =>
	values.filter((value) => text.includes(value));

/** The requests with a canary in each place a request has for one. */
async function requests(url: string) {
	const json = {
		"content-type": "application/json",
		"x-canary": CANARIES.header,
	};
	const post = (path: string, body: unknown, token?: string) =>
		fetch(new URL(path, url), {
			method: "POST",
			headers: {
				...json,
				...(token && { authorization: `Bearer ${token}` }),
			},
			body: JSON.stringify(body),
		});
	const account = {
		name: CANARIES.name,
		email: CANARIES.email,
		password: CANARIES.password,
	};
	const registered = (await (await post("/api/register", account)).json()) as {
		user: { id: string };
	};
	const signed = (await (
		await post("/api/login", {
			email: account.email,
			password: account.password,
		})
	).json()) as { token: string };
	await fetch(new URL(`/api/plans?x=${CANARIES.query}`, url), {
		headers: json,
	});
	await fetch(new URL("/api/memberships/mine", url), {
		headers: { authorization: `Bearer ${signed.token}` },
	});
	await post(
		`/api/editions/${CANARIES.path}/schedule`,
		{ sendAt: CANARIES.body },
		signed.token,
	);
	await fetch(new URL(`/api/${CANARIES.unknown}`, url));
	await fetch(new URL("/health", url));
	return { id: registered.user.id, token: signed.token };
}

describe("the status of the reference application", () => {
	test("no email, id, token or path value of a request is in the file or the page (#693)", async () => {
		const file = join(dir, "status.jsonl");
		const server = Bun.spawn([process.execPath, "src/server.ts"], {
			cwd: ROOT,
			env: {
				...process.env,
				JWT_SECRET: "a-test-secret-of-at-least-32-characters",
				PAYMENTS_WEBHOOK_SECRET: `whsec_${btoa("a-webhook-secret-of-the-test-only")}`,
				PORT: "0",
				STATUS_FILE: file,
				APP_VERSION: "1.0.0",
				MEMBERSHIPS_DB: undefined,
				SMTP_HOST: undefined,
			},
			stdout: "pipe",
			stderr: "inherit",
		});
		let made: { id: string; token: string };
		try {
			const reader = server.stdout.getReader();
			let out = "";
			while (!/on http/.test(out)) {
				const { value, done } = await reader.read();
				if (done) throw new Error(`The server ended: ${out}`);
				out += new TextDecoder().decode(value);
			}
			made = await requests(
				(/on (http:\/\/[^\s,]+)/.exec(out) as RegExpExecArray)[1] as string,
			);
			server.kill("SIGTERM");
			expect(await server.exited).toBe(0);
		} finally {
			server.kill("SIGKILL");
		}
		const text = await readFile(file, "utf8");
		const page = pageOf({ lines: await readStatus(file), now: Date.now() });
		const values = [...Object.values(CANARIES), made.id, made.token];
		expect(leaked(text, values)).toEqual([]);
		expect(leaked(page, values)).toEqual([]);
		// What has to be there: the templates, and the refused login counted.
		expect(text).toContain("POST /api/register");
		expect(text).toContain("POST /api/editions/{id}/schedule");
		expect(page).toContain("POST /api/editions/{id}/schedule");
		expect(page).toContain("1.0.0");
		// A probe of the platform is no request of a user.
		expect(text).not.toContain("/health");
	}, 30_000);

	test("a collector that keeps the URL fails the canary (#693)", async () => {
		const kept: string[] = [];
		const server = Bun.serve({
			port: 0,
			fetch(request) {
				kept.push(JSON.stringify({ t: 0, o: { [request.url]: [1] } }));
				return Response.json({ user: { id: "x" }, token: "x" });
			},
		});
		try {
			await requests(server.url.href);
		} finally {
			server.stop(true);
		}
		expect(leaked(kept.join("\n"), Object.values(CANARIES))).toEqual([
			CANARIES.path,
			CANARIES.query,
			CANARIES.unknown,
		]);
	});

	test("a gap of minutes counts as down (#693)", async () => {
		const file = join(dir, "gap.jsonl");
		let now = Date.parse("2026-01-01T00:00:00Z");
		const status = statusOf({ now: () => now });
		status.start(file, "1.0.0");
		for (const minute of [1, 2, 3]) {
			now += 60_000;
			status.roll();
			expect((await readStatus(file)).length).toBe(minute);
		}
		status.stop();
		// Five minutes with no process, then two more.
		now += 5 * 60_000;
		status.start(file, "1.0.1");
		now += 2 * 60_000;
		status.roll();
		status.stop();
		const page = pageOf({ lines: await readStatus(file), now });
		// Minutes 0 to 3 and 8 and 10 have a line: 6 up of the 11 seen.
		expect(page).toContain('data-up="6" data-seen="11"');
		expect(page).toContain("1.0.1");
	});

	test("a torn line is skipped and lines past 90 days are dropped (#693)", async () => {
		const file = join(dir, "torn.jsonl");
		const now = Date.parse("2026-06-01T00:00:00Z");
		const line = (t: number) => JSON.stringify({ t, v: "1", o: {} });
		await writeFile(
			file,
			`${line(now - 91 * 86_400_000)}\n${line(now - 60_000)}\n{"t":17`,
		);
		const status = statusOf({ now: () => now });
		status.start(file, "1");
		status.stop();
		const lines = await readStatus(file);
		expect(lines.map((each) => each.t)).toEqual([now - 60_000, now]);
		expect(await readFile(file, "utf8")).not.toContain('{"t":17\n');
	});
});
