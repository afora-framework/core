import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inMemoryProvider } from "@afora/core";
import type { IRepositoryProvider } from "@afora/core/adapters";
import { memoryMail } from "@afora/mail/testing";
import type { MemoryGateway } from "@afora/payments/testing";
import { type Json, worldOf } from "./harness.ts";
import { check, evaluate, INVARIANT_IDS } from "./invariants.ts";
import { databaseOf } from "./src/database.ts";

type World = Awaited<ReturnType<typeof worldOf>>;

const DAY = 86_400_000;

const sqlite = () => databaseOf(":memory:");

/** The stored jobs for `target`, in any state. */
async function jobsOf(world: World, target?: string) {
	const rows = [];
	for (const queue of ["default", "mail"]) {
		for (const status of ["pending", "done", "dead"] as const) {
			rows.push(
				...(await world.stored.Deliveries.findMany({
					where: { queue, status },
				})),
			);
		}
	}
	return rows.filter((row) => target === undefined || row.target === target);
}

const recordsOf = async (world: World, eventId: string) =>
	[
		await world.stored.PaymentLog.findByEventId(eventId),
		await world.stored.Notices.findByEventId(eventId),
	].filter((record) => record !== undefined).length;

const names = (frames: Json[]) => frames.map((frame) => frame.event?.name);

/** A member, with what `Billing.record` is given about their subscription now. */
async function answered(world: World) {
	const paid = await world.member();
	const { revision } = await world.membershipOf(paid.reader.id);
	return {
		...paid,
		revision,
		answer: (status: "active" | "past_due" | "cancelled") => ({
			membershipId: paid.reader.id,
			subscriptionId: paid.subscription.id,
			status,
			revision,
		}),
	};
}

/**
 * Two answers asked at one revision, applied at the same time: the memberships
 * they left, and what was told.
 */
async function raced(store: IRepositoryProvider) {
	const world = await worldOf({ store });
	const member = await answered(world);
	const pushed = await world.follow(member.reader.id);
	await Promise.all([
		world.app.commands.Billing.run("record", member.answer("past_due")),
		world.app.commands.Billing.run("record", member.answer("cancelled")),
	]);
	const membership = await world.membershipOf(member.reader.id);
	const asked = (await jobsOf(world, "resyncMembership")).length;
	return { world, member, pushed, membership, asked };
}

describe("SQLite", () => {
	for (const id of INVARIANT_IDS) {
		test(`${id} holds on SQLite (#344)`, async () => {
			const checks = await check(id, await worldOf({ store: sqlite() }));
			expect(checks.filter((one) => !one.ok)).toEqual([]);
			expect(checks.length).toBeGreaterThan(0);
		}, 30_000);
	}

	test("the careless store without transactions fails rolledBack on SQLite (#344)", async () => {
		const checks = await evaluate(() =>
			worldOf({ store: sqlite(), atomic: false }),
		);
		const failed = checks.filter((one) => !one.ok);
		expect([...new Set(failed.map((one) => one.invariant))]).toEqual([
			"rolledBack",
		]);
	}, 90_000);

	test("two copies of an event at the same time are recorded once (#344)", async () => {
		const world = await worldOf({ store: sqlite() });
		const { reader, subscription, event } = await world.subscriber();
		const pushed = await world.follow(reader.id);
		const [first, second] = await Promise.all([
			world.deliver(event),
			world.deliver(event),
		]);
		expect([first.status, second.status]).toEqual([200, 200]);
		// Both jobs that read the gateway run, and both answers are recorded
		// at the same time.
		const asked = {
			eventId: `${event.id}-again`,
			membershipId: reader.id,
			subscriptionId: subscription.id,
			status: "active" as const,
			plan: "plan_monthly",
			currentPeriodEnd: new Date(world.now() + 30 * DAY).toISOString(),
			revision: 0,
		};
		await Promise.all([
			world.app.commands.Billing.run("record", asked),
			world.app.commands.Billing.run("record", asked),
		]);
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(await recordsOf(world, event.id)).toBe(1);
		expect(await recordsOf(world, asked.eventId)).toBe(1);
		expect(names(pushed)).toEqual(["activated"]);
	});

	test("of two answers of one revision, only the first is applied (#344)", async () => {
		const { world, member, pushed, membership, asked } = await raced(sqlite());
		expect(membership.revision).toBe(member.revision + 1);
		expect(asked).toBe(1);
		expect(membership.status).toBe("grace");
		await world.drain();
		// The refused one is asked again, and the gateway says it is active.
		expect(names(pushed)).toEqual(["graceStarted", "activated"]);
	});

	// The negative control of the one above.
	test("with no transaction both answers of one revision are applied (#344)", async () => {
		const base = sqlite();
		const { asked, pushed, world } = await raced({
			...base,
			transaction: (run) => run(base),
		});
		await world.drain();
		expect(asked).toBe(0);
		expect(names(pushed).sort()).toEqual(["ended", "graceStarted"]);
	});

	test("two ticks at once queue one closing job for each lapsed membership (#344)", async () => {
		let down = false;
		const world = await worldOf({
			store: sqlite(),
			around: (gateway: MemoryGateway): MemoryGateway => ({
				...gateway,
				findSubscription: (id) =>
					down
						? Promise.reject(new Error("The gateway is down."))
						: gateway.findSubscription(id),
			}),
		});
		const lapsed: string[] = [];
		for (const name of ["ana", "bia"]) {
			const { reader, subscription } = await world.member(name);
			await world.deliver(
				world.gateway.raise("subscription.payment_failed", subscription.id),
			);
			lapsed.push(reader.id);
		}
		await world.drain();
		down = true;
		world.advance(8 * DAY);
		const tick = () => world.app.commands.Lifecycle.run("closeLapsed", {});
		await Promise.all([tick(), tick()]);
		const queued = async () =>
			(await jobsOf(world, "syncMembership"))
				.map((row) => (row.payload as Json).membershipId as string)
				.sort();
		expect(await queued()).toEqual([...lapsed].sort());
		// Until every attempt is spent: a dead job still holds its key.
		for (let hour = 0; hour < 8; hour += 1) {
			world.advance(3_600_000);
			await world.drain();
		}
		expect(await queued()).toEqual([...lapsed].sort());
		down = false;
		world.advance(DAY);
		await Promise.all([tick(), tick()]);
		await world.drain();
		for (const id of lapsed) {
			expect((await world.membershipOf(id)).status).toBe("ended");
		}
	});

	test("a transaction rolled back leaves no state, no event and no job (#344)", async () => {
		const world = await worldOf({ store: sqlite() });
		const { reader, subscription, event } = await world.subscriber();
		const pushed = await world.follow(reader.id);
		const before = await world.membershipOf(reader.id);
		const jobs = (await jobsOf(world)).length;
		world.failNextCommit();
		await expect(
			world.app.commands.Billing.run("record", {
				eventId: event.id,
				membershipId: reader.id,
				subscriptionId: subscription.id,
				status: "active",
				currentPeriodEnd: new Date(world.now() + 30 * DAY).toISOString(),
				revision: before.revision,
			}),
		).rejects.toThrow();
		expect(await recordsOf(world, event.id)).toBe(0);
		expect((await jobsOf(world)).length).toBe(jobs);
		// `apply` changes the membership and stores what is published.
		world.failNextCommit();
		await expect(
			world.app.commands.Billing.run("record", {
				membershipId: reader.id,
				subscriptionId: subscription.id,
				status: "active",
				revision: before.revision,
			}),
		).rejects.toThrow();
		const after = await world.membershipOf(reader.id);
		expect([after.status, after.revision]).toEqual([
			"pending",
			before.revision,
		]);
		expect((await jobsOf(world)).length).toBe(jobs);
		expect(pushed).toEqual([]);
	});

	test("no gateway or mail call is made inside a transaction (#344)", async () => {
		const base = sqlite();
		let open = 0;
		const calls: string[] = [];
		const inside: string[] = [];
		const called = (name: string) => {
			calls.push(name);
			if (open > 0) inside.push(name);
		};
		const mails = memoryMail();
		const mail: typeof mails = {
			...mails,
			send: (message) => {
				called("send");
				return mails.send(message);
			},
		};
		const transaction = base.transaction?.bind(base);
		const world = await worldOf({
			mails: mail,
			store: {
				...base,
				transaction: async (run, ...options) => {
					if (transaction === undefined) throw new Error("No transactions.");
					open += 1;
					try {
						return await transaction(run, ...options);
					} finally {
						open -= 1;
					}
				},
			},
			around: (gateway: MemoryGateway): MemoryGateway => ({
				...gateway,
				subscriptionCheckout: (input) => {
					called("subscriptionCheckout");
					return gateway.subscriptionCheckout(input);
				},
				findSubscription: (id) => {
					called("findSubscription");
					return gateway.findSubscription(id);
				},
			}),
		});
		const { subscription } = await world.member();
		const writer = await world.writer("eve");
		const written = await world.fetch("POST", "/editions", {
			token: writer.token,
			body: { title: "First", body: "Hello." },
		});
		await world.fetch("POST", `/editions/${written.body.edition.id}/schedule`, {
			token: writer.token,
			body: { sendAt: new Date(world.now()).toISOString() },
		});
		await world.drain();
		await world.deliver(
			world.gateway.raise("subscription.payment_failed", subscription.id),
		);
		await world.drain();
		world.advance(8 * DAY);
		await world.drain();
		expect(new Set(calls)).toEqual(
			new Set(["subscriptionCheckout", "findSubscription", "send"]),
		);
		expect(inside).toEqual([]);
	});

	test("data stays after the application is opened again (#344)", async () => {
		const directory = await mkdtemp(join(tmpdir(), "memberships-"));
		try {
			const path = join(directory, "memberships.db");
			const first = await worldOf({ store: databaseOf(path) });
			const { reader, event } = await first.member();
			await first.app.stop();

			const again = await worldOf({ store: databaseOf(path) });
			const signed = await again.fetch("POST", "/login", {
				body: { email: reader.email, password: reader.password },
			});
			const mine = await again.fetch("GET", "/memberships/mine", {
				token: signed.body.token,
			});
			expect(mine.body.membership.status).toBe("active");
			expect(await recordsOf(again, event.id)).toBe(1);
			await again.app.stop();
		} finally {
			await rm(directory, { recursive: true, force: true });
		}
	});

	test("an unknown database scheme fails at start (#344)", () => {
		// A process of its own: the variables are read once, at its start.
		const started = Bun.spawnSync(
			[
				process.execPath,
				"-e",
				'import { App } from "./src/domain"; await App.start();',
			],
			{
				cwd: import.meta.dir,
				env: {
					...process.env,
					MEMBERSHIPS_DB: "mongodb://reader:hunter2@localhost/news",
				},
			},
		);
		const output = started.stderr.toString();
		expect(started.exitCode).not.toBe(0);
		expect(output).toContain("mongodb:// is not supported");
		expect(output).not.toContain("hunter2");
		expect(() => databaseOf("")).toThrow("is empty");
		expect(databaseOf(undefined).constructor).toBe(
			inMemoryProvider().constructor,
		);
	});
});
