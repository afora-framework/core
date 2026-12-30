# Views over contracts

A frontend that calls an afora application does the same few things for each use case: it makes the call, shows that it is pending, then shows the response or the error. [`@afora/mvc`](../packages/mvc/README.md) does that once, from the use-case contract, and leaves the screen to your view library. A **controller** holds the state of each binding, typed from its contract. A **view host** puts each view on screen with the handle of its binding. The controller never touches a view.

These views are screens. What a response shows of an entity, declared with `viewOf` or in the `views` of `afora.json`, is [a view as the response](use-cases.md#a-view-as-the-response).

The package sits outside `@afora/core` and imports only `@afora/core/client`, so a browser bundle takes the contracts, the client and the controller, and no module only a server runs.

```bash
bun add @afora/core @afora/mvc
```

## The controller

`controllerOf({ client, bindings })` takes a client made by [`clientOf`](use-cases.md#calling-a-contract) and the bindings, by name. A binding holds a use-case contract and the view that shows it. The client must have a function under the name of each binding, and the types check that it calls the contract of that binding.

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

const todos = controllerOf({
	client,
	bindings: {
		AddTodo: { contract: AddTodo, view: "add-todo-form" },
		GetTodo: { contract: GetTodo, view: "todo-page" },
	},
});

const state = await todos.call("GetTodo", { id: "t1" });
if (state.status === "success") console.log(state.value.todo.title);
if (state.status === "failure" && state.error instanceof TodoNotFound) {
	console.log("not found");
}
```

Each binding has one state, a `BindingState` of its contract:

| `status`    | Holds             | When                                                                                   |
| ----------- | ----------------- | -------------------------------------------------------------------------------------- |
| `"idle"`    | nothing           | No call yet.                                                                           |
| `"pending"` | nothing           | A call the blueprint accepted is on its way.                                           |
| `"success"` | `value`           | The last call resolved. `value` is what the client call resolves with.                 |
| `"failure"` | `error`, `issues` | The last call failed. `issues` are the ones the error carries, empty when it has none. |

- **`issues`** are `BindingIssue`s: `code`, `path`, `message`, and `source` when the client knows it. They can come from a server, so only the items with that shape are kept.

- **`value`** is the response of the contract, checked by its blueprint: `ContractResponse<C>` without the keys the route sends as cookies, and `undefined` for a `204` route, as [`clientOf`](use-cases.md#calling-a-contract) gives it.
- **`error`** is an instance of a class of the contract `errors` (`instanceof` holds), a `ContractCallFailed` for any other answer or a transport that failed, or an `InvalidBlueprintValue` for an input or a response that does not fit its blueprint. The `errors` of a contract are not kept in its type, so `error` is typed as an exception of any of these classes; narrow it with `instanceof`.

The controller has five members:

- **`call(name, input, { signal }?)`** checks the input with the blueprint of the contract first: an input the blueprint refuses goes straight to `failure` with its `issues`, without `pending`, and no request is made. Any other input moves the state to `pending`, then to `success` or `failure`. That includes a value the client refuses itself before any request, such as a path value of `""`, `"."` or `".."`: it goes `pending`, then `failure` with `InvalidBlueprintValue`. The call resolves with the state it ends in: a failed call does not reject. `signal` reaches the transport, and an aborted call is a `failure` with `ContractCallFailed`. When a later call of the same binding starts before an earlier one ends, the state stays with the later one, and `pending` is given once; the earlier call still resolves with its own state.
- **`state(name)`** is the current state.
- **`subscribe(name, listener)`** calls `listener` with each new state and returns the function that stops it. A listener that throws is reported to `onListenerError(error, name)`, `console.error` by default, and stops neither the other listeners nor the call.
- **`handle(name)`** is one binding as a view sees it: `{ name, state, call, subscribe }`, a `BindingHandle`.
- **`views`** is the view of each binding with its name, `{ name, view }[]`, read-only. It is what `mount` reads.

`controllerOf` throws `InvalidControllerDeclaration` (layer `interface`) when a binding holds no contract made by `contractOf`, or when the client has no function under the name of a binding. The members throw it too for a name that is not a binding (`call` rejects with it), and `mount(controller, host)` for a view host whose `mount` does not return a function. The types refuse an unknown name before it runs.

## The view host

A view host is what a view library implements: `mount(view, handle)` puts `view` on screen with the handle of its binding and returns the function that takes it off. `mount(controller, host)`, from `@afora/mvc/experimental`, calls it once per binding.

```ts
import type { ViewHost } from "@afora/mvc/experimental";

/** A view: anything that shows a line of text. */
interface TextView {
	show(text: string): void;
}

const textViewHost: ViewHost<TextView> = {
	mount(view, handle) {
		view.show(`${handle.name}: ${handle.state().status}`);
		return handle.subscribe((state) =>
			view.show(`${handle.name}: ${state.status}`),
		);
	},
};
```

The unmount that `mount(controller, host)` returns calls the unmount of each view, then removes every listener added through the handles it gave, whether or not the view host removed it. After it, those handles add no listener, and calling it again does nothing.

`ViewHost` and `mount` are in `@afora/mvc/experimental`, outside the compatibility policy (see [API tiers](api-tiers.md)), so the stable controller names no experimental type. They may change in any release until they are promoted, together: once one view host outside this repository passes the contract test below.

## A view of an aggregate

A response [view](use-cases.md#a-view-as-the-response) can show the sums of the children of an entity. A view reads nothing: the read asks for them with `give` of an [include](repositories.md#include), and the view is over a blueprint of what that read gives.

```ts
import { blueprintOf, entityOf, repositoryOf, viewOf } from "@afora/core";

class Order extends entityOf(blueprintOf((ctx) => ({ title: ctx.string }))) {}
class Line extends entityOf(
	blueprintOf((ctx) => ({ orderId: ctx.string, price: ctx.integer })),
) {}
const Orders = repositoryOf({ entity: Order, actions: ["create", "findById"] });
const Lines = repositoryOf({
	entity: Line,
	actions: ["create", "aggregate"],
	parents: { orderId: { repository: Orders, onDelete: "cascade" } },
});

const Totals = blueprintOf((ctx) => ({
	total: ctx.optional.integer, // absent for an order with no line
	n: ctx.integer,
}));
const OrderView = viewOf(
	blueprintOf(() => ({ entity: Order, lines: Totals })),
	{ title: "$.entity.title", total: "$.lines.total", lines: "$.lines.n" },
);

const { id } = await Orders.create({ title: "March" });
await Lines.create({ orderId: id, price: 30 });
const found = await Orders.findById(id, {
	include: {
		lines: { repository: Lines, give: { total: { sum: "price" }, n: "count" } },
	},
});
if (found) OrderView.present(found); // { title: "March", total: 30, lines: 1 }
```

A sensitive key of `Order` stays masked. In `afora.json` it is a blueprint, a view `of` it, and the `give` of the include of a `find` step.

## Testing

`@afora/mvc/testing` has two things:

- **`memoryViewHost()`**, the reference view host. It records every state it is shown in `shown`, as `{ view, name, state }`: the state at mount, then each new one. It keeps the views mounted now in `mounted`, and `clear()` forgets what was shown. Test a controller with it, or read it as the smallest view host there is.
- **`viewHostContract({ describe, it, expect }, () => host, { view? })`**, the contract test every view host should pass, in the style of [`providerContract`](repositories.md#testing-a-provider). `bun:test`, vitest and jest fit the runner. `view` makes the views it mounts, `"view"` by default. Its cases check that the view host subscribes to the handle it is given, and that each of its listeners is given `pending` and then `success` or `failure`, in order. The order must hold when a listener calls again while a state is being given. They check that its unmount removes every listener it added and can be called twice, that no state reaches it after unmount, also when it unmounts while a call is pending, and that two views on one view host unmount apart. A listener that throws, one the view host added or another, must break neither the controller nor the view host.

<!-- docs:code context
import type { ViewHost } from "@afora/mvc/experimental";
interface TextView { show(text: string): void }
declare const textViewHost: ViewHost<TextView>;
-->
```ts
import { describe, expect, it } from "bun:test";
import { memoryViewHost, viewHostContract } from "@afora/mvc/testing";

viewHostContract({ describe, it, expect }, () => memoryViewHost());
viewHostContract({ describe, it, expect }, () => textViewHost, {
	view: () => ({ show: () => {} }),
});
```

In this repository, `bun run test:mvc` drives a controller over `handlerTransport` and an application served by [`@afora/hono`](../packages/hono/README.md). It goes through `idle`, `pending` and `success`, and through `failure` with a declared error, checks that an invalid input makes no request, and runs `viewHostContract` against `memoryViewHost`.
