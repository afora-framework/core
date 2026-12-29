// biome-ignore-all lint/suspicious/noExplicitAny: the application is declared per version, so its types are not known here
/**
 * The work and the accounts beta 7 left in a database, taken over by the
 * current source: what is pending runs once, what was answered is replayed,
 * and the tokens, links and keys handed out are accepted.
 */
import {
	afterAll,
	afterEach,
	describe,
	expect,
	it,
	setDefaultTimeout,
} from "bun:test";
import { join } from "node:path";
import * as drizzle from "@afora/drizzle";
import * as adapters from "../../src/adapters";
import * as experimental from "../../src/experimental";
import * as core from "../../src/index";
import { declare, type Version } from "./app/repositories";
import {
	declareWork,
	IDEMPOTENCY_KEY,
	NEW_PASSWORD,
	totpAt,
	WEBHOOK_SECRET,
	WORK_PASSWORD,
	WORK_SECRET,
} from "./app/work";
import { manifestProblems } from "./dump";
import {
	available,
	cleanUp,
	clockAt,
	fixture,
	openStore,
	STORES,
} from "./stores";

setDefaultTimeout(120_000);

const BETA7 = "27.2.0-beta.7";
const lib = { core, experimental, adapters, drizzle };
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
const all = (items: unknown) => plain(items).sort(byId);

afterEach(cleanUp);
afterAll(() => core.resetRuntime());

/** The application of beta 7 over its stored work, on `store`. */
async function loaded(store: (typeof STORES)[number]) {
	const clock = await clockAt(BETA7);
	const sql = store !== "dynamodb";
	const { tables } = declareWork(lib, {
		provider: core.inMemoryProvider(),
		sql: true,
	});
	const provider = await openStore(
		await fixture(BETA7, `work-${store}.json`),
		store,
		{ tables, indexes: ["gsi1", "gsi2", "gsi3"] },
	);
	const work = declareWork(lib, { provider, sql, clock: clock.now });
	await work.app.migrate({ mode: "apply" });
	const held = (await fixture(BETA7, "held.json")).work[store];
	return { ...work, clock, sql, held };
}

/** Passes until nothing is left that is due. */
async function drain(app: any) {
	const total = { done: 0, failed: 0, dead: 0 };
	for (;;) {
		const report = await app.deliveries.drain();
		total.done += report.done;
		total.failed += report.failed;
		total.dead += report.dead;
		if (report.done + report.failed + report.dead === 0) return total;
	}
}

const ofTheTest = (ran: readonly string[]) =>
	ran.filter((name) => name !== "receipt:tick");

for (const store of STORES) {
	describe.skipIf(!available[store])(`stored work on ${store}`, () => {
		it("a job enqueued by beta 7 runs once (#696)", async () => {
			const { app, ran, published, deliveries, held, clock, sql } =
				await loaded(store);
			// Every row, whole, as beta 7 read it.
			expect(await deliveries()).toEqual(held.delivery.deliveries);

			expect(await drain(app)).toMatchObject({ failed: 0, dead: 0 });
			// What was pending, and nothing that was done or dead. The one that
			// was running keeps its lease.
			expect(ofTheTest(ran)).toEqual(["receipt:pending"]);
			// The one held goes after the one before it.
			expect(published).toEqual(sql ? ["placed", "confirmed"] : []);

			clock.advance({ minutes: 10 });
			await drain(app);
			expect(ofTheTest(ran)).toEqual(["receipt:pending", "slow"]);
			await drain(app);
			expect(ofTheTest(ran)).toEqual(["receipt:pending", "slow"]);

			// A key that beta 7 took is still taken, and a tick is one row.
			for (const note of ["done", "pending"]) {
				const again = await app.jobs.receipt.enqueue({ note }, { key: note });
				expect(again.stored).toBe(false);
			}
			const keys = (await deliveries()).map((row: any) => row.key);
			const ticks = keys.filter((key: any) =>
				key?.startsWith("schedule:tick:"),
			);
			expect(new Set(ticks).size).toBe(ticks.length);
		});

		it("an idempotent call of beta 7 is replayed (#696)", async () => {
			const { app, ran, held } = await loaded(store);
			const place = app.outputs.Api.operations.find(
				(operation: any) => operation.id === "Shop.place",
			);
			const options = { idempotencyKey: IDEMPOTENCY_KEY };
			expect(plain(await place.invoke({ item: "tea" }, options))).toEqual(
				held.delivery.placed,
			);
			expect(ran).toEqual([]);
			await expect(
				place.invoke({ item: "another" }, options),
			).rejects.toMatchObject({ name: "IdempotencyKeyReused" });

			// What was only written, read whole: the log and the endpoint.
			const entries = await app.repositories.AuditEntries.findMany({});
			expect(all(entries)).toEqual(held.delivery.audit);
			const endpoints = await app.repositories.Endpoints.findMany({});
			expect(plain(endpoints)).toEqual(held.delivery.endpoints);
			expect(endpoints[0].secret).toBe(WEBHOOK_SECRET);
		});

		it("tokens of an earlier version are accepted (#696)", async () => {
			const { app, http, held, clock, sql } = await loaded(store);
			const { ana, bia, reset, link, invite, apiKey } = held.accounts;
			const run = app.commands;
			const refused = { name: "UseCaseInvalidCredentials" };

			const who = await http(
				"/who",
				{},
				{
					authorization: `Bearer ${ana.token}`,
				},
			);
			expect([who.status, who.json.subject]).toEqual([200, ana.id]);
			const refreshed = await run.Auth.run("refresh", {
				refreshToken: ana.refreshToken,
			});
			expect(typeof refreshed.token).toBe("string");

			// A challenge left open, with a recovery code not used yet; then the
			// code of the authenticator, over the secret stored.
			await expect(
				run.Auth.run("verify", {
					challenge: bia.openChallenge,
					code: bia.recoveryCodes[0],
				}),
			).rejects.toMatchObject(refused);
			const second = await run.Auth.run("verify", {
				challenge: bia.openChallenge,
				code: bia.recoveryCodes[1],
			});
			expect(second.item.id).toBe(bia.id);
			const { challenge } = await run.Auth.run("login", {
				email: bia.email,
				password: WORK_PASSWORD,
			});
			const third = await run.Auth.run("verify", {
				challenge,
				code: await totpAt(bia.secret, clock.now()),
			});
			expect(third.item.id).toBe(bia.id);

			await expect(
				run.Auth.run("resetFinish", {
					token: reset.used,
					password: NEW_PASSWORD,
				}),
			).rejects.toThrow();
			await run.Auth.run("resetFinish", {
				token: reset.open,
				password: NEW_PASSWORD,
			});
			const after = await run.Auth.run("login", {
				email: reset.email,
				password: NEW_PASSWORD,
			});
			expect(typeof after.token).toBe("string");

			const enter = (each: { token: string; cookie: string }) =>
				http("/enter", { token: each.token }, { cookie: each.cookie });
			expect((await enter(link.used)).status).toBe(401);
			expect((await enter(link.open)).status).toBe(200);

			const program = await http(
				"/who",
				{},
				{
					authorization: `Bearer ${apiKey}`,
				},
			);
			expect(program.status).toBe(200);
			expect(program.json.subject).toStartWith("apiKey:");

			const { Identities, Devices, Members } = app.repositories;
			const [identity] = await Identities.findMany({});
			expect(identity.userId).toBe(ana.id);
			const found = await Identities.findByIdentity(identity.identity);
			expect(found?.id).toBe(identity.id);
			const devices = await Devices.findMany({
				where: { subject: held.accounts.devices[0].subject },
			});
			expect(devices.length).toBeGreaterThan(0);

			if (!sql) return;
			expect(all(await Members.findMany({}))).toEqual(
				[...held.accounts.members].sort(byId),
			);
			const join = (token: string) =>
				run.Crews.run(
					"join",
					{ token },
					{ context: { userId: invite.account } },
				);
			await expect(join(invite.used)).rejects.toThrow();
			await join(invite.open);
			expect(await Members.count({ where: { memberId: invite.account } })).toBe(
				1,
			);
		});
	});
}

/** The tokens of the published versions: no session, `since` and `ver` only. */
for (const version of ["27.0.0", "27.1.0-rc.4"] as const) {
	describe(`tokens of ${version}`, () => {
		it("tokens of an earlier version are accepted (#696)", async () => {
			await clockAt(version);
			const held = await fixture(version, "held.json");
			process.env.STORED_JWT_SECRET = held.jwtSecret;
			const { tables, application } = declare(version as Version);
			const provider = await openStore(
				await fixture(version, "sqlite.json"),
				"sqlite",
				{ tables },
			);
			const { app } = application(provider, true);
			await app.migrate({ mode: "apply" });
			const { token, refreshToken, userId } = held.sqlite.accounts;
			const jwt = adapters.jwtOf({
				secret: { env: "STORED_JWT_SECRET" },
				issuer: "stored",
			});
			expect((await jwt.verify(token)).subject).toBe(userId);
			const refreshed = await app.commands.Accounts.run("refresh", {
				refreshToken,
			});
			expect((await jwt.verify(refreshed.token)).subject).toBe(userId);
		});
	});
}

/** How each table of the work of beta 7 is checked. */
const CHECKS: Record<string, string> = {
	w_users: "tokens: login, refresh, verify and reset read the accounts",
	w_devices: "tokens: refresh of a session, and the devices of an account",
	w_factors: "tokens: challenge, recovery code and authenticator code",
	w_links: "tokens: a used password link is refused, an open one taken",
	w_email_links: "tokens: a used sign-in link is refused, an open one taken",
	w_identities: "tokens: found by its unique key",
	w_keys: "tokens: the key is presented",
	w_readers: "tokens: the account a sign-in link is of",
	w_workspaces: "tokens: the team of an invitation",
	w_members: "tokens: compared whole",
	w_invitations: "tokens: a used one is refused, an open one joins",
	w_orders: "replay: the order of the stored answer is not placed again",
	w_deliveries: "job: compared whole, then run",
	w_idempotency: "replay: the stored answer is given, other input refused",
	w_audit: "replay: compared whole",
	w_endpoints: "replay: compared whole, secret included",
	afora_migrations: "no journal entry: these tables were made whole",
};

it("each stored table of the work has a check (#696)", async () => {
	expect(
		manifestProblems(join(import.meta.dirname, "fixtures", BETA7)),
	).toEqual([]);
	for (const store of ["sqlite", "postgres"]) {
		const { rows } = await fixture(BETA7, `work-${store}.json`);
		const unchecked = Object.keys(rows).filter(
			(table) => table !== "sqlite_sequence" && !(table in CHECKS),
		);
		expect(unchecked).toEqual([]);
	}
	expect(WORK_SECRET).toContain("fake");
});

for (const store of STORES.filter((each) => !available[each])) {
	it.skip(`stored work on ${store}: its server is not set (#696)`, () => {});
}
