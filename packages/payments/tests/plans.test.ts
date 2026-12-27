import { afterAll, describe, expect, test } from "bun:test";
import { statusOf } from "@afora/core/adapters";
import { databases, plansApp, refusalOf } from "./plans.fixtures";

const AT_ONCE = 8;
const many = Array.from({ length: AT_ONCE }, (_, index) => index);

for (const database of databases) {
	describe(`plans on ${database.name}`, () => {
		afterAll(() => database.close());
		const opened = async () => plansApp(await database.make());

		test("a cancelled subscription moves the tenant to the free plan once, however often it is told (#658)", async () => {
			const app = await opened();
			const { id } = await app.tenantOf("one");
			expect((await app.read(id)).currentPlan).toBe("free");
			const { id: subscriptionId, event } = await app.subscribed(id);
			// The page was paid, and nothing changes until the gateway tells it.
			expect((await app.read(id)).currentPlan).toBe("free");
			expect(await app.told(event)).toEqual(["changed"]);
			expect(await app.told(event)).toEqual(["none"]);
			expect((await app.read(id)).currentPlan).toBe("pro");

			const cancelled = app.gateway.raise(
				"subscription.cancelled",
				subscriptionId,
			);
			const outcomes = await Promise.all(many.map(() => app.told(cancelled)));
			expect(outcomes.flat().sort()).toEqual([
				"changed",
				...many.slice(1).map(() => "none"),
			]);
			const { updatedAt, currentPlan } = await app.read(id);
			expect(currentPlan).toBe("free");
			// One that was sent before and comes after brings nothing back.
			expect(await app.told(event)).toEqual(["none"]);
			expect(await app.read(id)).toMatchObject({
				currentPlan: "free",
				updatedAt,
			});
		});

		test("a team is not created with a plan its caller chooses (#658)", async () => {
			const app = await opened();
			const userId = await app.person("chooser");
			const refused = await refusalOf(
				app.run("create", { name: "one", plan: "pro" }, { userId }),
			);
			expect(statusOf(refused as Error)).toBe(400);
		});

		test("a rename beside the cancellation never brings the old plan back (#658)", async () => {
			const app = await opened();
			for (const index of many) {
				const { id } = await app.tenantOf(`tenant-${index}`);
				const { id: subscriptionId, event } = await app.subscribed(id);
				await app.told(event);
				const cancelled = app.gateway.raise(
					"subscription.cancelled",
					subscriptionId,
				);
				const [renamed, outcomes] = await Promise.all([
					refusalOf(app.run("rename", { id, name: "new" })),
					app.told(cancelled),
				]);
				// The rename is in, or was made from a row that is no more.
				if (renamed !== undefined) expect(statusOf(renamed)).toBe(409);
				expect(outcomes).toEqual(["changed"]);
				expect((await app.read(id)).currentPlan).toBe("free");
			}
		});

		test("a tenant read before an event cannot write its old plan back (#658)", async () => {
			const app = await opened();
			const { id } = await app.tenantOf("one");
			const { id: subscriptionId, event } = await app.subscribed(id);
			await app.told(event);
			const stale = await app.read(id);
			await app.told(
				app.gateway.raise("subscription.cancelled", subscriptionId),
			);
			const error = await refusalOf(app.rows.Workspaces.update(stale));
			expect(error?.name).toBe("RepositoryConcurrencyConflict");
			expect((await app.read(id)).currentPlan).toBe("free");
		});

		test("invitations at once take no more than the seats, and the others get a 409 (#658)", async () => {
			const app = await opened();
			const { id, owner } = await app.tenantOf("one");
			await app.told((await app.subscribed(id)).event);
			const context = { userId: owner, workspaceId: id };
			const statuses = await Promise.all(
				many.map(async (index) => {
					const error = await refusalOf(
						app.run(
							"invite",
							{ email: `guest-${index}@example.com`, role: "reader" },
							context,
						),
					);
					return error === undefined ? 200 : statusOf(error);
				}),
			);
			// Four seats, and the owner has one.
			expect(statuses.filter((status) => status === 200)).toHaveLength(3);
			expect(statuses.filter((status) => status === 409)).toHaveLength(
				AT_ONCE - 3,
			);
		});

		test("uses at once take no more than the limit, and the others get a 429 until the next period (#658)", async () => {
			const app = await opened();
			const { id } = await app.tenantOf("one");
			await app.told((await app.subscribed(id)).event);
			const use = () =>
				refusalOf(
					app.run("meterUse", { meter: "exports" }, { workspaceId: id }),
				);
			const errors = await Promise.all(many.map(use));
			const refused = errors.filter((error) => error !== undefined);
			expect(refused).toHaveLength(AT_ONCE - 5);
			for (const error of refused) {
				expect(statusOf(error)).toBe(429);
				// From the 30th at 10:00 to the first of January, in UTC.
				expect(error.details?.retryAfter).toBe((24 + 14) * 3600);
			}
			expect(
				(await app.run("usageGet", {}, { workspaceId: id })).items[0],
			).toMatchObject({
				meter: "exports",
				used: 5,
				limit: 5,
				resetsAt: "2027-01-01T00:00:00.000Z",
			});
			app.clock.advance({ hours: 38 });
			expect(await use()).toBeUndefined();
		});
	});
}
