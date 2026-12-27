import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { extractSpec, generate, loadSpec } from "@afora/codegen";
import { jwtOf } from "@afora/core/adapters";
import { manualClock, testApplicationOf } from "@afora/core/testing";
import { stages } from "./catalogs.ts";
import { App } from "./src/domain";
import { charges, payments, refunds, sent } from "./src/services.ts";

const SECRET = "a-test-secret-of-at-least-32-characters";
process.env.JWT_SECRET = SECRET;
const jwt = jwtOf({ secret: SECRET });

// biome-ignore lint/suspicious/noExplicitAny: test helper reading JSON bodies
type Json = any;
type Call = (
	method: string,
	path: string,
	body?: unknown,
) => Promise<{ status: number; body: Json }>;

let clock: ReturnType<typeof manualClock>;
let app: Awaited<ReturnType<typeof testApplicationOf<typeof App>>>;
let api: ReturnType<typeof app.outputs.Api.build>;

beforeEach(async () => {
	mock.restore();
	clock = manualClock("2027-03-01T09:00:00Z");
	app = await testApplicationOf(App, { runtime: { clock } });
	api = app.outputs.Api.build();
	charges.clear();
	refunds.length = 0;
	sent.length = 0;
});

/** Requests as the holder of a token; without a subject, as anyone. */
async function as(subject?: string, scopes: string[] = []): Promise<Call> {
	const authorization = subject
		? `Bearer ${await jwt.sign({ subject, scopes })}`
		: undefined;
	return async (method, path, body) => {
		const response = await api.request(path, {
			method,
			headers: {
				...(authorization && { authorization }),
				...(body !== undefined && { "content-type": "application/json" }),
			},
			...(body !== undefined && { body: JSON.stringify(body) }),
		});
		return { status: response.status, body: await response.json() };
	};
}

const staff = () => as("clerk", ["shop:manage"]);

async function customer(subject: string): Promise<Call> {
	const call = await as(subject);
	const { status } = await call("POST", "/me", {
		name: subject,
		email: `${subject}@example.com`,
	});
	expect(status).toBe(201);
	return call;
}

/** An item with `units` units, added by the staff. */
async function item(name: string, units: number, rate = 1500): Promise<string> {
	const clerk = await staff();
	const added = await clerk("POST", "/items", { name, rate });
	expect(added.status).toBe(201);
	const serials = Array.from({ length: units }, (_, n) => `${name}-${n + 1}`);
	const { status } = await clerk("POST", `/items/${added.body.id}/units`, {
		serials,
	});
	expect(status).toBe(201);
	return added.body.id;
}

const available = async (itemId: string) =>
	(await (await as())("GET", `/items/${itemId}`)).body.available;

const reserve = (call: Call, itemId: string, quantity = 1) =>
	call("POST", "/reservations", { itemId, quantity });

const pay = (call: Call, id: string, card = "4242") =>
	call("POST", `/reservations/${id}/payment`, { card });

const account = async (call: Call) => (await call("GET", "/me")).body;

describe("generated code", () => {
	test("src/domain equals what afora.json generates (no drift)", async () => {
		const { spec, extended } = await loadSpec(
			join(import.meta.dir, "afora.json"),
		);
		const files = generate(spec, extended, { stages });
		const domain = join(import.meta.dir, "src/domain");
		expect(files.map((file) => file.path.split("/").pop()).sort()).toEqual(
			(await readdir(domain)).sort(),
		);
		for (const file of files) {
			const name = file.path.split("/").pop() as string;
			expect(await readFile(join(domain, name), "utf8")).toBe(file.contents);
		}
	});

	test("every use case is steps (#364)", () => {
		const { useCases } = App.describe();
		for (const [name, useCase] of Object.entries(useCases)) {
			expect([name, useCase.implementation?.kind]).toEqual([name, "steps"]);
		}
	});

	test("extraction gives the use cases back", async () => {
		const { spec } = await loadSpec(join(import.meta.dir, "afora.json"));
		const extracted = extractSpec(App, {
			outputDir: "src/domain",
			imports: {
				"services.payments": "../services.ts#payments",
				"services.notices": "../services.ts#notices",
			},
		});
		expect(Object.keys(extracted.useCases ?? {}).sort()).toEqual(
			Object.keys(spec.useCases ?? {}).sort(),
		);
	});
});

describe("customers and access", () => {
	test("a customer registers once, and reads and updates the own profile", async () => {
		const ana = await customer("ana");
		const again = await ana("POST", "/me", {
			name: "Ana",
			email: "ana@example.com",
		});
		expect(again.status).toBe(409);
		const updated = await ana("PATCH", "/me", {
			phone: " 555-0100 ",
		});
		expect(updated.body.phone).toBe("555-0100");
		const cleared = await ana("PATCH", "/me", { phone: "" });
		expect(cleared.body.phone).toBeUndefined();
		expect((await account(ana)).profile.email).toBe("ana@example.com");

		const site = "https://ana.example.org/";
		expect((await ana("PATCH", "/me", { website: site })).status).toBe(200);
		const local = await ana("PATCH", "/me", { website: "http://localhost/" });
		expect(local.status).toBe(400);
		const removed = await ana("PATCH", "/me", { website: null });
		expect(removed.body.website).toBeUndefined();
	});

	test("who is not signed in, not registered or not staff is refused", async () => {
		expect((await (await as())("GET", "/me")).status).toBe(401);
		expect((await (await as("nobody"))("GET", "/me")).status).toBe(404);
		const ana = await customer("ana");
		const added = await ana("POST", "/items", { name: "Drill", rate: 1 });
		expect(added.status).toBe(403);
	});

	test("a url the shop would not fetch is refused", async () => {
		const clerk = await staff();
		const added = await clerk("POST", "/items", {
			name: "Drill",
			rate: 1,
			manualUrl: "http://127.0.0.1/manual.pdf",
		});
		expect(added.status).toBe(400);
	});

	test("a reservation of someone else is not found", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		const bob = await customer("bob");
		const { body } = await reserve(ana, drill);
		expect((await pay(bob, body.id)).status).toBe(404);
		expect(
			(await bob("POST", `/reservations/${body.id}/cancellation`, {})).status,
		).toBe(404);
	});
});

describe("stock", () => {
	test("items show how many units are available", async () => {
		const drill = await item("drill", 3);
		await item("saw", 1);
		const { body } = await (await as())("GET", "/items");
		expect(body.total).toBe(2);
		expect(body.items.map((one: Json) => [one.slug, one.available])).toEqual([
			["drill", 3],
			["saw", 1],
		]);
		expect(await available(drill)).toBe(3);
	});

	test("the staff changes an item, keeping what is not sent", async () => {
		const clerk = await staff();
		const drill = await item("drill", 1, 1500);
		const { status } = await clerk("PATCH", `/items/${drill}`, { rate: 1800 });
		expect(status).toBe(200);
		const negative = await clerk("PATCH", `/items/${drill}`, { rate: -1 });
		expect(negative.status).toBe(400);
		const { body } = await (await as())("GET", `/items/${drill}`);
		expect([body.name, body.rate]).toEqual(["drill", 1800]);
		expect((await (await as())("GET", "/items/none")).status).toBe(404);
	});

	test("a name and a serial are used once, and a refused batch adds nothing", async () => {
		const clerk = await staff();
		const drill = await item("drill", 1);
		const twice = await clerk("POST", "/items", { name: "Drill", rate: 1 });
		expect(twice.status).toBe(409);
		const units = await clerk("POST", `/items/${drill}/units`, {
			serials: ["new-1", "drill-1"],
		});
		expect(units.status).toBe(409);
		const many = await clerk("POST", `/items/${drill}/units`, {
			serials: Array.from({ length: 51 }, (_, n) => `many-${n}`),
		});
		expect(many.status).toBe(400);
		expect(await available(drill)).toBe(1);
	});

	test("a reservation holds units and adds up its total", async () => {
		const drill = await item("drill", 3, 1500);
		const ana = await customer("ana");
		const { status, body } = await reserve(ana, drill, 2);
		expect(status).toBe(201);
		expect(body).toMatchObject({
			quantity: 2,
			total: 3000,
			status: "pending",
			reservedAt: "2027-03-01T09:00:00.000Z",
		});
		expect(await available(drill)).toBe(1);
		const mine = await account(ana);
		expect(mine.openRentals).toBe(1);
		expect(mine.reservations.map((one: Json) => one.id)).toEqual([body.id]);
	});

	test("more units than there are is refused and leaves nothing", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		expect((await reserve(ana, drill, 2)).status).toBe(409);
		expect(await available(drill)).toBe(1);
		expect((await account(ana)).openRentals).toBe(0);
	});

	test("calls at the same time never hold a unit twice", async () => {
		const drill = await item("drill", 2);
		const people = await Promise.all(
			["a", "b", "c", "d", "e", "f"].map(customer),
		);
		const answers = await Promise.all(
			people.map((person) => reserve(person, drill)),
		);
		expect(answers.map((one) => one.status).sort()).toEqual([
			201, 201, 409, 409, 409, 409,
		]);
		expect(await available(drill)).toBe(0);
	});

	test("a customer has at most three open reservations, also at the same time", async () => {
		const drill = await item("drill", 10);
		const ana = await customer("ana");
		const answers = await Promise.all(
			Array.from({ length: 5 }, () => reserve(ana, drill)),
		);
		expect(answers.map((one) => one.status).sort()).toEqual([
			201, 201, 201, 409, 409,
		]);
		expect((await account(ana)).openRentals).toBe(3);
		expect(await available(drill)).toBe(7);
	});

	test("reserving is limited per minute", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		for (let n = 0; n < 10; n++) await reserve(ana, drill, 2);
		expect((await reserve(ana, drill)).status).toBe(429);
	});

	test("a unit in maintenance is not rented, and a held one stays", async () => {
		const drill = await item("drill", 1);
		const clerk = await staff();
		const ana = await customer("ana");
		const [unit] = await app.repositories.Units.findMany();
		const id = (unit as { id: string }).id;
		const broken = await clerk("POST", `/units/${id}/maintenance`, {
			status: "maintenance",
		});
		expect(broken.body.status).toBe("maintenance");
		expect((await reserve(ana, drill)).status).toBe(409);
		const twice = await clerk("POST", `/units/${id}/maintenance`, {
			status: "maintenance",
		});
		expect(twice.body.status).toBe("maintenance");
		const fixed = await clerk("POST", `/units/${id}/maintenance`, {
			status: "available",
		});
		expect(fixed.body.status).toBe("available");
		expect((await reserve(ana, drill)).status).toBe(201);
		const held = await clerk("POST", `/units/${id}/maintenance`, {
			status: "maintenance",
		});
		expect(held.status).toBe(409);
	});
});

describe("payment", () => {
	test("a paid reservation is charged once and the customer is told", async () => {
		const drill = await item("drill", 1, 1500);
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill);
		const answers = await Promise.all([pay(ana, body.id), pay(ana, body.id)]);
		expect(answers.map((one) => one.status).sort()).toEqual([200, 409]);
		expect([...charges]).toEqual([[body.id, 1500]]);
		await app.deliveries.drain();
		expect(sent.map((notice) => [notice.to, notice.text])).toEqual([
			[
				"ana@example.com",
				`Payment of 1500 cents received for reservation ${body.id}.`,
			],
		]);
	});

	test("a refused payment leaves nothing half done", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill);
		const refused = await pay(ana, body.id, "declined");
		expect(refused).toEqual({ status: 200, body: { paid: false } });
		const [reservation] = (await account(ana)).reservations;
		expect(reservation.status).toBe("pending");
		expect(reservation.paidAt).toBeUndefined();
		expect(charges.size).toBe(0);
		expect(await available(drill)).toBe(0);
		await app.deliveries.drain();
		expect(sent.map((notice) => notice.text)).toEqual([
			`The payment for reservation ${body.id} was refused.`,
		]);
		expect((await pay(ana, body.id)).body).toEqual({ paid: true });
	});
});

describe("the life of a reservation", () => {
	test("hand over, return, and the units are free again", async () => {
		const drill = await item("drill", 2);
		const clerk = await staff();
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill, 2);
		const early = await clerk("POST", `/reservations/${body.id}/handover`, {});
		expect(early.status).toBe(409);
		await pay(ana, body.id);
		const out = await clerk("POST", `/reservations/${body.id}/handover`, {});
		expect(out.body.status).toBe("out");
		const late = await ana("POST", `/reservations/${body.id}/cancellation`, {});
		expect(late.status).toBe(409);
		clock.advance({ days: 2 });
		const back = await clerk("POST", `/reservations/${body.id}/return`, {});
		expect(back.body).toMatchObject({
			status: "returned",
			closedAt: "2027-03-03T09:00:00.000Z",
		});
		expect(await available(drill)).toBe(2);
		expect((await account(ana)).openRentals).toBe(0);
	});

	test("cancelling a paid reservation refunds it, once", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill);
		await pay(ana, body.id);
		const path = `/reservations/${body.id}/cancellation`;
		expect((await ana("POST", path, {})).body.status).toBe("cancelled");
		expect((await ana("POST", path, {})).status).toBe(409);
		await app.deliveries.drain();
		expect(refunds).toEqual([body.id]);
		expect(await available(drill)).toBe(1);
	});

	test("an unpaid reservation expires after half an hour, a paid one stays", async () => {
		const drill = await item("drill", 2);
		const ana = await customer("ana");
		const unpaid = (await reserve(ana, drill)).body;
		const paid = (await reserve(ana, drill)).body;
		await pay(ana, paid.id);
		await app.deliveries.drain();
		expect(await available(drill)).toBe(0);

		clock.advance({ minutes: 30 });
		await app.deliveries.drain();
		await app.deliveries.drain();
		const states = Object.fromEntries(
			(await account(ana)).reservations.map((one: Json) => [
				one.id,
				one.status,
			]),
		);
		expect(states).toEqual({ [unpaid.id]: "cancelled", [paid.id]: "paid" });
		expect(await available(drill)).toBe(1);
		expect(sent.at(-1)?.text).toBe(
			`Reservation ${unpaid.id} expired without payment.`,
		);
	});

	test("cancelling an unpaid reservation refunds nothing", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill);
		await ana("POST", `/reservations/${body.id}/cancellation`, {});
		await app.deliveries.drain();
		expect(refunds).toEqual([]);
	});

	test("a charge whose answer is lost is refunded when the reservation expires", async () => {
		const drill = await item("drill", 1);
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill);
		const gateway = payments();
		const charge = gateway.charge;
		spyOn(gateway, "charge").mockImplementationOnce(async (asked) => {
			await charge(asked);
			throw new Error("the answer was lost");
		});
		expect((await pay(ana, body.id)).status).toBe(500);
		expect([...charges.keys()]).toEqual([body.id]);

		clock.advance({ minutes: 30 });
		await app.deliveries.drain();
		await app.deliveries.drain();
		expect(refunds).toEqual([body.id]);
		expect(await available(drill)).toBe(1);
	});

	test("a refund whose answer is lost does not let the equipment out", async () => {
		const drill = await item("drill", 1);
		const clerk = await staff();
		const ana = await customer("ana");
		const { body } = await reserve(ana, drill);
		await pay(ana, body.id);
		const gateway = payments();
		const refund = gateway.refund;
		spyOn(gateway, "refund").mockImplementationOnce(async (reference) => {
			await refund(reference);
			throw new Error("the answer was lost");
		});
		const path = `/reservations/${body.id}`;
		const cancelled = await ana("POST", `${path}/cancellation`, {});
		expect(cancelled.body.status).toBe("cancelled");
		await app.deliveries.drain();
		expect(refunds).toEqual([body.id]);
		expect((await clerk("POST", `${path}/handover`, {})).status).toBe(409);

		// the job runs again, and the gateway refunds once
		clock.advance({ hours: 1 });
		await app.deliveries.drain();
		expect(refunds).toEqual([body.id]);
	});
});
