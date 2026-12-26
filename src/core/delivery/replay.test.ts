import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { inMemoryProvider } from "../../index";
import { deliveriesOf } from "../../std/delivery";
import { storedEventsOf } from "./replay";
import type {
	DeliveryRepository,
	DeliveryRowInput,
} from "./types/engine.interface";

// #674: what an outbox gave a publisher after one delivery.

const HOUR = 3_600_000;
const NOW = Date.parse("2027-01-10T12:00:00.000Z");
const at = (ms: number) => new Date(NOW + ms).toISOString();
afterEach(() => setSystemTime());

function store() {
	setSystemTime(new Date(NOW));
	const repository = deliveriesOf({
		provider: inMemoryProvider(),
	}) as unknown as DeliveryRepository & {
		create(input: unknown): Promise<{ readonly id: string }>;
	};
	const events = storedEventsOf(repository, HOUR);
	return {
		repository,
		/** A delivery that ended `ms` from now, unless `given` says otherwise. */
		add: async (
			title: string,
			ms: number,
			given: Partial<DeliveryRowInput> & { claimedBy?: string } = {},
			topic = "notes",
		) =>
			(
				await repository.create({
					kind: "publish",
					queue: "events",
					target: "live",
					status: "done",
					dueAt: at(ms + HOUR),
					attempts: 1,
					payload: { topic, event: { name: title } },
					...given,
				} as never)
			).id,
		after: async (id: string, topics = ["notes"]) =>
			(
				await events.after({
					id,
					publisher: "live",
					topics: new Set(topics),
				})
			)?.map(({ event }) => event.name),
	};
}

describe("storedEventsOf", () => {
	test("gives what came after, in order, of the topics asked for (#674)", async () => {
		const { add, after } = store();
		const first = await add("first", 0);
		await add("second", 10);
		await add("other topic", 20, {}, "tasks/1");
		await add("other publisher", 30, { target: "webhooks" });
		await add("third", 40);
		// Given to the publisher, and not marked yet.
		await add("running", 0, {
			status: "pending",
			dueAt: at(30_000),
			claimedBy: "me",
		});
		// Not given yet: the publisher will send it.
		await add("waiting", 0, { status: "pending", dueAt: at(5), attempts: 0 });
		expect(await after(first)).toEqual(["second", "third", "running"]);
	});

	test("cannot say, without saying why, for an id it should not answer (#674)", async () => {
		const { add, after } = store();
		const mine = await add("mine", 0);
		const others = [
			"nope",
			crypto.randomUUID(),
			await add("another topic", 0, {}, "secrets"),
			await add("another publisher", 0, { target: "webhooks" }),
			await add("never sent", 0, { status: "held", attempts: 0 }),
			await add("past its time", -2 * HOUR),
		];
		for (const id of others) expect(await after(id)).toBeUndefined();
		expect(await after(mine)).toEqual([]);
	});

	test("a store that fails, and too much to send, are answered alike (#674)", async () => {
		const { add, after, repository } = store();
		const first = await add("first", 0);
		for (let index = 0; index < 1000; index += 1) await add("more", 1);
		expect(await after(first)).toBeUndefined();
		const away = storedEventsOf(
			{
				...repository,
				findById: () => Promise.reject(new Error("The store is away.")),
			} as DeliveryRepository,
			HOUR,
		);
		expect(
			await away.after({
				id: first,
				publisher: "live",
				topics: new Set(["notes"]),
			}),
		).toBeUndefined();
	});
});
