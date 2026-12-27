import { describe, expect, test } from "bun:test";
import { deliveriesOf } from "../../std/delivery";
import { inMemoryProvider } from "../repository/in-memory";
import { providerOfRepository } from "../repository/state";
import type { IRepositoryProvider } from "../repository/types/repository.interface";
import type { DeliveryDraft } from "./types/delivery.interface";
import type { DeliveryRepository } from "./types/engine.interface";
import { deliveryWriterOf, openDelivery } from "./write";

const draft = (given: Partial<DeliveryDraft> = {}): DeliveryDraft => ({
	kind: "publish",
	queue: "events",
	target: "realtime",
	payload: { topic: "posts", event: { name: "created" } },
	...given,
});

/** Runs `run` with the scope a command gives its call: the provider of its transaction. */
const inTransaction = <Result>(
	repository: DeliveryRepository,
	run: (scope: {
		providers: ReadonlyMap<IRepositoryProvider, IRepositoryProvider>;
	}) => Promise<Result>,
): Promise<Result> => {
	const provider = providerOfRepository(repository) as ReturnType<
		typeof inMemoryProvider
	>;
	return (provider.transaction as NonNullable<typeof provider.transaction>)(
		(scoped) => run({ providers: new Map([[provider, scoped]]) }),
	);
};

const setup = () => deliveriesOf({ provider: inMemoryProvider() });

describe("deliveryWriterOf", () => {
	test("stores each draft, with a receipt in the order of the list (#484)", async () => {
		const Deliveries = setup();
		const receipts = await deliveryWriterOf(Deliveries).write([
			draft({ target: "a" }),
			draft({ target: "b", dueAt: "2026-01-01T03:00:00-03:00" }),
		]);
		const rows = await Promise.all(
			receipts.map(({ id }) => Deliveries.findById(id)),
		);
		expect(receipts.map(({ stored }) => stored)).toEqual([true, true]);
		expect(rows.map((row) => row?.target)).toEqual(["a", "b"]);
		expect(rows[0]).toMatchObject({ status: "pending", attempts: 0 });
		// One form for every date, as they are compared as text.
		expect(rows[1]?.dueAt).toBe("2026-01-01T06:00:00.000Z");
	});

	test("links the drafts of a chain, and only its first may run (#484)", async () => {
		const Deliveries = setup();
		const receipts = await deliveryWriterOf(Deliveries).write([
			draft({ chain: "x" }),
			draft({ chain: "y" }),
			draft({ chain: "x" }),
			draft({ chain: "x" }),
		]);
		const [first, other, second, third] = await Promise.all(
			receipts.map(({ id }) => Deliveries.findById(id)),
		);
		expect([first, other, second, third].map((row) => row?.status)).toEqual([
			"pending",
			"pending",
			"held",
			"held",
		]);
		expect(first?.next).toBe(second?.id as string);
		expect(second?.next).toBe(third?.id as string);
		expect(third?.next).toBeUndefined();
		expect(other?.next).toBeUndefined();
	});

	test("a key stored already gives the id of the first, and what follows it runs (#484)", async () => {
		const Deliveries = setup();
		const writer = deliveryWriterOf(Deliveries);
		const [once] = await writer.write([draft({ key: "k" })]);
		const [again, after] = await writer.write([
			draft({ key: "k", chain: "x" }),
			draft({ chain: "x" }),
		]);
		expect(again).toEqual({ id: once?.id as string, stored: false });
		expect((await Deliveries.findById(after?.id as string))?.status).toBe(
			"pending",
		);
		expect(await openDelivery(Deliveries, after?.id as string)).toBeUndefined();
	});

	test("with a scope, a call that rolls back leaves no row (#334)", async () => {
		const Deliveries = setup();
		await inTransaction(Deliveries, async (scope) => {
			await deliveryWriterOf(Deliveries, scope).write([draft(), draft()]);
			throw new Error("rolled back");
		}).catch(() => {});
		expect(
			await Deliveries.count({ where: { queue: "events", status: "pending" } }),
		).toBe(0);
	});

	test("with a scope, a repeated key does not undo the rest of the call (#334)", async () => {
		const Deliveries = setup();
		await deliveryWriterOf(Deliveries).write([draft({ key: "k" })]);
		const receipts = await inTransaction(Deliveries, (scope) =>
			deliveryWriterOf(Deliveries, scope).write([
				draft(),
				draft({ key: "k" }),
				draft({ key: "new" }),
			]),
		);
		expect(receipts.map(({ stored }) => stored)).toEqual([true, false, true]);
		expect(
			await Deliveries.count({ where: { queue: "events", status: "pending" } }),
		).toBe(3);
	});
});
