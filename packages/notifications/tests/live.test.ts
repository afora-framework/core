import { afterEach, describe, expect, it } from "bun:test";
import {
	blueprintOf,
	clientOf,
	contractOf,
	handlerTransport,
	listOf,
} from "@afora/core/client";
import { eventStreamLink } from "../../ws/src/client";
import { until } from "../../ws/tests/sse-fixture";
import { as, boxOf } from "./inbox.fixtures";

const inbox = contractOf({
	name: "InboxListNotice",
	route: { method: "get", path: "/inbox/box" },
	blueprint: blueprintOf((ctx) => ({
		limit: ctx.optional.integer,
		offset: ctx.optional.integer,
	})),
	response: blueprintOf((ctx) => ({
		items: listOf(
			blueprintOf((c) => ({
				id: c.string,
				notification: c.string,
				title: c.string,
				text: c.string,
				link: c.optional.string,
				readAt: c.optional.string,
				createdAt: c.string,
			})),
		),
		total: ctx.integer,
		limit: ctx.integer,
		offset: ctx.integer,
	})),
	live: { topics: ["inbox"] },
});

describe("the box as a live query", () => {
	const stops: AbortController[] = [];
	afterEach(() => {
		for (const stop of stops.splice(0)) stop.abort();
	});

	it("tells its receiver, and neither another nor another tenant (#372)", async () => {
		const box = boxOf();
		const handler = box.build() as {
			fetch(request: Request): Promise<Response>;
		};
		const follow = async (user: string, team = "north") => {
			const api = clientOf(
				{ inbox },
				{
					transport: handlerTransport(handler, {
						headers: await as(user, team),
					}),
					live: eventStreamLink({ path: "/events", retryMs: 20 }),
				},
			);
			const answers: string[][] = [];
			const abort = new AbortController();
			stops.push(abort);
			void (async () => {
				for await (const { items } of api.inbox.live(
					{},
					{ signal: abort.signal },
				)) {
					answers.push(items.map(({ text }) => text));
				}
			})().catch(() => {});
			return answers;
		};
		const ana = await follow("ana");
		const bia = await follow("bia");
		const south = await follow("ana", "south");
		await until(() => ana.length + bia.length + south.length === 3);
		await box.mention("ana", "p9");
		await until(() => ana.length === 2);
		await Bun.sleep(200);
		expect(ana).toEqual([[], ["In p9"]]);
		expect(bia).toEqual([[]]);
		expect(south).toEqual([[]]);
		// Reading it changes the answer too.
		const [{ id }] = (await box.run("inbox", {})).items;
		await box.run("archive", { id });
		await until(() => ana.length === 3);
		await Bun.sleep(200);
		expect(ana[2]).toEqual([]);
		expect(bia).toEqual([[]]);
	});
});
