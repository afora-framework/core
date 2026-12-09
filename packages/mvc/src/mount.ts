import { InvalidControllerDeclaration } from "./exceptions";
import type {
	AnyBindings,
	BindingHandle,
	BindingListener,
	Controller,
	RoutedContract,
	ViewHost,
	ViewOfBindings,
} from "./types";

const invalid = (reason: string): never => {
	throw new InvalidControllerDeclaration({
		source: "mount",
		details: { reason },
	});
};

/**
 * Mounts the view of each binding of `controller` on `host`, with the handle
 * of its binding, and returns the function that unmounts them all. That
 * function calls the unmount of each view, then removes every listener added
 * through the handles it gave, whether or not the view host removed it;
 * after it, those handles add none. It can be called more than once.
 *
 * @throws {@link InvalidControllerDeclaration} when `host` has no `mount`, or its `mount` does not give back a function; the views mounted before are unmounted.
 *
 * @example
 * ```ts
 * import { mount } from "@afora/mvc/experimental";
 * import { memoryViewHost } from "@afora/mvc/testing";
 *
 * const host = memoryViewHost<string>();
 * const unmount = mount(controller, host);
 * // ...
 * unmount();
 * ```
 */
export function mount<Bindings extends AnyBindings>(
	controller: Controller<Bindings>,
	host: ViewHost<ViewOfBindings<Bindings>>,
): () => void {
	if (
		typeof host !== "object" ||
		host === null ||
		typeof host.mount !== "function"
	) {
		invalid("Expected a view host with mount(view, handle).");
	}
	const stops = new Set<() => void>();
	const unmounts: (() => void)[] = [];
	let mounted = true;
	const unmount = (): void => {
		if (!mounted) return;
		mounted = false;
		let failed: { readonly error: unknown } | undefined;
		for (const off of unmounts.reverse()) {
			try {
				off();
			} catch (error) {
				failed ??= { error };
			}
		}
		for (const stop of [...stops]) stop();
		stops.clear();
		if (failed !== undefined) throw failed.error;
	};
	try {
		for (const { name, view } of controller.views) {
			const own = controller.handle(name) as BindingHandle<RoutedContract>;
			// Each listener added through the handle is removed at unmount; after
			// it, the handle adds none.
			const handle: BindingHandle<RoutedContract> = Object.freeze({
				name: own.name,
				state: () => own.state(),
				call: (...args: Parameters<typeof own.call>) => own.call(...args),
				subscribe: (listener: BindingListener<RoutedContract>) => {
					if (!mounted) return () => {};
					const stop = own.subscribe(listener);
					stops.add(stop);
					return () => {
						stops.delete(stop);
						stop();
					};
				},
			});
			const off = host.mount(view, handle);
			if (typeof off !== "function") {
				invalid(
					`Expected the view host to return the unmount function of the view of "${name}".`,
				);
			}
			unmounts.push(off);
		}
	} catch (error) {
		try {
			unmount();
		} catch {
			// The error of the mount is the one that matters.
		}
		throw error;
	}
	return unmount;
}
