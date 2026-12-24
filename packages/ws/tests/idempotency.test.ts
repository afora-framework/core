import { describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { IdempotencyKey, idempotencyKeysOf } from "@afora/core/experimental";
import { type WebSocketEndpoint, websocket } from "../src/index";

const KEY = "0f5c2a9e-7a31-4a55-9d0c-3b8f1c1d2e4f";

function build(): WebSocketEndpoint {
	let runs = 0;
	const response = blueprintOf((ctx) => ({ run: ctx.integer }));
	const blueprint = blueprintOf((ctx) => ({ item: ctx.string }));
	class Place extends useCaseOf({
		name: "Place",
		blueprint,
		response,
		idempotent: true,
	}) {
		override async execute() {
			return { run: ++runs };
		}
	}
	class Count extends useCaseOf({ name: "Count", blueprint, response }) {
		override async execute() {
			return { run: ++runs };
		}
	}
	const Shop = commandOf({
		name: "Shop",
		useCases: { place: Place, count: Count },
	});
	const IdempotencyKeys = idempotencyKeysOf();
	return applicationOf({
		name: "shop",
		entities: { IdempotencyKey },
		repositories: { IdempotencyKeys },
		useCases: { Place, Count },
		commands: { Shop },
		outputs: {
			Live: outputOf({ name: "Live", commands: [Shop], pipe: [websocket()] }),
		},
		idempotency: { repository: IdempotencyKeys },
	}).outputs.Live.build();
}

describe("the idempotencyKey of a message", () => {
	const message = (fields: object) => ({
		id: 1,
		op: "Shop.place",
		input: { item: "tea" },
		idempotencyKey: KEY,
		...fields,
	});

	test("a repeated call gets the first answer, another input a 422 (#371)", async () => {
		const endpoint = build();
		const first = await endpoint.handle(message({}));
		expect(first).toEqual({ id: 1, value: { run: 1 } });
		expect(await endpoint.handle(message({}))).toEqual(first);
		expect(
			await endpoint.handle(message({ input: { item: "coffee" } })),
		).toMatchObject({
			problem: { title: "IdempotencyKeyReused", status: 422 },
		});
		// Optional: without it every call runs.
		expect(
			await endpoint.handle(message({ idempotencyKey: undefined })),
		).toEqual({ id: 1, value: { run: 2 } });
	});

	test("it is a text, goes with op, and only to an idempotent operation (#371)", async () => {
		const endpoint = build();
		for (const fields of [
			{ idempotencyKey: 1 },
			{ op: "Shop.count" },
			{ op: undefined, input: undefined, subscribe: "feed" },
		]) {
			expect(await endpoint.handle(message(fields))).toMatchObject({
				problem: { title: "InvalidWsMessage", status: 400 },
			});
		}
	});
});
