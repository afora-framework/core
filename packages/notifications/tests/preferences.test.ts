import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { blueprintOf, entityOf } from "@afora/core";
import { formulaContract } from "@afora/core/testing";
import {
	formulas,
	NotificationFormulas,
	notificationOf,
	notifierOf,
} from "../src/index";
import { enabledChannelsOf } from "../src/resolve";
import { preferencesOf } from "./preferences.fixtures";

const manifest = JSON.parse(
	readFileSync(join(import.meta.dir, "..", "package.json"), "utf8"),
);

const Blank = blueprintOf((ctx) => ({ id: ctx.string }));
const channels = {
	mail: { subject: "s", text: "t" },
	inApp: { title: "s", text: "t" },
	sms: { text: "t" },
};
const Shipped = notificationOf({
	name: "orderShipped",
	blueprint: Blank,
	channels,
	defaults: { sms: false },
});
const Alert = notificationOf({
	name: "securityAlert",
	blueprint: Blank,
	channels,
	mutable: false,
});

const off = (channel: "mail" | "sms", notification = "orderShipped") => ({
	notification,
	channel,
	enabled: false,
});

describe("preferences of the receiver", () => {
	it("sends over the channels on, and none turned off (#372)", () => {
		expect(enabledChannelsOf(Shipped, [])).toEqual(["mail", "inApp"]);
		expect(
			enabledChannelsOf(Shipped, [off("mail"), off("mail", "mention")]),
		).toEqual(["inApp"]);
		expect(
			enabledChannelsOf(Shipped, [
				{ notification: "orderShipped", channel: "sms", enabled: true },
			]),
		).toEqual(["mail", "inApp", "sms"]);
	});

	it("ignores the preferences of one that is not mutable (#372)", () => {
		expect(enabledChannelsOf(Alert, [off("mail", "securityAlert")])).toEqual([
			"mail",
			"inApp",
			"sms",
		]);
	});

	it("sets and lists the choices of the caller only (#372)", async () => {
		const { run } = preferencesOf();
		const set = (userId: string, enabled: boolean) =>
			run(
				"preferenceSet",
				{ notification: "orderShipped", channel: "mail", enabled },
				userId,
			);
		await set("ana", true);
		await set("ana", false);
		await set("bia", true);
		expect((await run("preferenceList", {}, "ana")).items).toEqual([
			{ notification: "orderShipped", channel: "mail", enabled: false },
		]);
		expect((await run("preferenceList", {}, "bia")).items).toHaveLength(1);
		await expect(run("preferenceList", {})).rejects.toThrow();
	});

	it("refuses to set one that may not be chosen (#372)", async () => {
		const { run } = preferencesOf();
		for (const given of [
			{ notification: "securityAlert", channel: "mail", enabled: false },
			{ notification: "orderShipped", channel: "fax", enabled: false },
		]) {
			await expect(run("preferenceSet", given, "ana")).rejects.toThrow();
		}
		expect((await run("preferenceList", {}, "ana")).items).toEqual([]);
	});

	it("refuses a notice that cannot be turned off, and a channel it does not have (#372)", async () => {
		const { run, Preferences } = preferencesOf();
		const plain = { mail: channels.mail, sms: channels.sms };
		const made = (name: string, mutable: boolean) =>
			notifierOf(
				notificationOf({ name, blueprint: Blank, channels: plain, mutable }),
				{ preferences: Preferences },
			);
		made("mention", false);
		made("orderShipped", true);
		for (const given of [
			{ notification: "mention", channel: "mail", enabled: false },
			{ notification: "orderShipped", channel: "push", enabled: false },
		]) {
			await expect(run("preferenceSet", given, "ana")).rejects.toMatchObject({
				name: "InvalidUseCaseInput",
			});
		}
		expect((await run("preferenceList", {}, "ana")).items).toEqual([]);
		await run(
			"preferenceSet",
			{ notification: "orderShipped", channel: "mail", enabled: false },
			"ana",
		);
	});

	it("refuses preferences that do not list a notice that can be turned off (#372)", () => {
		const { Preferences } = preferencesOf();
		const Other = notificationOf({
			name: "invoicePaid",
			blueprint: Blank,
			channels: { sms: { text: "t" } },
		});
		expect(() => notifierOf(Other, { preferences: Preferences })).toThrow(
			'do not list "invoicePaid"',
		);
		const Locked = notificationOf({
			name: "passwordChanged",
			blueprint: Blank,
			channels: { sms: { text: "t" } },
			mutable: false,
		});
		expect(() =>
			notifierOf(Locked, { preferences: Preferences }),
		).not.toThrow();
	});

	it("keeps the choices of a tenant in it (#372)", async () => {
		const { run } = preferencesOf({ tenants: true });
		const given = { notification: "mention", channel: "mail", enabled: false };
		await run("preferenceSet", given, "ana", "one");
		await run("preferenceSet", { ...given, enabled: true }, "ana", "two");
		expect((await run("preferenceList", {}, "ana", "one")).items).toEqual([
			given,
		]);
		expect((await run("preferenceList", {}, "ana", "two")).items).toEqual([
			{ ...given, enabled: true },
		]);
	});

	it("keeps one row when two calls set it at once (#372)", async () => {
		const { run } = preferencesOf();
		const given = { notification: "mention", channel: "sms", enabled: false };
		await Promise.all([
			run("preferenceSet", given, "ana"),
			run("preferenceSet", given, "ana"),
		]);
		expect((await run("preferenceList", {}, "ana")).items).toHaveLength(1);
	});
});

it("writes the formula in the package.json as data (#372)", () => {
	expect(manifest.afora.formulas).toEqual(JSON.parse(JSON.stringify(formulas)));
});

formulaContract({ describe, it, expect }, NotificationFormulas, {
	entries: manifest.afora.formulas,
	cases: {
		notificationPreferences: {
			entity: (formulas) =>
				entityOf(
					blueprintOf(() => ({})),
					{ name: "Choice", formulas },
				),
			options: { notifications: ["mention"] },
		},
		pushSubscriptions: {
			entity: (formulas) =>
				entityOf(
					blueprintOf(() => ({})),
					{ name: "Device", formulas },
				),
		},
		inbox: {
			entity: (formulas) =>
				entityOf(
					blueprintOf(() => ({})),
					{ name: "Box", formulas },
				),
		},
	},
});
