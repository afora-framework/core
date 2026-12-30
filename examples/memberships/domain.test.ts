import { describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { generate, loadSpec } from "@afora/codegen";
import { stages } from "./catalogs.ts";
import { Membership, Payment } from "./src/domain";
import type { GatewayAnswer } from "./src/handlers/membership.ts";

const NOW = new Date("2027-03-01T09:00:00Z");
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
const later = (days: number) => at(days).toISOString();

type Status = "pending" | "active" | "grace" | "ended";

/** A membership in `status`, as it is stored: `sub_1` unless pending. */
function membership(status: Status, graceUntil = later(7)): Membership {
	return new Membership({
		id: "reader",
		planId: "plan",
		status,
		revision: 3,
		...(status !== "pending" && { subscriptionId: "sub_1" }),
		...(status === "grace" && { graceUntil }),
	});
}

const answer = (
	status: GatewayAnswer["status"],
	subscriptionId = "sub_1",
): GatewayAnswer => ({
	subscriptionId,
	...(status !== undefined && { status }),
	currentPeriodEnd: later(30),
});

const raised = (member: Membership) =>
	member.pullEvents().map((event) => event.name);

describe("memberships", () => {
	test("src/domain is what afora.json gives (#344)", async () => {
		const { spec, extended } = await loadSpec(
			join(import.meta.dir, "afora.json"),
		);
		const files = generate(spec, extended, { stages });
		const dir = join(import.meta.dir, "src/domain");
		expect(files.map((file) => file.path.split("/").pop()).sort()).toEqual(
			(await readdir(dir)).sort(),
		);
		for (const file of files) {
			const name = file.path.split("/").pop() as string;
			expect(await readFile(join(dir, name), "utf8")).toBe(file.contents);
		}
		expect(Payment.name).toBe("Payment");
	});

	const table: [
		from: Status,
		gateway: GatewayAnswer["status"],
		to: Status,
		events: string[],
	][] = [
		["pending", "active", "active", ["activated"]],
		["ended", "active", "active", ["activated"]],
		["grace", "active", "active", ["activated"]],
		["active", "active", "active", []],
		["active", "past_due", "grace", ["graceStarted"]],
		["grace", "past_due", "grace", []],
		["grace", "incomplete", "grace", []],
		["grace", undefined, "grace", []],
		["pending", "cancelled", "ended", ["ended"]],
		["active", "cancelled", "ended", ["ended"]],
		["grace", "cancelled", "ended", ["ended"]],
		["pending", "past_due", "pending", []],
		["pending", "incomplete", "pending", []],
		["pending", undefined, "pending", []],
		["active", "incomplete", "grace", ["graceStarted"]],
		["active", undefined, "active", []],
		["ended", "past_due", "ended", []],
		["ended", "incomplete", "ended", []],
		["ended", "cancelled", "ended", []],
		["ended", undefined, "ended", []],
	];

	test("membership transitions follow the table (#344)", () => {
		for (const [from, gateway, to, events] of table) {
			const member = membership(from);
			expect(member.hear(answer(gateway), NOW, "plan")).toBe(true);
			expect([from, gateway, member.status, raised(member)]).toEqual([
				from,
				gateway,
				to,
				events,
			]);
			expect(member.revision).toBe(4);
		}

		// what each move keeps
		const paid = membership("grace");
		paid.hear(answer("active", "sub_1"), NOW, "plan");
		expect(paid.graceUntil).toBeUndefined();
		expect(paid.paidThrough).toEqual(later(30));

		const lapsing = membership("active");
		lapsing.hear(answer("past_due"), NOW, "plan");
		expect(lapsing.graceUntil).toEqual(later(7));

		// a lapsed grace ends on any answer but `active`
		for (const gateway of ["past_due", "incomplete", undefined] as const) {
			const member = membership("grace", later(0));
			member.hear(answer(gateway), NOW, "plan");
			expect([member.status, raised(member)]).toEqual(["ended", ["ended"]]);
		}
		const collected = membership("grace", later(0));
		collected.hear(answer("active"), NOW, "plan");
		expect(collected.status).toBe("active");

		// `pending` and `ended` hear any subscription, and keep it
		for (const from of ["pending", "ended"] as const) {
			const member = membership(from);
			expect(member.hear(answer("active", "sub_2"), NOW, "plan")).toBe(true);
			expect(member.subscriptionId).toBe("sub_2");
		}
		// `active` and `grace` hear only their own; the revision still moves
		for (const from of ["active", "grace"] as const) {
			for (const gateway of [
				"active",
				"cancelled",
				"past_due",
				"incomplete",
			] as const) {
				const member = membership(from);
				expect(member.hear(answer(gateway, "sub_2"), NOW, "plan")).toBe(false);
				expect([member.status, member.subscriptionId]).toEqual([from, "sub_1"]);
				expect(raised(member)).toEqual([]);
				expect(member.revision).toBe(4);
			}
		}
	});

	test("a subscription of a plan the catalog does not have activates nothing (#344)", () => {
		for (const from of ["pending", "ended", "active"] as const) {
			const member = membership(from);
			expect(member.hear(answer("active"), NOW)).toBe(true);
			expect([member.status, member.planId]).toEqual([from, "plan"]);
			expect(raised(member)).toEqual([]);
		}
		// and a member who is active moves to the plan the gateway says
		const upgraded = membership("active");
		upgraded.hear(answer("active"), NOW, "other");
		expect(upgraded.planId).toBe("other");
	});

	test("a second payment_failed does not extend the grace (#344)", () => {
		const member = membership("active");
		member.hear(answer("past_due"), NOW, "plan");
		member.hear(answer("past_due"), at(3), "plan");
		expect(member.graceUntil).toEqual(later(7));
		expect(raised(member)).toEqual(["graceStarted"]);
		member.hear(answer("past_due"), at(7), "plan");
		expect(member.status).toBe("ended");
	});
});
