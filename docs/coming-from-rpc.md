# Coming from tRPC or oRPC

If you build with tRPC or oRPC, you already work the way afora's client side asks: one declaration of an operation, its input validated by a schema, and a typed call on the other end. This page shows one operation three ways, what moves where, what each of them does well that afora does not, and what you can keep.

The tRPC code was written against `@trpc/server` and `@trpc/client` 11.28.0, the oRPC code against `@orpc/server`, `@orpc/client` and `@orpc/contract` 1.17.3. The versions are pinned in [`examples/interop/package.json`](../examples/interop/package.json), and every block below is in a file of [`examples/interop/guides`](../examples/interop/guides) that `bun run test:interop` type-checks and runs. About tRPC and oRPC the page claims only what their documentation says, and names the page.

## The same operation three ways

Adding a todo with a unique slug, and calling it from a typed client. The domain is the same entity on every side: a `Todo` with a unique `slug`.

**tRPC**: a router, and a client typed by the router. This is the router after the domain moved to afora: the procedure calls the use case, and the middleware at the top gives an exception the `TRPCError` code of the status afora gives it, reading the exceptions the procedure declares from its `meta` (see [What you can keep](#what-you-can-keep)). A router that holds the handler itself differs only in the body of the mutation.

<!-- docs:code tested: examples/interop/guides/trpc.ts -->
```ts
import { statusOf } from "@afora/core/adapters";
import { initTRPC, TRPCError } from "@trpc/server";
import { AddTodo } from "./todos";
import { AddTodo as AddTodoContract } from "./todos.contract";

// Each procedure names the exceptions it declares, as its meta.
type Declared = NonNullable<Parameters<typeof statusOf>[1]>["errors"];
export const t = initTRPC.meta<{ errors?: Declared }>().create();

// A status for an exception by name, as the `statuses` of an output.
const statuses = { TodoAlreadyExists: 409 };

// An exception crosses tRPC with the status afora gives it.
const codeByStatus = {
	400: "BAD_REQUEST",
	401: "UNAUTHORIZED",
	403: "FORBIDDEN",
	404: "NOT_FOUND",
	409: "CONFLICT",
	422: "UNPROCESSABLE_CONTENT",
} as const;

const withStatus = t.middleware(async ({ meta, next }) => {
	const result = await next();
	if (result.ok) return result;
	const status = statusOf(
		result.error.cause,
		{ errors: meta?.errors ?? [] },
		statuses,
	);
	const code = codeByStatus[status as keyof typeof codeByStatus];
	if (!code) return result;
	throw new TRPCError({
		code,
		message: (result.error.cause as Error).message,
		cause: result.error.cause,
	});
});

export const procedure = t.procedure.use(withStatus);

export const router = t.router({
	addTodo: procedure
		.meta({ errors: AddTodoContract.errors })
		.input(AddTodoContract.blueprint) // the blueprint is a Standard Schema
		.mutation(({ input }) => AddTodo.run(input)), // the domain is the use case
});

export type Router = typeof router;
```

<!-- docs:code tested: examples/interop/guides/trpc-client.ts -->
```ts
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import type { Router } from "./trpc";

export const client = createTRPCClient<Router>({
	links: [httpBatchLink({ url: "https://api.example.com/trpc" })],
});

// const { todo } = await client.addTodo.mutate({ title: "Buy milk", slug: "buy-milk" });
```

**oRPC**: a contract with its input and output, an implementation of it, and a client typed by the contract.

<!-- docs:code tested: examples/interop/guides/orpc.ts -->
```ts
import { oc } from "@orpc/contract";
import { createRouterClient, implement, os } from "@orpc/server";
import { AddTodo } from "./todos";
import { AddTodo as AddTodoContract } from "./todos.contract";

// An afora blueprint as the schema of an oRPC procedure: both are Standard Schema.
export const addTodo = os
	.input(AddTodoContract.blueprint)
	.handler(({ input }) => AddTodo.run(input));

// oRPC, contract first: the same schemas in an oRPC contract.
export const contract = {
	addTodo: oc.input(AddTodoContract.blueprint).output(AddTodoContract.response),
};

export const implemented = implement(contract).router({
	addTodo: implement(contract).addTodo.handler(({ input }) =>
		AddTodo.run(input),
	),
});

export const client = createRouterClient(implemented);
```

<!-- docs:code tested: examples/interop/guides/orpc-client.ts -->
```ts
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { contract } from "./orpc";

export const client: ContractRouterClient<typeof contract> = createORPCClient(
	new RPCLink({ url: "https://api.example.com/rpc" }),
);

// const { todo } = await client.addTodo({ title: "Buy milk", slug: "buy-milk" });
```

**afora**: the contract, which a client can import without the server code; the entity; the implementation and the output that serves it with `@afora/hono`; and the client, from `@afora/core/client`.

<!-- docs:code tested: examples/interop/guides/todos.contract.ts -->
```ts
// todos.contract.ts: imported by the server and by the client
import {
	blueprintOf,
	contractOf,
	ExceptionLayers,
	exceptionOf,
	recordJsonOf,
} from "@afora/core";
import { Todo } from "./todo";

const TodoJson = recordJsonOf(Todo);

export const TodoAlreadyExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TodoAlreadyExists",
	message: "A todo with this slug exists.",
});

export const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	response: blueprintOf(() => ({ todo: TodoJson })),
	errors: [TodoAlreadyExists], // what a caller should expect
});
```

<!-- docs:code tested: examples/interop/guides/todo.ts -->
```ts
// todo.ts: the entity, which holds no repository
import { blueprintOf, entityOf } from "@afora/core";

export class Todo extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	{ unique: ["slug"] },
) {}
```

<!-- docs:code tested: examples/interop/guides/todos.ts -->
```ts
// todos.ts: the server only
import {
	commandOf,
	implementationOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { Todo } from "./todo";
import {
	AddTodo as AddTodoContract,
	TodoAlreadyExists,
} from "./todos.contract";

export const Todos = repositoryOf({
	entity: Todo,
	actions: ["findBySlug", "create"],
	provider: inMemoryProvider(),
});

export class AddTodo extends implementationOf(AddTodoContract, {
	dependencies: { Todos },
}) {
	override async execute() {
		if (await this.dependencies.Todos.findBySlug(this.input.slug)) {
			throw new TodoAlreadyExists({ source: "AddTodo" });
		}
		const todo = await this.dependencies.Todos.create(new Todo(this.input));
		return { todo: todo.toJSON() };
	}
}

export const Api = outputOf({
	name: "Api",
	commands: [commandOf({ name: "Todos", useCases: { addTodo: AddTodo } })],
	statuses: { TodoAlreadyExists: 409 },
	pipe: [hono()],
});
```

<!-- docs:code tested: examples/interop/guides/afora-client.ts -->
```ts
import { clientOf, fetchTransport } from "@afora/core/client";
import { AddTodo } from "./todos.contract";

export const api = clientOf(
	{ AddTodo },
	{ transport: fetchTransport({ baseUrl: "https://api.example.com" }) },
);

// const { todo } = await api.AddTodo({ title: "Buy milk", slug: "buy-milk" });
```

In the tRPC and oRPC versions the procedure holds the handler. In afora it is the use case (`implementationOf`) that holds it, and the contract is the part a client imports ([Contracts](use-cases.md#contracts)). The client checks the input with the same blueprint before it sends anything, and parses the response with the response blueprint ([Calling a contract](use-cases.md#calling-a-contract)).

## What moves where

| With tRPC or oRPC                                                 | With afora                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A procedure                                                       | A **use case**: `execute` with typed input, context and dependencies, runnable with no server ([Use cases](use-cases.md#run-and-replace)).                                                                                                                      |
| The input validator (`.input(schema)`)                            | The **blueprint** of the use case. The same object validates on the client through `@afora/core/client` ([Contracts](use-cases.md#contracts)).                                                                                                                  |
| A router                                                          | A **command** and an **output**: the command groups use cases, the output serves them ([Commands](commands.md), [Outputs](outputs.md)).                                                                                                                         |
| The router type the client imports (tRPC), or the contract (oRPC) | `contractOf`, whose types `ContractInput` and `ContractResponse` the client reads ([Contracts](use-cases.md#contracts)).                                                                                                                                        |
| The middleware that builds the context                            | The authenticator of the sink and the `context` of the use case. Who may call is `access` on the use case ([Auth](auth.md)).                                                                                                                                    |
| `TRPCError` codes, and the errors of oRPC                         | An exception with a layer, mapped to a status and answered as an RFC 9457 `application/problem+json`. `clientOf` raises an error the contract declares again as its class ([Exceptions](exceptions.md), [Calling a contract](use-cases.md#calling-a-contract)). |
| OpenAPI                                                           | The `docs` option of the sink, built from the same declarations ([OpenAPI](openapi.md)).                                                                                                                                                                        |

## What tRPC does well

- **Types flow from the server to the client with no code generation.** tRPC says it lets you build and consume typesafe APIs "without schemas or code generation", with static typesafety and autocompletion on the client for inputs, outputs and errors ([trpc.io/docs](https://trpc.io/docs)). There is no schema file and no step to run. For a TypeScript codebase whose server serves its own front end, that is most of what you need.
- **A client for the front end you use.** It has an integration with TanStack React Query ([setup](https://trpc.io/docs/client/tanstack-react-query/setup)), a Next.js integration and a vanilla client that works anywhere JavaScript runs ([documentation](https://trpc.io/docs)), and adapters for many server frameworks ([adapters](https://trpc.io/docs/server/adapters)). afora has no TanStack Query integration of its own: [`@afora/mvc`](views.md) shows each call of a contract in a view.
- **Errors with a status.** Each `TRPCError` code maps to an HTTP status, and a thrown error that is not a `TRPCError` becomes `INTERNAL_SERVER_ERROR`, keeping its message ([error handling](https://trpc.io/docs/server/error-handling)).

## What oRPC does well

- **Contract first.** An oRPC contract describes "input, output, errors, and metadata without business logic", with the schemas of any Standard Schema library ([define a contract](https://orpc.dev/docs/contract-first/define-contract)). It is the closest thing to `contractOf`: both are the part a client imports, and the implementation is written against it.
- **OpenAPI built in.** The same procedures can serve a REST API with a generated OpenAPI document, through `@orpc/openapi` ([OpenAPI](https://orpc.dev/docs/openapi/getting-started)).
- **Typesafe errors.** A contract declares its errors, which stay typed on the client ([error handling](https://orpc.dev/docs/error-handling)).
- **Standard Schema.** Zod, Valibot, ArkType or any Standard Schema library ([integration](https://orpc.dev/docs/integrations/standard-schema)).

## What afora is beside them

afora does not try to be a better RPC layer. What it adds sits under the procedure: entities, repositories with unique keys, masking of sensitive values at any depth, undeclared keys rejected, exceptions with layers. The same use case is also served over REST, as MCP tools and over a WebSocket, and the application can be written as an `afora.json` that an agent edits ([afora.json](afora-json.md)).

What it lacks against them:

- **A smaller ecosystem.** There is no TanStack Query integration, and few packages outside [its own](README.md#packages).
- **No track record.** 27.0.0 is its first stable release, in December 2026 ([FAQ](faq.md#choosing-afora)).
- **A bigger bundle.** Validating one object with a blueprint bundles to about 54 kB gzipped, where Zod 4 takes 25 kB ([Performance](performance.md)), which matters in a browser. `@afora/core/client`, the entry for interfaces, is not smaller today.

**When to stay.** If your server only serves your own TypeScript front end and holds little domain logic, tRPC or oRPC is the smaller choice, and the types you get are already end to end.

## What you can keep

You can move the domain and keep the router. Each of these is tested in [`examples/interop/guides`](../examples/interop/guides).

**tRPC with an afora input.** A blueprint, or a record class, is a [Standard Schema](standard-schema.md), so `t.procedure.input(...)` takes it: an invalid input is a `BAD_REQUEST` with the issues as its cause ([Standard Schema](standard-schema.md)).

**A procedure that calls a use case.** `UseCase.run(input, { context })` builds and executes it, and `app.run` does the same on an application ([Run and replace](use-cases.md#run-and-replace)). The `AddTodo.run(input)` in the router above is that. A use case that declares a `context` takes it in the options of `run`.

**A declared exception that crosses tRPC with its status.** tRPC turns what it does not know into `INTERNAL_SERVER_ERROR`, so the router above has a middleware that asks `statusOf` for the status of the error and throws a `TRPCError` with the matching code. `statusOf(error, { errors }, statuses)` decides as an output does ([Outputs](outputs.md)): a status the `statuses` give by name first, then afora's own exceptions (a `RepositoryUniqueViolation` is a 409), then 422 for an exception in `errors`, and 500 for anything else. Each procedure gives its `errors` through `.meta(...)`, here those of the contract. A taken slug is `TodoAlreadyExists`, which the contract declares and `statuses` sets to 409: the call arrives as `CONFLICT`, status 409, in the HTTP answer and in the `TRPCClientError` of the client, and `clientOf` raises it as `TodoAlreadyExists` over the afora output, whose `statuses` say the same. An exception a procedure declares and `statuses` does not name arrives as `UNPROCESSABLE_CONTENT` (422), and one it does not declare stays `INTERNAL_SERVER_ERROR`. `statusOf` is a helper for sinks ([API tiers](api-tiers.md)): here the middleware is the sink.

**oRPC with an afora input.** The blueprint of the contract is the `.input` of an oRPC procedure and of a contract, and a handler that calls the use case runs through `call`, `createRouterClient` and an `RPCLink` over `fetch`, as the files above are. An invalid input is a `BAD_REQUEST`.

Not tested, and so not claimed: tRPC subscriptions, oRPC's own OpenAPI handler on an afora schema, or file inputs.

## Step by step

The [tutorial](tutorial.md) builds an API from an empty file. For the server side of the map, see [Coming from NestJS](coming-from-nestjs.md).
