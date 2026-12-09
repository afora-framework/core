import type { BindingState, RoutedContract, ViewHost } from "./types";

/** One state a {@link memoryViewHost} was shown: the view, its binding and the state. */
export interface ShownState<View = unknown> {
	readonly view: View;
	readonly name: string;
	readonly state: BindingState<RoutedContract>;
}

/** A view host that keeps what it is shown, for tests. */
export interface MemoryViewHost<View = unknown> extends ViewHost<View> {
	/** Each state shown, in order: the state at mount, then each new one. */
	readonly shown: readonly ShownState<View>[];
	/** The views mounted now, with the name of their binding. */
	readonly mounted: readonly { readonly view: View; readonly name: string }[];
	/** Forgets what was shown. */
	clear(): void;
}

/**
 * The reference view host: `mount(view, handle)` records the state of the
 * handle and subscribes to it, recording each new state in `shown` with the
 * view and the name of the binding; the unmount it returns unsubscribes and
 * takes the view out of `mounted`. It is what a controller is tested with,
 * and the smallest example of a view host.
 */
export function memoryViewHost<View = unknown>(): MemoryViewHost<View> {
	const shown: ShownState<View>[] = [];
	const mounted: { readonly view: View; readonly name: string }[] = [];
	return {
		shown,
		mounted,
		mount(view, handle) {
			const entry = { view, name: handle.name };
			mounted.push(entry);
			shown.push({ view, name: handle.name, state: handle.state() });
			const unsubscribe = handle.subscribe((state) => {
				shown.push({ view, name: handle.name, state });
			});
			let on = true;
			return () => {
				if (!on) return;
				on = false;
				unsubscribe();
				const index = mounted.indexOf(entry);
				if (index !== -1) mounted.splice(index, 1);
			};
		},
		clear() {
			shown.length = 0;
		},
	};
}
