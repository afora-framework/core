import { describe, expect, it } from "bun:test";
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	resourceOf,
} from "@afora/core";
import { statusOf } from "@afora/core/adapters";
import { formulaOf } from "@afora/core/experimental";
import { NotificationFormulas, notifierOf } from "../src/index";
import { boxOf, Mention } from "./inbox.fixtures";

const refusalOf = (call: Promise<unknown>) =>
	call.then(
		() => {
			throw new Error("Expected a refusal.");
		},
		(error: Error) => error,
	);

const titles = (page: { items: { text: string }[] }) =>
	page.items.map(({ text }) => text);

describe("the box in the application", () => {
	it("is written by the job of the channel, once, for its receiver (#372)", async () => {
		const box = boxOf();
		await box.mention("ana");
		await box.App.deliveries.drain();
		const page = await box.run("inbox", {});
		expect(page.items).toHaveLength(1);
		expect(page.items[0]).toMatchObject({
			notification: "mention",
			title: "eva mentioned you",
			text: "In p1",
			link: "/posts/p1",
		});
		expect(page).toMatchObject({ total: 1 });
		expect((await box.run("unread", {})).unread).toBe(1);
	});

	it("shows a caller only their own, of their own tenant (#372)", async () => {
		const box = boxOf();
		await box.mention("ana", "north-ana");
		await box.mention("bia", "north-bia");
		await box.mention("ana", "south-ana", "south");
		expect(titles(await box.run("inbox", {}))).toEqual(["In north-ana"]);
		expect(titles(await box.run("inbox", {}, "bia"))).toEqual(["In north-bia"]);
		expect(titles(await box.run("inbox", {}, "ana", "south"))).toEqual([
			"In south-ana",
		]);
		expect((await box.run("list", {})).items).toHaveLength(1);
		expect((await box.run("unread", {}, "bia")).unread).toBe(1);
	});

	it("answers 404 to every operation over another's row (#372)", async () => {
		const box = boxOf();
		await box.mention("ana");
		const [{ id }] = (await box.run("inbox", {})).items;
		for (const [user, team] of [
			["bia", "north"],
			["ana", "south"],
		]) {
			for (const name of ["get", "read", "archive", "delete"]) {
				const error = await refusalOf(box.run(name, { id }, user, team));
				expect([name, statusOf(error)]).toEqual([name, 404]);
			}
			expect((await box.run("readAll", {}, user, team)).read).toBe(0);
		}
		expect((await box.run("unread", {})).unread).toBe(1);
		expect((await box.run("inbox", {})).items).toHaveLength(1);
	});

	it("marks as read and archives for the owner (#372)", async () => {
		const box = boxOf();
		for (const post of ["p1", "p2", "p3"]) {
			box.clock.advance(1000);
			await box.mention("ana", post);
		}
		const [newest, , oldest] = (await box.run("inbox", {})).items;
		expect(newest.text).toBe("In p3");
		await box.run("read", { id: newest.id });
		expect((await box.run("unread", {})).unread).toBe(2);
		await box.run("archive", { id: oldest.id });
		expect(titles(await box.run("inbox", {}))).toEqual(["In p3", "In p2"]);
		expect((await box.run("unread", {})).unread).toBe(1);
		expect((await box.run("readAll", {})).read).toBe(1);
		expect((await box.run("unread", {})).unread).toBe(0);
		const page = await box.run("inbox", { limit: 1, offset: 1 });
		expect(titles(page)).toEqual(["In p2"]);
		expect(page.items[0].readAt).toBeDefined();
	});

	it("is written only by its job (#372)", async () => {
		const box = boxOf();
		await expect(
			box.run("mention", { receiver: "bia", data: { by: "x", post: "y" } }),
		).rejects.toThrow();
		expect((await box.run("inbox", {}, "bia")).items).toEqual([]);
	});

	it("is refused without the command that runs it (#372)", () => {
		const { Notices } = boxOf();
		expect(() => notifierOf(Mention)).toThrow('"inbox"');
		expect(() => notifierOf(Mention, { inbox: Notices }).jobs()).toThrow(
			/inbox/,
		);
	});
});

describe("formulas that would reach a row of another", () => {
	const Reaching = formulaOf("reaching", {
		version: "1.0.0",
		description: "Reads any row by its id.",
		useCases: {
			peek: { plugin: "get", route: { method: "get", path: "/{id}/peek" } },
		},
	});

	it("are refused beside the box and the preferences (#372)", () => {
		const common = ["findById", "findPage", "findMany", "count", "create"];
		for (const [own, unique] of [
			[NotificationFormulas.context.inbox({}), "findByDelivery"],
			[
				NotificationFormulas.context.notificationPreferences({
					notifications: ["mention"],
				}),
				"findByChoice",
			],
		] as const) {
			class Row extends entityOf(
				blueprintOf(() => ({})),
				{ name: "Row", formulas: [own, Reaching] as never },
			) {}
			const Rows = repositoryOf({
				entity: Row,
				actions: [...common, "update", "delete", unique] as never,
			});
			expect(() =>
				commandOf({
					name: "Rows",
					useCases: resourceOf(Rows, { path: "/rows", actions: [] }),
				}),
			).toThrow(/reaching/);
		}
	});
});
