import { expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	ExceptionLayers,
	exceptionOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import type { Hono } from "hono";
import { hono } from "../src/index";

// #425: a use case that reads and then writes on what it read (seats sold
// against the capacity) holds under concurrent calls when the command that
// holds it sets `transaction: true`: the in-memory provider runs one at a time.

const CAPACITY = 4;

class Ticket extends entityOf(
	blueprintOf((ctx) => ({ eventId: ctx.string, seats: ctx.integer })),
) {}

const SoldOut = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "SoldOut",
	message: "Not enough seats left.",
});

function build() {
	const Tickets = repositoryOf({
		entity: Ticket,
		provider: inMemoryProvider(),
		actions: ["create", "findManyByEventId"],
	});
	class Buy extends useCaseOf({
		name: "Buy",
		blueprint: blueprintOf((ctx) => ({
			eventId: ctx.string,
			seats: ctx.integer,
		})),
		response: blueprintOf(() => ({ ticket: Ticket })),
		dependencies: { tickets: Tickets },
		errors: [SoldOut],
		route: { method: "post", path: "/tickets", status: 201 },
		access: { public: true },
	}) {
		override async execute() {
			const sold = await this.dependencies.tickets.findManyByEventId(
				this.input.eventId,
			);
			const taken = sold.reduce((sum, ticket) => sum + ticket.seats, 0);
			if (taken + this.input.seats > CAPACITY)
				throw new SoldOut({ source: "Buy" });
			return {
				ticket: await this.dependencies.tickets.create(new Ticket(this.input)),
			};
		}
	}
	const Box = commandOf({
		name: "Box",
		useCases: { buy: Buy },
		transaction: true,
	});
	const app = outputOf({
		name: "Api",
		commands: [Box],
		statuses: { SoldOut: 409 },
		pipe: [hono()],
	}).build() as Hono;
	return { app, Tickets };
}

test("in-memory: four concurrent buys of 2 seats in a transaction command give two 201s and two refusals (#425)", async () => {
	const { app, Tickets } = build();
	const buy = () =>
		app.request("/tickets", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ eventId: "launch", seats: 2 }),
		});
	const statuses = (await Promise.all([buy(), buy(), buy(), buy()]))
		.map((response) => response.status)
		.sort();
	expect(statuses).toEqual([201, 201, 409, 409]);
	const sold = await Tickets.findManyByEventId("launch");
	expect(sold.reduce((sum, ticket) => sum + ticket.seats, 0)).toBe(CAPACITY);
});
