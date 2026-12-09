import { ContractCallFailed, type Issue, isContract } from "@afora/core/client";
import { InvalidControllerDeclaration } from "./exceptions";
import type {
	AnyBindings,
	BindingHandle,
	BindingListener,
	BindingState,
	Controller,
	ControllerSettings,
	RoutedContract,
	ViewHost,
} from "./types";

type AnyState = BindingState<RoutedContract>;
type AnyListener = BindingListener<RoutedContract>;
type AnyCall = (input?: unknown, options?: unknown) => Promise<unknown>;

/** What the controller keeps for one binding. */
interface Slot {
	readonly name: string;
	readonly contract: RoutedContract;
	readonly view: unknown;
	readonly call: AnyCall;
	readonly listeners: Set<AnyListener>;
	state: AnyState;
	/** The number of the last call; an older call ending leaves the state alone. */
	latest: number;
}

const IDLE: AnyState = Object.freeze({ status: "idle" });
const PENDING: AnyState = Object.freeze({ status: "pending" });

const invalid = (reason: string): never => {
	throw new InvalidControllerDeclaration({
		source: "controllerOf",
		details: { reason },
	});
};

/** The issues `error` carries in `details.issues`, or none. */
function issuesOf(error: unknown): readonly Issue[] {
	const details = (error as { readonly details?: unknown } | null)?.details;
	const issues =
		typeof details === "object" && details !== null
			? (details as { readonly issues?: unknown }).issues
			: undefined;
	return Array.isArray(issues) ? Object.freeze([...issues]) : Object.freeze([]);
}

/** The `failure` state of `error`; a value that is not an exception becomes a `ContractCallFailed`. */
function failureOf(error: unknown, source: string): AnyState {
	const known =
		error instanceof Error && "layer" in error && "trace" in error
			? error
			: new ContractCallFailed({ source, details: {}, cause: error });
	return Object.freeze({
		status: "failure",
		error: known,
		issues: issuesOf(known),
	}) as AnyState;
}

/**
 * A controller of `bindings`: for each one, the state of its contract
 * (`idle`, `pending`, `success` with the response, `failure` with the
 * error), the call that moves it through `client`, and the listeners that
 * see it move. The controller never touches a view: `mount(host)` hands each
 * view and the handle of its binding to a {@link ViewHost}.
 *
 * - `call(name, input, { signal }?)` checks the input with the blueprint of
 *   the contract first: an invalid input goes straight to `failure` with its
 *   issues, and no request is made. Then it moves the state to `pending`,
 *   calls `client[name]`, and resolves with the state the call ends in; a
 *   failed call does not reject.
 * - `state(name)` is the current state; `subscribe(name, listener)` calls
 *   `listener` with each new state and returns the function that stops it.
 *   A listener that throws is reported to `onListenerError` and does not
 *   stop the others.
 *
 * It imports nothing from `@afora/core` beyond `@afora/core/client`.
 *
 * @throws {@link InvalidControllerDeclaration} when a binding holds no contract made by `contractOf`, or `client` has no function under the name of a binding. The members throw it for a name that is not a binding (`call` rejects with it).
 *
 * @example
 * ```ts
 * import { clientOf, contractOf, blueprintOf, fetchTransport } from "@afora/core/client";
 * import { controllerOf } from "@afora/mvc";
 *
 * const AddTodo = contractOf({
 * 	name: "AddTodo",
 * 	route: { method: "post", path: "/todos", status: 201 },
 * 	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
 * 	response: blueprintOf((ctx) => ({ id: ctx.string, title: ctx.text })),
 * });
 *
 * const controller = controllerOf({
 * 	client: clientOf({ AddTodo }, { transport: fetchTransport({ baseUrl: "/api" }) }),
 * 	bindings: { AddTodo: { contract: AddTodo, view: "add-todo-form" } },
 * });
 * controller.subscribe("AddTodo", (state) => console.log(state.status));
 * await controller.call("AddTodo", { title: "Buy milk" }); // pending, then success
 * ```
 */
export function controllerOf<const Bindings extends AnyBindings>(
	settings: ControllerSettings<NoInfer<Bindings>> & {
		readonly bindings: Bindings;
	},
): Controller<Bindings> {
	if (typeof settings !== "object" || settings === null) {
		invalid("Expected the settings of a controller: { client, bindings }.");
	}
	const { client, bindings, onListenerError } = settings;
	if (typeof bindings !== "object" || bindings === null) {
		invalid("Expected bindings: an object of { contract, view } by name.");
	}
	if (typeof client !== "object" || client === null) {
		invalid("Expected client: the functions clientOf made for the contracts.");
	}
	if (onListenerError !== undefined && typeof onListenerError !== "function") {
		invalid("Expected onListenerError to be a function.");
	}
	const report =
		onListenerError ??
		((error: unknown, name: string) =>
			console.error(`A listener of the binding ${name} threw:`, error));

	const slots = new Map<string, Slot>();
	for (const [name, binding] of Object.entries(bindings)) {
		const contract = (binding as { readonly contract?: unknown } | null)
			?.contract;
		if (!isContract(contract)) {
			invalid(
				`Expected the binding "${name}" to hold a contract made by contractOf.`,
			);
		}
		const call = (client as Readonly<Record<string, unknown>>)[name];
		if (typeof call !== "function") {
			invalid(
				`Expected client.${name} to be the call clientOf made for the contract ${(contract as RoutedContract).name}.`,
			);
		}
		slots.set(name, {
			name,
			contract: contract as RoutedContract,
			view: (binding as { readonly view: unknown }).view,
			call: call as AnyCall,
			listeners: new Set(),
			state: IDLE,
			latest: 0,
		});
	}

	const slotOf = (name: string): Slot => {
		const slot = slots.get(name);
		if (slot === undefined) {
			return invalid(`There is no binding named "${String(name)}".`);
		}
		return slot;
	};

	const show = (slot: Slot, state: AnyState): void => {
		slot.state = state;
		for (const listener of [...slot.listeners]) {
			// A listener removed by an earlier one is not called.
			if (!slot.listeners.has(listener)) continue;
			try {
				listener(state);
			} catch (error) {
				try {
					report(error, slot.name);
				} catch {
					// A report that throws is dropped: the controller goes on.
				}
			}
		}
	};

	const call = async (
		name: string,
		input?: unknown,
		options?: unknown,
	): Promise<AnyState> => {
		const slot = slotOf(name);
		const number = ++slot.latest;
		const settle = (state: AnyState): AnyState => {
			if (slot.latest === number) show(slot, state);
			return state;
		};
		try {
			slot.contract.blueprint.parse(input ?? {});
		} catch (error) {
			return settle(failureOf(error, slot.contract.name));
		}
		show(slot, PENDING);
		try {
			const value = await slot.call(input, options);
			return settle(Object.freeze({ status: "success", value }) as AnyState);
		} catch (error) {
			return settle(failureOf(error, slot.contract.name));
		}
	};

	const subscribe = (name: string, listener: AnyListener): (() => void) => {
		const slot = slotOf(name);
		if (typeof listener !== "function") {
			invalid(`Expected a function to listen to the binding "${name}".`);
		}
		// The same function subscribed twice is two subscriptions.
		const own: AnyListener = (state) => listener(state);
		slot.listeners.add(own);
		return () => {
			slot.listeners.delete(own);
		};
	};

	/** The handle of `slot`; `subscribe` replaces its subscribe when given. */
	const handleOf = (
		slot: Slot,
		listen: (listener: AnyListener) => () => void = (listener) =>
			subscribe(slot.name, listener),
	): BindingHandle<RoutedContract> =>
		Object.freeze({
			name: slot.name,
			state: () => slot.state,
			call: (input?: unknown, options?: unknown) =>
				call(slot.name, input, options),
			subscribe: listen,
		}) as BindingHandle<RoutedContract>;

	const mount = (host: ViewHost<unknown>): (() => void) => {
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
			for (const slot of slots.values()) {
				// Each listener added through the handle is removed at unmount; after
				// it, the handle adds none.
				const handle = handleOf(slot, (listener) => {
					if (!mounted) return () => {};
					const stop = subscribe(slot.name, listener);
					stops.add(stop);
					return () => {
						stops.delete(stop);
						stop();
					};
				});
				const off = host.mount(slot.view, handle);
				if (typeof off !== "function") {
					invalid(
						`Expected the view host to return the unmount function of the view of "${slot.name}".`,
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
	};

	const controller = {
		call,
		state: (name: string) => slotOf(name).state,
		subscribe,
		handle: (name: string) => handleOf(slotOf(name)),
		mount,
	};
	return Object.freeze(controller) as unknown as Controller<Bindings>;
}
