import {
	blueprintOf,
	clientOf,
	contractOf,
	type Transport,
} from "@afora/core/client";
import { controllerOf } from "./controller";
import { mount } from "./mount";
import type {
	BindingHandle,
	BindingListener,
	RoutedContract,
	ViewHost,
} from "./types";

/** The parts of a test runner the kit uses; `bun:test`, vitest and jest fit. */
export interface ViewHostContractRunner {
	describe(name: string, body: () => void): void;
	it(name: string, body: () => unknown): void;
	expect(value: unknown): {
		toBe(expected: unknown): unknown;
		toEqual(expected: unknown): unknown;
	};
}

/** What {@link viewHostContract} takes besides the view host. */
export interface ViewHostContractOptions<View = unknown> {
	/**
	 * A view the view host can mount, made fresh for each mount: a component
	 * of your view library, say. `"view"` by default.
	 */
	readonly view?: () => View;
}

const Ping = contractOf({
	name: "Ping",
	route: { method: "post", path: "/ping" },
	blueprint: blueprintOf((ctx) => ({ fail: ctx.boolean })),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
});

/** A response of `Ping`: `{ ok: true }`, or a problem when the input asks for it. */
function answerOf(body: string | undefined): Response {
	const { fail } = JSON.parse(body ?? "{}") as { fail?: boolean };
	return fail
		? new Response(
				JSON.stringify({ type: "about:blank", title: "Failed", status: 500 }),
				{
					status: 500,
					headers: { "content-type": "application/problem+json" },
				},
			)
		: new Response(JSON.stringify({ ok: true }), {
				headers: { "content-type": "application/json" },
			});
}

/**
 * A controller of one binding, `Ping`, the errors its listeners threw, and
 * `hold()`, which keeps the answers back until the function it returns is
 * called.
 */
function fixture<View>(view: View) {
	const thrown: unknown[] = [];
	let gate: Promise<void> | undefined;
	const transport: Transport = {
		async send(request) {
			if (gate !== undefined) await gate;
			return answerOf(request.body);
		},
	};
	const hold = (): (() => void) => {
		let release = (): void => {};
		gate = new Promise((resolve) => {
			release = () => {
				gate = undefined;
				resolve();
			};
		});
		return release;
	};
	const controller = controllerOf({
		client: clientOf({ Ping }, { transport }),
		bindings: { Ping: { contract: Ping, view } },
		onListenerError: (error) => thrown.push(error),
	});
	return { controller, thrown, hold };
}

/**
 * `handle` with its subscriptions counted, and the states each listener was
 * given recorded, so a case can see what the host did with it.
 */
function tracked(
	handle: BindingHandle<RoutedContract>,
	options: { readonly throws?: unknown } = {},
) {
	let active = 0;
	/** The statuses each listener the host added was given, one list per listener. */
	const deliveries: string[][] = [];
	const wrapped: BindingHandle<RoutedContract> = {
		name: handle.name,
		state: () => handle.state(),
		call: (...args) => handle.call(...args),
		subscribe(listener: BindingListener<RoutedContract>) {
			active += 1;
			const delivered: string[] = [];
			deliveries.push(delivered);
			let on = true;
			const stop = handle.subscribe((state) => {
				delivered.push(state.status);
				listener(state);
				// The listener the host added throws, after the host had the state.
				if ("throws" in options) throw options.throws;
			});
			return () => {
				if (on) {
					on = false;
					active -= 1;
				}
				stop();
			};
		},
	};
	return {
		handle: wrapped,
		deliveries,
		/** How many states reached the host, over all its listeners. */
		count: () => deliveries.reduce((sum, list) => sum + list.length, 0),
		active: () => active,
	};
}

/**
 * Registers the behavior every view host must have. Pass the `describe`,
 * `it` and `expect` of your runner and a factory of fresh view hosts (called
 * once per case); `options.view` makes the views it mounts.
 *
 * The cases mount a binding of a small use-case contract, call it, and check
 * what the view host did with the handle: that it subscribes, that each
 * listener it added is given the states in order (`pending`, then `success`
 * or `failure`), that its unmount removes every listener it added and can be
 * called twice, that no state reaches it after unmount, and that a listener
 * that throws breaks neither the controller nor the view host.
 *
 * @example
 * ```ts
 * import { describe, expect, it } from "bun:test";
 * import { memoryViewHost, viewHostContract } from "@afora/mvc/testing";
 *
 * viewHostContract({ describe, it, expect }, () => memoryViewHost());
 * ```
 */
export function viewHostContract<View = unknown>(
	runner: ViewHostContractRunner,
	makeHost: () => ViewHost<View> | Promise<ViewHost<View>>,
	options: ViewHostContractOptions<View> = {},
): void {
	const { describe, it, expect } = runner;
	const viewOf = options.view ?? (() => "view" as View);

	async function mounted(trackOptions: { readonly throws?: unknown } = {}) {
		const host = await makeHost();
		const { controller, thrown, hold } = fixture(viewOf());
		const track = tracked(controller.handle("Ping"), trackOptions);
		const unmount = host.mount(viewOf(), track.handle);
		return { host, controller, thrown, hold, track, unmount };
	}

	describe("view host contract", () => {
		it("mount returns an unmount function", async () => {
			const { unmount } = await mounted();
			expect(typeof unmount).toBe("function");
			unmount();
		});

		it("subscribes to the handle it is given", async () => {
			const { track, unmount } = await mounted();
			expect(track.active() > 0).toBe(true);
			unmount();
		});

		it("its listeners are given pending, then success, in order", async () => {
			const { controller, track, unmount } = await mounted();
			const final = await controller.call("Ping", { fail: false });
			expect(final.status).toBe("success");
			expect(track.deliveries.length > 0).toBe(true);
			for (const delivered of track.deliveries) {
				expect(delivered).toEqual(["pending", "success"]);
			}
			unmount();
		});

		it("its listeners are given pending, then failure, in order", async () => {
			const { controller, track, unmount } = await mounted();
			const final = await controller.call("Ping", { fail: true });
			expect(final.status).toBe("failure");
			expect(track.deliveries.length > 0).toBe(true);
			for (const delivered of track.deliveries) {
				expect(delivered).toEqual(["pending", "failure"]);
			}
			unmount();
		});

		it("its listeners are given every state in order when a listener calls again", async () => {
			const host = await makeHost();
			const { controller } = fixture(viewOf());
			// Added before the host's listeners, it calls again while the
			// success is still being given.
			let again: Promise<unknown> | undefined;
			const stop = controller.subscribe("Ping", (state) => {
				if (state.status === "success" && again === undefined) {
					again = controller.call("Ping", { fail: true });
				}
			});
			const track = tracked(controller.handle("Ping"));
			const unmount = host.mount(viewOf(), track.handle);
			await controller.call("Ping", { fail: false });
			await again;
			expect(track.deliveries.length > 0).toBe(true);
			for (const delivered of track.deliveries) {
				expect(delivered).toEqual(["pending", "success", "pending", "failure"]);
			}
			expect(controller.state("Ping").status).toBe("failure");
			stop();
			unmount();
		});

		it("unmount removes every listener it added, and can be called twice", async () => {
			const { track, unmount } = await mounted();
			unmount();
			expect(track.active()).toBe(0);
			unmount();
			expect(track.active()).toBe(0);
		});

		it("after unmount, no state reaches it", async () => {
			const { controller, track, unmount } = await mounted();
			unmount();
			const before = track.count();
			await controller.call("Ping", { fail: false });
			expect(track.count()).toBe(before);
		});

		it("unmounted while a call is pending, the answer does not reach it", async () => {
			const { controller, hold, track, unmount } = await mounted();
			const release = hold();
			const call = controller.call("Ping", { fail: false });
			const before = track.count();
			unmount();
			release();
			expect((await call).status).toBe("success");
			expect(track.count()).toBe(before);
			expect(track.active()).toBe(0);
		});

		it("two views on one host: unmounting one leaves the other", async () => {
			const host = await makeHost();
			const { controller } = fixture(viewOf());
			const first = tracked(controller.handle("Ping"));
			const second = tracked(controller.handle("Ping"));
			const unmountFirst = host.mount(viewOf(), first.handle);
			const unmountSecond = host.mount(viewOf(), second.handle);
			unmountFirst();
			expect(first.active()).toBe(0);
			expect(second.active() > 0).toBe(true);
			const before = first.count();
			await controller.call("Ping", { fail: false });
			expect(first.count()).toBe(before);
			expect(second.deliveries.length > 0).toBe(true);
			for (const delivered of second.deliveries) {
				expect(delivered).toEqual(["pending", "success"]);
			}
			unmountSecond();
			expect(second.active()).toBe(0);
		});

		it("a listener that throws breaks neither the controller nor the host", async () => {
			const { controller, thrown, track, unmount } = await mounted();
			const boom = new Error("boom");
			const stop = controller.subscribe("Ping", () => {
				throw boom;
			});
			const final = await controller.call("Ping", { fail: false });
			expect(final.status).toBe("success");
			expect(track.deliveries.length > 0).toBe(true);
			for (const delivered of track.deliveries) {
				expect(delivered).toEqual(["pending", "success"]);
			}
			expect(thrown.length > 0).toBe(true);
			expect(thrown.every((error) => error === boom)).toBe(true);
			const again = await controller.call("Ping", { fail: true });
			expect(again.status).toBe("failure");
			for (const delivered of track.deliveries) {
				expect(delivered.at(-1)).toBe("failure");
			}
			stop();
			unmount();
		});

		it("a listener the host added that throws breaks neither the controller nor the host", async () => {
			const boom = new Error("host boom");
			const { controller, thrown, track, unmount } = await mounted({
				throws: boom,
			});
			const final = await controller.call("Ping", { fail: false });
			expect(final.status).toBe("success");
			expect(track.deliveries.length > 0).toBe(true);
			for (const delivered of track.deliveries) {
				expect(delivered).toEqual(["pending", "success"]);
			}
			expect(thrown.length > 0).toBe(true);
			expect(thrown.every((error) => error === boom)).toBe(true);
			const again = await controller.call("Ping", { fail: true });
			expect(again.status).toBe("failure");
			unmount();
			expect(track.active()).toBe(0);
		});

		it("mounted through mount(controller, host), unmount leaves no listener", async () => {
			const host = await makeHost();
			const { controller } = fixture(viewOf());
			const tracks: ReturnType<typeof tracked>[] = [];
			const unmount = mount(controller, {
				mount(view, handle) {
					const track = tracked(handle);
					tracks.push(track);
					return host.mount(view, track.handle);
				},
			});
			await controller.call("Ping", { fail: false });
			expect(tracks.length).toBe(1);
			unmount();
			expect(tracks.every((track) => track.active() === 0)).toBe(true);
			const before = tracks.map((track) => track.count());
			await controller.call("Ping", { fail: false });
			expect(tracks.map((track) => track.count())).toEqual(before);
		});
	});
}
