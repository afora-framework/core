# @afora/mvc

Binds the use-case contracts of an [`@afora/core`](../../README.md) application to views. A controller holds the state of each call, typed from its contract (`idle`, `pending`, `success`, `failure`), and calls it through the client of [`clientOf`](../../docs/use-cases.md#calling-a-contract). A view host puts each view on screen with the handle of its binding. The controller never touches a view, and the package names no view library. The whole guide is in [Views over contracts](../../docs/views.md).

```bash
bun add @afora/core @afora/mvc
# or: npm install @afora/core @afora/mvc
```

`@afora/core` is a peer dependency. `@afora/mvc` imports only `@afora/core/client`, so a browser bundle takes the contracts, the client and the controller, and no module only a server runs. It runs on Bun, Node >= 22, browsers and Workers.

## Example

<!-- docs:code context
import { blueprintOf, contractOf, ExceptionLayers, exceptionOf } from "@afora/core/client";

const TodoNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TodoNotFound",
	message: "There is no such todo.",
});
const Todo = blueprintOf((ctx) => ({ id: ctx.string, title: ctx.text }));
const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
	response: blueprintOf(() => ({ todo: Todo })),
});
const GetTodo = contractOf({
	name: "GetTodo",
	route: { method: "get", path: "/todos/{id}" },
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf(() => ({ todo: Todo })),
	errors: [TodoNotFound],
});
-->
```ts
import { clientOf, fetchTransport } from "@afora/core/client";
import { controllerOf } from "@afora/mvc";

const client = clientOf(
	{ AddTodo, GetTodo },
	{ transport: fetchTransport({ baseUrl: "/api" }) },
);

export const todos = controllerOf({
	client,
	bindings: {
		AddTodo: { contract: AddTodo, view: "add-todo-form" },
		GetTodo: { contract: GetTodo, view: "todo-page" },
	},
});

todos.subscribe("GetTodo", (state) => {
	if (state.status === "success") console.log(state.value.todo.title);
	if (state.status === "failure") console.log(state.error.name, state.issues);
});

await todos.call("AddTodo", { title: "Buy milk" }); // pending, then success
await todos.call("AddTodo", { title: 42 } as never); // failure with the issues; no request
```

## API

- **`controllerOf({ client, bindings, onListenerError? })`** (stable): `bindings` maps a name to `{ contract, view }`, and `client` is a client made by `clientOf` with a function under each of those names. The types refuse a client without one, and at run time `InvalidControllerDeclaration` does. The controller has:
  - `call(name, input, { signal }?)`: the state goes to `pending`, then to `success` with the checked response or `failure`, and the promise resolves with that state; it never rejects. The input is checked with the blueprint of the contract first: an invalid input is a `failure` with its `issues`, and no request is made. `signal` reaches the transport. When a later call of the same binding starts before an earlier one ends, the state stays with the later one.
  - `state(name)`: the current state, a `BindingState` of the contract.
  - `subscribe(name, listener)`: calls `listener` with each new state and returns the function that stops it. A listener that throws is reported to `onListenerError` (`console.error` by default) and stops neither the others nor the call.
  - `handle(name)`: the `BindingHandle` of one binding, `{ name, state, call, subscribe }`, as a view sees it.
  - `mount(host)`: mounts the view of each binding on a `ViewHost` with its handle, and returns the function that unmounts them all. After it, no listener added through those handles is left, whether or not the host removed it.
- **`BindingState<C>`**: `{ status: "idle" }`, `{ status: "pending" }`, `{ status: "success", value }`, where `value` is what the client call resolves with (`ContractResponse<C>` without the keys the route sends as cookies, `undefined` for a `204` route), and `{ status: "failure", error, issues }`. `error` is an instance of a class of the contract `errors`, a `ContractCallFailed` or an `InvalidBlueprintValue`. `issues` are the ones the error carries in `details.issues`, empty when it carries none.
- **`ViewHost`** (`@afora/mvc/experimental`): what a view library implements, `mount(view, handle)`, which returns `unmount`. It stays experimental until one view host outside this repository passes the contract test below.
- **`memoryViewHost()`** (`@afora/mvc/testing`): the reference view host. It records every state it is shown in `shown` (`{ view, name, state }`, the state at mount and then each new one), and the views mounted now in `mounted`.
- **`viewHostContract({ describe, it, expect }, () => host, { view? })`** (`@afora/mvc/testing`): the contract test of a view host. It checks that the host subscribes, that each of its listeners is given `pending` and then `success` or `failure`, in order, that its unmount removes every listener and can be called twice, that no state reaches it after unmount, and that a listener that throws breaks neither the controller nor the host.

## A view host

A view host is a few lines over a view library. This one shows the status of each binding in a view that prints a line of text:

```ts
import type { ViewHost } from "@afora/mvc/experimental";

/** A view: anything that shows a line of text. */
export interface TextView {
	show(text: string): void;
}

export const textViewHost: ViewHost<TextView> = {
	mount(view, handle) {
		view.show(`${handle.name}: ${handle.state().status}`);
		return handle.subscribe((state) =>
			view.show(`${handle.name}: ${state.status}`),
		);
	},
};
```

And its contract test:

<!-- docs:code context
import type { ViewHost } from "@afora/mvc/experimental";
interface TextView { show(text: string): void }
declare const textViewHost: ViewHost<TextView>;
-->
```ts
import { describe, expect, it } from "bun:test";
import { viewHostContract } from "@afora/mvc/testing";

viewHostContract({ describe, it, expect }, () => textViewHost, {
	view: () => ({ show: () => {} }),
});
```

## Tests

```bash
bun run test:mvc  # from the repository root
```

The tests drive a controller over `handlerTransport` and an application served by [`@afora/hono`](../hono/README.md), through `idle`, `pending`, `success` and `failure` with a declared error, check that an invalid input makes no request, run `viewHostContract` against `memoryViewHost`, and check that the sources import nothing from `@afora/core` beyond `@afora/core/client`.
