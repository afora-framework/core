import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { worldOf } from "./harness.ts";
import { DeliverEdition } from "./src/handlers/deliver.ts";

type World = Awaited<ReturnType<typeof worldOf>>;

const HOUR = 3_600_000;

/** The memberships each `deliverEdition` job of the test ran for. */
function delivered() {
	const members: string[] = [];
	spy = spyOn(DeliverEdition.prototype, "execute").mockImplementation(
		async function (this: DeliverEdition) {
			members.push(this.input.membershipId);
			return {};
		},
	);
	return members;
}

let spy: { mockRestore(): void } | undefined;
afterEach(() => spy?.mockRestore());

/** A writer with a draft, and how to schedule it. */
async function drafted(world: World, name = "eve") {
	const { token } = await world.writer(name);
	const written = await world.fetch("POST", "/editions", {
		token,
		body: { title: "First", body: "Hello, members." },
	});
	const id = written.body.edition.id as string;
	const schedule = (at: number, as = token) =>
		world.fetch("POST", `/editions/${id}/schedule`, {
			token: as,
			body: { sendAt: new Date(at).toISOString() },
		});
	return { id, token, schedule };
}

const editionOf = async (world: World, id: string) =>
	await world.app.repositories.Editions.findById(id);

/** A member in each state: `ana` active, `bia` in grace, `cid` ended, `dan` pending. */
async function readers(world: World) {
	const ana = await world.member("ana");
	const bia = await world.member("bia");
	await world.deliver(
		world.gateway.raise("subscription.payment_failed", bia.subscription.id),
	);
	const cid = await world.member("cid");
	await world.deliver(
		world.gateway.raise("subscription.cancelled", cid.subscription.id),
	);
	const dan = await world.subscriber("dan");
	await world.drain();
	return { ana, bia, cid, dan };
}

describe("schedule", () => {
	test("a scheduled edition is queued for each member at its time (#344)", async () => {
		const world = await worldOf();
		const { ana, bia } = await readers(world);
		const edition = await drafted(world);
		const members = delivered();
		const answer = await edition.schedule(world.now() + HOUR);
		expect(answer.status).toBe(200);
		expect(answer.body.edition.status).toBe("scheduled");
		world.advance(HOUR - 1);
		await world.drain();
		expect(members).toEqual([]);
		world.advance(1);
		const report = await world.drain();
		expect([report.failed, report.dead]).toEqual([0, 0]);
		expect(members.sort()).toEqual([ana.reader.id, bia.reader.id].sort());
		expect((await editionOf(world, edition.id))?.status).toBe("sent");
		// A second run of the job finds it sent.
		await world.app.commands.Mailing.run("dispatch", {
			editionId: edition.id,
		});
		await world.drain();
		expect(members).toHaveLength(2);
	});

	test("an edition scheduled in the past is sent at once (#344)", async () => {
		const world = await worldOf();
		const { reader } = await world.member();
		const edition = await drafted(world);
		const members = delivered();
		await edition.schedule(world.now() - HOUR);
		await world.drain();
		expect(members).toEqual([reader.id]);
	});

	test("scheduled twice is a conflict (#344)", async () => {
		const world = await worldOf();
		const edition = await drafted(world);
		await edition.schedule(world.now() + HOUR);
		const again = await edition.schedule(world.now() + 2 * HOUR);
		expect(again.status).toBe(409);
		expect(again.text).toContain("EditionNotDraft");
	});

	test("another writer's edition is not found (#344)", async () => {
		const world = await worldOf();
		await world.member();
		const edition = await drafted(world);
		const other = await world.writer("fay");
		const members = delivered();
		const answer = await edition.schedule(world.now() - HOUR, other.token);
		expect(answer.status).toBe(404);
		expect(answer.text).toContain("EditionNotFound");
		const none = await world.fetch("POST", "/editions/nothing/schedule", {
			token: edition.token,
			body: { sendAt: new Date(world.now()).toISOString() },
		});
		expect(none.status).toBe(404);
		expect((await editionOf(world, edition.id))?.status).toBe("draft");
		await world.drain();
		expect(members).toEqual([]);
	});

	test("a rolled-back dispatch queues nothing (#344)", async () => {
		const world = await worldOf();
		const { reader } = await world.member();
		const edition = await drafted(world);
		const members = delivered();
		await edition.schedule(world.now() + HOUR);
		const dispatch = () =>
			world.app.commands.Mailing.run("dispatch", { editionId: edition.id });
		world.failNextCommit();
		await expect(dispatch()).rejects.toThrow();
		expect(await world.drain()).toEqual({ done: 0, failed: 0, dead: 0 });
		expect(members).toEqual([]);
		expect((await editionOf(world, edition.id))?.status).toBe("scheduled");
		await dispatch();
		await world.drain();
		expect(members).toEqual([reader.id]);
	});
});
