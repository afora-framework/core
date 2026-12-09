import { describe, expect, it, test } from "bun:test";
import {
	blueprintOf,
	clientOf,
	contractOf,
	type Transport,
} from "@afora/core/client";
import { mount, type ViewHost } from "../src/experimental";
import { controllerOf } from "../src/index";
import { memoryViewHost, viewHostContract } from "../src/testing";

viewHostContract({ describe, it, expect }, () => memoryViewHost());

const Health = contractOf({
	name: "Health",
	route: { method: "get", path: "/health" },
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
});
const transport: Transport = {
	send: async () =>
		new Response(JSON.stringify({ ok: true }), {
			headers: { "content-type": "application/json" },
		}),
};

describe("memoryViewHost", () => {
	test("records each state it is shown, with its view and binding (#312)", async () => {
		const controller = controllerOf({
			client: clientOf({ Health }, { transport }),
			bindings: { Health: { contract: Health, view: { id: "bar" } } },
		});
		const host = memoryViewHost<{ id: string }>();
		const unmount = mount(controller, host);
		expect(host.mounted).toEqual([{ view: { id: "bar" }, name: "Health" }]);

		await controller.call("Health");
		expect(host.shown).toEqual([
			{ view: { id: "bar" }, name: "Health", state: { status: "idle" } },
			{ view: { id: "bar" }, name: "Health", state: { status: "pending" } },
			{
				view: { id: "bar" },
				name: "Health",
				state: { status: "success", value: { ok: true } },
			},
		]);

		unmount();
		expect(host.mounted).toEqual([]);
		await controller.call("Health");
		expect(host.shown.length).toBe(3);

		host.clear();
		expect(host.shown).toEqual([]);
	});

	test("a view host that keeps a single slot fails the kit (#312)", async () => {
		const failed = await failedCases(() => {
			let current: (() => void) | undefined;
			const host: ViewHost = {
				mount(_view, handle) {
					current = handle.subscribe(() => {});
					return () => current?.();
				},
			};
			return host;
		});
		expect(failed.length).toBeGreaterThan(0);
	});

	test("a failing view host contract is reported by the kit (#312)", async () => {
		// A host that never unsubscribes fails the contract: run the kit with a
		// runner that collects the failed cases.
		const failed: string[] = [];
		const cases: { name: string; body: () => unknown }[] = [];
		viewHostContract(
			{
				describe: (_name, body) => body(),
				it: (name, body) => {
					cases.push({ name, body });
				},
				expect,
			},
			() => ({
				mount(_view, handle) {
					handle.subscribe(() => {});
					return () => {};
				},
			}),
		);
		for (const { name, body } of cases) {
			try {
				await body();
			} catch {
				failed.push(name);
			}
		}
		expect(failed.length).toBeGreaterThan(0);
		expect(failed.some((name) => name.includes("unmount"))).toBe(true);
	});
});

/** The names of the cases of the kit that `makeHost` fails. */
async function failedCases(makeHost: () => ViewHost): Promise<string[]> {
	const failed: string[] = [];
	const cases: { name: string; body: () => unknown }[] = [];
	viewHostContract(
		{
			describe: (_name, body) => body(),
			it: (name, body) => {
				cases.push({ name, body });
			},
			expect,
		},
		makeHost,
	);
	for (const { name, body } of cases) {
		try {
			await body();
		} catch {
			failed.push(name);
		}
	}
	return failed;
}
