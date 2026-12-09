import type {
	AnyContract,
	ClientOf,
	ContractCallFailed,
	InvalidBlueprintValue,
} from "@afora/core/client";

/** A contract a client can call: one with a `route` and its `path`. */
export type RoutedContract = AnyContract & {
	readonly route: { readonly path: string };
};

/** The function `clientOf` makes for `Contract`. */
type CallOf<Contract extends RoutedContract> = ClientOf<{
	readonly call: Contract;
}>["call"];

/**
 * What a successful call of `Contract` gives: what its client call resolves
 * with, which is `ContractResponse<Contract>` without the keys the route
 * sends as cookies, and `undefined` for a `204` route.
 */
export type BindingResponse<Contract extends RoutedContract> = Awaited<
	ReturnType<CallOf<Contract>>
>;

/**
 * What a failed call of `Contract` holds: an instance of one of the classes
 * of its `errors`, `ContractCallFailed` (the server gave another answer, or
 * the transport failed), or `InvalidBlueprintValue` (the input, or the
 * response, does not fit its blueprint).
 */
export type BindingError<Contract extends RoutedContract> = InstanceType<
	| Contract["errors"][number]
	| typeof ContractCallFailed
	| typeof InvalidBlueprintValue
>;

/**
 * One issue of a failure: where (`path`), what (`code`) and why
 * (`message`), and who rejected it (`source`) when the client knows. An
 * `Issue` of a blueprint fits it; the issues a server sent are checked to
 * have this shape, and the items that do not are left out.
 */
export interface BindingIssue {
	readonly code: string;
	readonly path: readonly (string | number)[];
	readonly message: string;
	readonly source?: string;
}

/**
 * The state of one binding, typed from its contract:
 *
 * - `idle`: no call yet;
 * - `pending`: a call with a valid input is on its way;
 * - `success`: the last call resolved, with its checked `value`;
 * - `failure`: the last call failed, with its `error` and the `issues` it
 *   carries (empty when it carries none).
 */
export type BindingState<Contract extends RoutedContract> =
	| { readonly status: "idle" }
	| { readonly status: "pending" }
	| { readonly status: "success"; readonly value: BindingResponse<Contract> }
	| {
			readonly status: "failure";
			readonly error: BindingError<Contract>;
			readonly issues: readonly BindingIssue[];
	  };

/** What a listener of a binding is given: each new state. */
export type BindingListener<Contract extends RoutedContract> = (
	state: BindingState<Contract>,
) => void;

/**
 * The arguments of a call of `Contract`: its input, optional when no key of
 * it is required, and `{ signal }`, which aborts the call.
 */
export type BindingCallArgs<Contract extends RoutedContract> = Parameters<
	CallOf<Contract>
>;

/** A contract and the view that shows it: what one binding holds. */
export interface Binding<Contract extends RoutedContract, View = unknown> {
	readonly contract: Contract;
	readonly view: View;
}

/** The bindings of a controller, by name. */
export type AnyBindings = Readonly<
	Record<string, Binding<RoutedContract, unknown>>
>;

/** The contract of the binding `Name` of `Bindings`. */
export type ContractOfBinding<
	Bindings extends AnyBindings,
	Name extends keyof Bindings,
> = Bindings[Name]["contract"];

/** The views of `Bindings`, as a union. */
export type ViewOfBindings<Bindings extends AnyBindings> =
	Bindings[keyof Bindings]["view"];

/**
 * The client a controller of `Bindings` takes: for each binding, the
 * function `clientOf` makes for its contract, under the same name.
 */
export type ClientOfBindings<Bindings extends AnyBindings> = {
	readonly [Name in keyof Bindings]: CallOf<Bindings[Name]["contract"]>;
};

/**
 * One binding as a view sees it: its `name`, its current `state()`, `call`
 * and `subscribe`. A view host is given one per view it mounts.
 */
export interface BindingHandle<
	Contract extends RoutedContract = RoutedContract,
> {
	/** The name of the binding. */
	readonly name: string;
	/** The current state. */
	state(): BindingState<Contract>;
	/** Calls the contract; resolves with the state the call ends in, and does not reject when the call fails. */
	call(...args: BindingCallArgs<Contract>): Promise<BindingState<Contract>>;
	/** Calls `listener` with each new state; returns the function that stops it. */
	subscribe(listener: BindingListener<Contract>): () => void;
}

/**
 * What a view library implements to show the bindings of a controller:
 * `mount(view, handle)` puts `view` on screen with the `handle` of its
 * binding and returns the function that takes it off (`unmount`).
 */
export interface ViewHost<View = unknown> {
	// A property, not a method, so that the type of `view` is checked both ways.
	readonly mount: (view: View, handle: BindingHandle) => () => void;
}

/** What {@link controllerOf} takes. */
export interface ControllerSettings<Bindings extends AnyBindings> {
	/**
	 * The client of the contracts, made by `clientOf`: one function per
	 * binding, under the name of the binding.
	 */
	readonly client: ClientOfBindings<Bindings>;
	/** Each binding by name: the contract it calls and the view that shows it. */
	readonly bindings: Bindings;
	/**
	 * Called when a listener throws, with the error and the name of the
	 * binding; the other listeners still run. `console.error` by default.
	 */
	readonly onListenerError?: (error: unknown, name: string) => void;
}

/**
 * A controller made by {@link controllerOf}: the state of each binding, the
 * call that moves it, and the listeners that see it move.
 */
export interface Controller<Bindings extends AnyBindings> {
	/**
	 * Calls the contract of `name`: the state goes to `pending`, then to
	 * `success` or `failure`, and the promise resolves with that state; a
	 * failed call does not reject. An input that does not fit the blueprint
	 * of the contract goes straight to `failure`, with its issues, and no
	 * request is made; a value the client refuses itself (a path value of
	 * `""`, `"."` or `".."`) goes to `pending`, then to `failure`. When a later
	 * call of the same binding starts before an earlier one ends, the state
	 * stays with the later one, and `pending` is not given twice.
	 */
	call<Name extends keyof Bindings & string>(
		name: Name,
		...args: BindingCallArgs<ContractOfBinding<Bindings, Name>>
	): Promise<BindingState<ContractOfBinding<Bindings, Name>>>;
	/** The current state of `name`. */
	state<Name extends keyof Bindings & string>(
		name: Name,
	): BindingState<ContractOfBinding<Bindings, Name>>;
	/**
	 * Calls `listener` with each new state of `name`; returns the function
	 * that stops it. Every listener is given every state in order, even when
	 * a listener calls again while a state is being given. A listener that
	 * throws is reported to `onListenerError` and stops neither the others
	 * nor the call.
	 */
	subscribe<Name extends keyof Bindings & string>(
		name: Name,
		listener: BindingListener<ContractOfBinding<Bindings, Name>>,
	): () => void;
	/** The handle of `name`: its state, call and subscribe, as a view sees them. */
	handle<Name extends keyof Bindings & string>(
		name: Name,
	): BindingHandle<ContractOfBinding<Bindings, Name>>;
	/** The view of each binding, with its name, in the order of `bindings`. */
	readonly views: readonly {
		readonly name: keyof Bindings & string;
		readonly view: ViewOfBindings<Bindings>;
	}[];
}
