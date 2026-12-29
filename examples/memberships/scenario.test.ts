import { describe, expect, test } from "bun:test";
import { worldOf } from "./harness.ts";
import { fill } from "./scenario.ts";
import { databaseOf } from "./src/database.ts";

describe("scenario", () => {
	for (const [where, url] of [
		["in memory", undefined],
		["on SQLite", ":memory:"],
	] as const) {
		test(`scenario fills every stored shape ${where} (#344)`, async () => {
			const world = await worldOf({ store: databaseOf(url) });
			const made = await fill(world);
			const { Users, Plans, Memberships, PaymentLog, Notices, Editions } =
				world.stored;

			const writer = await Users.findById(made.writerId);
			expect(writer?.roles).toEqual(["writer"]);
			const reader = await Users.findById(made.readers.pending);
			expect(reader?.roles).toEqual(["reader"]);
			expect(await Plans.findById(made.planId)).toBeDefined();

			for (const [status, id] of Object.entries(made.readers)) {
				const membership = await Memberships.findById(id);
				expect(membership?.status as string).toBe(status);
			}
			expect(await PaymentLog.findByEventId(made.events.payment)).toBeDefined();
			expect(await Notices.findByEventId(made.events.notice)).toBeDefined();
			const { Inbox } = world.stored;
			expect((await Inbox.findById(made.events.payment))?.handled).toBe(true);
			expect((await Inbox.findById(made.events.unhandled))?.handled).toBe(
				false,
			);
			for (const [status, id] of Object.entries(made.editions)) {
				const edition = await Editions.findById(id);
				expect(edition?.status as string).toBe(status);
			}

			for (const status of ["pending", "done", "dead"] as const) {
				const rows = await world.stored.Deliveries.findMany({
					where: { queue: "default", status },
				});
				expect(rows.length).toBeGreaterThan(0);
			}
		}, 30_000);
	}
});
