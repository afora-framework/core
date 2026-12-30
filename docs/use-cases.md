# UseCases

`useCaseOf` declares an abstract operation with input and response blueprints and a collection of concrete UseCase classes as dependencies. This combines the **Command** pattern (an instance holds the operation's arguments) with **method injection** (dependency functions are supplied to `execute`).

```ts
import { blueprintOf, entityOf, useCaseOf } from "@afora/core";

const UserInput = blueprintOf((ctx) => ({ name: ctx.string }));
class User extends entityOf(UserInput) {}
const UserResponse = blueprintOf(() => ({ user: User }));

class CreateUser extends useCaseOf({
	name: "CreateUser",
	blueprint: UserInput,
	response: UserResponse,
}) {
	override async execute() {
		return { user: new User(this.input) };
	}
}

class RegisterUser extends useCaseOf({
	name: "RegisterUser",
	blueprint: UserInput,
	dependencies: { createUser: CreateUser },
	response: UserResponse,
}) {
	override async execute({ createUser = this.dependencies.createUser } = {}) {
		return await createUser(this.input);
	}
}

const operation = new RegisterUser({ name: "Ana" });
const { user } = await operation.execute();
for (const event of operation.pullEvents()) await event.handle();

// Partial overrides replace direct dependencies; other dependencies resolve normally.
await new RegisterUser({ name: "Ana" }).execute({
	createUser: async (input) => ({ user: new User(input) }),
});
```

The constructor validates its arguments and exposes their parsed values as read-only `this.input`: the property cannot be reassigned, and the value is a copy the use case owns, typed read-only but not frozen (the context and the response are frozen, since they are shared). Implement `execute` as an async prototype method, not an arrow-function field. It must return the value shape of the response blueprint, including record/entity instances for those fields. The framework wraps the method automatically to validate the response and collect events; no `super.execute()` call is needed. Each instance allows one execution attempt, including failures; concurrent or subsequent calls reject with `UseCaseAlreadyExecuted`.

A repository dependency is the repository it was declared with, so `new RegisterUser(input).execute()` on the module-level class reads and writes through that repository's own provider, until an application binds the repository to its provider: from then on it throws `RepositoryUsedOutsideApplication`. Inside an application, run the class the application gives instead: `await app.run(RegisterUser, input)`, or `new app.useCases.RegisterUser(input).execute()` (also `app.useCase(RegisterUser)`, `app.get(RegisterUser)`), which is a subclass whose repositories, and those of its child use cases, are the ones bound to the application's provider. See [Applications](applications.md).

Dependencies default to `{}`. Each dependency function creates a fresh child, resolves its dependencies and returns its validated response. Await all dependency calls before returning. Functions are usable only during execution: one called after `execute` has ended throws `InvalidUseCaseDependencies`, as does an override that names a dependency the use case does not declare or gives the wrong kind of value for one (an environment override its blueprint rejects included). Use the destructured defaults shown above to keep both no-argument calls and partial overrides inferred in TypeScript. `execute(deps = this.dependencies)` also supports no-argument calls, but its inferred override type requires the complete dependency map. During execution, `this.dependencies` exposes the resolved functions, including overrides. Overrides apply only to direct dependencies, and their inputs and responses are validated against the declared child; to replace a declaration further down, use [`replace`](#run-and-replace). There is no global container.

Events from managed children move to the parent when each child finishes, including on failure and when the parent's response omits the child result. Then the validated parent response is traversed through declared records, entities, nested blueprints and lists. Repeated object references are visited once; separately emitted duplicate events are preserved. Child events follow completion order, followed by remaining response events. No handlers run automatically. `pullEvents()` immediately drains the queue, which remains available after failure. Invalid responses are not drained. Overrides contribute events from their returned entities; hidden operations inside an override must expose their events separately.

In an application with a `log`, each execution, each repository call made through it and a failure, once, are logged. A use case that logs itself declares `Logger` as a dependency (`dependencies: { logger: Logger }`) and gets an `ILogger`, which `execute` can replace like any dependency; see [Logging](logging.md). `jobOf("sendReceipt", SendReceipt)` is the dependency on a [job](jobs.md), whose `enqueue` runs a use case later, and `CurrentDelivery` tells which delivery a use case runs for; both are experimental. A cache, a storage or a client of another API is a dependency too, a service the application gives per call: see [Services](#services).

## Run and replace

`UseCase.run(input, options?)` builds a new instance and executes it, so a test or a script calls a use case as often as it likes in one expression. It mirrors [`app.run`](applications.md): `options.context` is the context (required when the use case declares one), `options.dependencies` is what `execute` takes, and `options.replace` replaces declarations anywhere in the graph. With `events: true` it gives `{ value, events }` (`UseCaseExecution`): the response and the events the call collected, which no handler has run.

<!-- docs:code continue -->
```ts
const first = await RegisterUser.run({ name: "Ana" });
const { value, events } = await RegisterUser.run(
	{ name: "Bia" },
	{ events: true },
);

// A declaration replaced for every use case of the call that declares it.
await RegisterUser.run(
	{ name: "Ana" },
	{ replace: [[CreateUser, async (input) => ({ user: new User(input) })]] },
);
```

`replace` is a list of `[declaration, replacement]` pairs (`UseCaseReplacements`), keyed by the declared object rather than by the name a use case gives it: a use case class, a repository, an environment, `Logger` or a service. Each use case of the call that declares it, at any depth, gets the replacement in its place, typed by `ReplacementOf`: a function for a use case, some of the methods of a repository (the others are the real ones), the variables of an environment, an `ILogger`, the value of a service. A replacement is checked as a direct override is: the wrong kind of value, a declaration that cannot be a dependency, one given twice or a list that is not of pairs rejects with `InvalidUseCaseDependencies` before the use case runs, the variables of an environment are parsed once, and a replaced use case has its input and its response validated against its declaration. A repository is named by its declaration: `app.repositories.Users` and `Users` are the same entry, and a replacement of a use case class also replaces the class an application bound from it.

Every replacement must reach something. A declaration that no use case of the call declares, past those replaced (by `replace` or by a direct override of the use case called), rejects with `UnusedUseCaseReplacement`, whose `details.replacements` names each one, so a renamed or removed dependency is not silently left unreplaced. `replace` adds to the direct overrides of `dependencies`, which win for the use case called.

`app.run(UseCase, input, { replace })`, `command.run(op, input, { replace })` and `command.execute(op, input, { replace })` take the same list (`CommandReplaceOption`). The options of the static `run` are `UseCaseRunOptions`, and its arguments `UseCaseRunArgs`. `run` is called on a concrete class: the abstract class `useCaseOf` gives rejects with `InvalidUseCaseDeclaration`, as `new` would.

## Context and metadata

A use case can declare a `context`, a blueprint for what the caller supplies with each call (the signed-in user, a request id), and metadata that tools can read:

<!-- docs:code continue -->
```ts
import {
	exceptionOf,
	ExceptionLayers,
	RepositoryUniqueViolation,
} from "@afora/core";

const UserAlreadyExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UserAlreadyExists",
	message: "A user with this email exists.",
});

const RegisterBase = useCaseOf({
	name: "Register",
	blueprint: UserInput,
	response: UserResponse,
	context: blueprintOf((ctx) => ({ userId: ctx.id, requestId: ctx.string })),
	description: "Signs a user up.", // optional
	tags: ["users"], // optional, default []
	deprecated: false, // optional, default false
	errors: [UserAlreadyExists, RepositoryUniqueViolation], // exceptionOf classes a caller should expect
});

class Register extends RegisterBase {
	override async execute() {
		return { user: new User(this.input) };
	}
}

const registration = new Register(
	{ name: "Ana" },
	{ context: { userId: user.id, requestId: "req-1" } },
);
registration.context; // Readonly<{ userId: string; requestId: string }>, parsed and frozen
```

With a declared `context`, the second constructor argument is required by type and validated by its blueprint; a missing or invalid one throws `InvalidUseCaseContext` (`UseCase` layer, `details.issues`). Without one, `options.context` is not accepted and `this.context` is `undefined`. `UseCaseContext<typeof Register>` extracts the type, and `UseCaseOptions` is the type of the second argument.

A child called through a dependency function receives its parent's context narrowed to the keys of its own `context` blueprint and validated by it. A child with no context gets none; a child that declares one under a parent without context fails with `InvalidUseCaseContext`. Overrides passed to `execute` keep the signature `(input) => response`.

The class gets the frozen statics `context`, `description`, `tags`, `deprecated`, `errors`, `route` (see [Routes](#routes)) and `access` (see [Access](auth.md)), beside `useCaseName`, `blueprint`, `response` and `dependencies`. `context` is a non-optional blueprint, `tags` are distinct non-empty strings, and `errors` are distinct classes made by `exceptionOf`; anything else throws `InvalidUseCaseDeclaration`. `errors` documents what to expect and changes nothing at runtime: an exception that is not listed still propagates. `live: { topics }`, of a use case that reads, names the topics after whose events a client that follows it reads it again (experimental, see [Live queries](real-time.md#8-live-queries)).

## A list as the response

The `response` is an object blueprint, or a list made by `listOf`: the use case then answers an array, without a wrapper object.

```ts
import { blueprintOf, listOf, useCaseOf } from "@afora/core";

const ArticleSummary = blueprintOf((ctx) => ({
	slug: ctx.slug,
	title: ctx.text,
}));

class RecentArticles extends useCaseOf({
	name: "RecentArticles",
	blueprint: blueprintOf((ctx) => ({ limit: ctx.integer })),
	response: listOf(ArticleSummary, { maxItems: 50 }),
}) {
	override async execute() {
		return [{ slug: "hello", title: "Hello" }].slice(0, this.input.limit);
	}
}

const articles = await new RecentArticles({ limit: 10 }).execute();
```

The list validates the array and each item, with its bounds (`minItems`, `maxItems`); an invalid item is an `InvalidUseCaseResponse` whose issue paths start with the index (`[1, "title"]`, read `"1.title"` in the message). Its items may be blueprints, records, entities or properties, and the events of the entities in it are collected as for any response. The array is frozen and typed read-only: `UseCaseResponse<typeof RecentArticles>`, a dependency function and the `execute` of a steps use case give `readonly { slug: string; title: string }[]` (an override of `execute` keeps the type it returns). HTTP outputs send the array as the JSON body, OpenAPI documents it as `type: array` with the items, and the MCP and WebSocket sinks send it as is. A list has no keys, so `route.setCookie` is rejected with it at declaration; respond with a blueprint (`{ items, token }`) to set a cookie or to add paging later. The response must not be optional.

## A view as the response

Experimental. A **view** says once what a response shows of an entity, a record or a blueprint. `viewOf(Source, fields)` gives a blueprint, so the view is the `response` of a use case, or a field of one, and the contract, the OpenAPI document and the client have the same type without writing it again. `present` makes the view of a value or of a list.

```ts
import { blueprintOf, entityOf, viewOf } from "@afora/core";

class Author extends entityOf(blueprintOf((ctx) => ({ name: ctx.text }))) {}
class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		tags: ctx.listOf(ctx.string),
		author: Author,
	})),
) {}

const AuthorView = viewOf(Author, { id: "$.id", name: "$.name" });
const PostView = viewOf(Post, {
	id: "$.id",
	title: "$.title",
	firstTag: "$.tags.0",
	author: { view: AuthorView, of: "$.author" },
	summary: {
		run: "summary",
		args: ["$.title", "$.author.name"],
		params: blueprintOf((ctx) => ({ title: ctx.text, name: ctx.text })),
		fn: (title: string, name: string) => `${title}, by ${name}`,
		returns: blueprintOf((ctx) => ({ summary: ctx.string })).properties.summary,
	},
});

const author = new Author({ name: "Ana" });
const post = new Post({ title: "Hi", tags: [], author });
PostView.present(post); // { id, title: "Hi", author: { id, name: "Ana" }, summary: "Hi, by Ana" }
PostView.present([post]); // a list of those
```

| Field                                  | What it gives                                                                                                           |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `"$.author.name"`                      | The value at a path of the source, through its blueprints, records, entities and lists (`$.tags.0`). `"$"` is the source. |
| `{ view, of }`                         | Another view, of the value at `of`, or of each item when it is a list. The view is of the class the path holds.        |
| `{ run, fn, args, params, returns }`   | What `fn` gives for `args`: paths, or JSON values. `params` checks them first, and `returns` is the field of the answer. |

- The values are those of `toJSON`: a date is its text. A field is optional when something on its path may be missing: an optional key, or an item of a list.
- What is sensitive in the source is masked in the view, whatever the path, and is never given to `fn`, alone or inside a value: such an argument is refused. The record that declares it sensitive may come after the view: the refusal is then thrown by `applicationOf`, or where the view is first used. The exception is a blueprint made from the view with `join` or `sliceOf`, which copies its fields as they are at that moment: declare the record before it, or what the record marks is neither masked nor marked there. TypeScript types a masked key as it is declared, while its value is masked: an `integer` is a `number` there and the mask, a text, in the view. A list or an object keeps its shape, with each value in it masked. The blueprint of the view, and so OpenAPI and the clients, have a masked key of one value as a text.
- `fn` answers at once. A view reads nothing: load what it shows before, with the [relations](repositories.md) of a repository or an [`include`](repositories.md#include).
- For the result of a read with `include`, name the children: `viewOf(Project, { name: "$.entity.name", languages: { view: LanguageView, of: "$.languages" } }, { include: { languages: Language } })`, or `{ count: true }` for a number. The paths then start at `$.entity` and at the name of each include.
- A path the source lacks is an error of TypeScript, and an `InvalidViewDeclaration` that names the field when the module loads. `present` throws `InvalidViewValue` for a value of another class.
- In an application, list the views among its `blueprints`: `describe()` gives each with what it is of and its fields.

In [steps](#steps), a `return` makes the view, as its whole value or in one of its fields:

<!-- docs:code skip: two steps of a steps array, shown alone -->
```ts
{ find: "posts.findMany", as: "posts" },
{ return: { total: "$total", items: { view: PostView, of: "$posts" } } },
```

With `strictSteps`, TypeScript checks that `of` is what the view takes, or a list of it, and that the response takes what the view gives.

These views are data. The view hosts of [`@afora/mvc`](views.md), which put a screen together from a contract, are another thing: a screen may well show what one of these views gives.

## Routes

A use case can say where it is served over HTTP, next to its input, instead of in the options of a sink:

```ts
import { blueprintOf, Route, useCaseOf } from "@afora/core";

const PostList = blueprintOf((ctx) => ({ titles: ctx.list.text }));
const ListPostsInput = blueprintOf((ctx) => ({
	slug: ctx.slug,
	page: ctx.integer,
	locale: ctx.optional.text,
	session: ctx.text,
}));

class ListPosts extends useCaseOf({
	name: "ListPosts",
	blueprint: ListPostsInput,
	response: PostList,
	route: {
		method: "get",
		path: "/posts/{slug}",
		headers: { locale: "accept-language" },
		cookie: { session: "sid" },
	},
}) {
	override async execute() {
		// this.input: { slug, page, locale?, session }
		return { titles: [] };
	}
}
```

The same declaration, as a decorator of the class:

<!-- docs:code continue -->
```ts
@Route("GET", "/posts/{slug}", {
	headers: { locale: "accept-language" },
	cookie: { session: "sid" },
})
class ListPostsByDecorator extends useCaseOf({
	name: "ListPosts",
	blueprint: ListPostsInput,
	response: PostList,
}) {
	override async execute() {
		return { titles: [] };
	}
}
```

The blueprint stays the only description of the input: a route adds no schema, it says where each key is read from.

- **`method`** is `get`, `post`, `put`, `patch` or `delete`, in either case; it is stored in lower case.
- **`path`** starts with `/`, and a `{name}` segment fills the input key `name`. Without a path, the sink uses its default (`/{command}/{operation}`).
- **`status`** is the status of a success: `200` (the default), `201`, `202` or `204`.
- **`statuses`** lists the other statuses `execute` may choose at run time with `withStatus` (see [A status chosen at run time](#a-status-chosen-at-run-time)).
- **`query`** lists input keys read from the query string. A `get` or `delete` route already reads from the query every key that has no other place, so `query` is for routes with a body.
- **`headers`** and **`cookie`** map input keys to the header or the cookie each is read from: `{ locale: "accept-language" }`.
- **`body`** is only for a `delete`: `body: true` reads what is left from a JSON body, as a `post` does, instead of from the query, for a client that sends `DELETE /push/subscriptions` with `{ "endpoint": "https://..." }`. An empty body is `{}`, and the keys the route places elsewhere are still read only from there. Any other method rejects it: a `get` never reads a body, and a `post`, `put` or `patch` always does. The types say so too: `RouteDeclaration` and `RouteSettings` take `body` only with a `delete` method (`RouteBody<Method>`; `RouteFields` is the rest of a route), as do `@Route` and the `route` option of a sink, and the declaration checks it again at run time.
- **`cache: "no-store"`** sends `Cache-Control: no-store` with every answer of the route, refusals included, and the OpenAPI document says so on the success. It is for an answer that holds a secret or a draft. Experimental.
- **What is left** is the JSON body of a `post`, `put` or `patch` (or of a `delete` with `body: true`), and the query of a `get` or `delete`.
- **`setCookie`** maps keys of the _response_ to cookies: `{ token: { name: "sid" } }` sends the `token` of the response as the cookie `sid` and leaves it out of the body. A cookie is `{ name, httpOnly?, secure?, sameSite?, path?, domain?, maxAge? }`, by default `HttpOnly; Secure; SameSite=Lax; Path=/`. An empty text removes the cookie, and an absent value sets none. The key must be a scalar key of the response.

A key the route places is read only from that place: a value the client sends for it in the body or the query is dropped, so a missing header or cookie leaves the key absent and the blueprint decides whether that is valid. A key read from the path, the query, a header or a cookie arrives as text, so it must be a scalar property of the input (a number or a boolean is converted), and each key has one place. Anything else throws `InvalidUseCaseDeclaration` when the use case is declared, as does a class whose decorator says another route than the one it already has (the same route again is accepted, which is what a class over a base generated from `afora.json` does).

The route is data: `ListPosts.route` is the frozen declaration, `app.describe().useCases.ListPosts.route` and `afora.json` carry it, and a subclass inherits it. It names no server. The use case becomes an operation through a [command](commands.md), and the sink of an [output](outputs.md) (`openapi`, `hono`…) serves or documents it; the `route` option of that sink still overrides the method, path, status, `statuses` and `body` per operation id.

### A status chosen at run time

A health check answers `200` when its database answers and `503` with the same body when it does not. `execute` says which with `withStatus(status, body)`, and the route declares each status other than its own in `statuses`:

<!-- docs:code continue -->
```ts
import { withStatus } from "@afora/core";

const HealthResponse = blueprintOf((ctx) => ({
	ok: ctx.boolean,
	database: blueprintOf((ctx) => ({ latency: ctx.integer })),
}));

async function ping(): Promise<number | undefined> {
	return 3;
}

class Health extends useCaseOf({
	name: "Health",
	blueprint: blueprintOf(() => ({})),
	response: HealthResponse,
	route: { method: "get", path: "/health", statuses: [503] },
}) {
	override async execute() {
		const latency = await ping();
		const body = {
			ok: latency !== undefined,
			database: { latency: latency ?? -1 },
		};
		return body.ok ? body : withStatus(503, body);
	}
}

// A direct call gives the body only: { ok, database }.
const { ok } = await new Health({}).execute();
```

- **The body** is validated against the `response`, and the events of its entities are collected, as for any return. Every status of the route sends the same response.
- **`statuses`** are each a 2xx with a body (not `204` or `205`), a 4xx or a 5xx, but not `400` or `500`, which every operation keeps for its problems (and documents), so neither a 1xx nor a 3xx; and not the route `status` itself (its default, `200`), which needs no declaration; each one once. Anything else throws `InvalidUseCaseDeclaration`, as the `route` option of a sink throws `InvalidOutputStage`.
- **Over HTTP**, a sink built on `compileRoutes` (`hono`, `express`, `fastify`, `elysia`) sends the body as JSON with the chosen status. A status the route does not declare is never sent: the sink answers `UndeclaredStatus`, a 500 whose detail is masked. The `openapi` document has one response per status, with the same content.
- **A 5xx chosen this way is a success**: the response, not a problem. An exception is the way to fail, and its 5xx problem is masked unless the output declares it.
- **Everywhere else the status is not there**: `execute()` and `command.run` resolve with the body, a use case called as a dependency gives its body, and the `mcp` and `ws` sinks send the body. Only the value `operation.invoke` of an output resolves with carries it, for the sinks that serve HTTP to read (see [Outputs](outputs.md)).
- **The value** of `withStatus(503, body)` is a view of `body` made for that call, typed as the body: its fields, getters, keys and methods read as on the body, and `Array.isArray` holds for a list. The status belongs to the view, never to the body, which is not changed or copied, so a shared or frozen body is fine: another call that returns the same object, at the same time or after a call that threw, sends its own status. A body is an object or an array, as a response is.
- **In steps**, a `run` step may return `withStatus(...)` and the `return` step give its result (`{ return: "$health" }`); `afora.json` declares `route.statuses` the same way.

`@Route(method, path?, options?)` (or `@Route(method, options)`) is a standard class decorator, with no `experimentalDecorators` and no metadata reflection; it also works as a legacy TypeScript decorator. Bun runs it as written. Node has no decorator syntax yet, so there the code goes through a compiler (`tsc` with a `target` of `ES2022` or lower, `tsx`, esbuild), or uses the `route` setting, which needs nothing.

## Answers in parts

With the `parts` setting, `execute` may be `async *execute()`, which yields parts and returns the response. See [Answers in parts](parts.md).

## Contracts

A client that calls a use case needs its route, its input and its response, but not the use case: the class carries its dependencies (repositories, services, other use cases), so importing it into a client bundle brings the code of the server along. `contractOf` declares that public part on its own, and `implementationOf(contract, settings)` implements it on the server:

<!-- docs:code file: todos.contract.ts -->
```ts
// todos.contract.ts: imported by the server and by the client
import { blueprintOf, contractOf, listOf, recordJsonOf } from "@afora/core";
import { Todo } from "./todo";

const TodoJson = recordJsonOf(Todo);

export const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
	response: blueprintOf(() => ({ todo: TodoJson })),
});

export const ListTodos = contractOf({
	name: "ListTodos",
	route: { method: "get", path: "/todos" },
	blueprint: blueprintOf(() => ({})),
	response: listOf(TodoJson),
});
```

<!-- docs:code file: todo.ts -->
```ts
// todo.ts: the entity, which holds no repository
import { blueprintOf, entityOf } from "@afora/core";

export class Todo extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text })),
) {}
```

```ts
// todos.use-cases.ts: the server only
import { implementationOf, inMemoryProvider, repositoryOf } from "@afora/core";
import { Todo } from "./todo";
import { AddTodo as AddTodoContract } from "./todos.contract";

const Todos = repositoryOf({
	entity: Todo,
	actions: ["create"],
	provider: inMemoryProvider(),
});

export class AddTodo extends implementationOf(AddTodoContract, {
	dependencies: { Todos },
}) {
	override async execute() {
		const todo = await this.dependencies.Todos.create(new Todo(this.input));
		return { todo: todo.toJSON() };
	}
}
```

- **What a contract holds.** `contractOf` takes the settings of `useCaseOf` that a caller reads: `name`, `blueprint`, `response`, `route`, `description`, `tags`, `deprecated` and `errors`. It checks them as `useCaseOf` does, throwing `InvalidContractDeclaration` (layer `use-case`) for what `useCaseOf` would refuse, and for a setting it does not take (`dependencies`, `context`, `access` and `steps` belong to the use case). It gives a frozen `UseCaseContract` with those keys, the method of the route in lower case; `isContract` tells one apart.
- **What implements it.** `implementationOf(contract, settings?)` takes `dependencies`, `context`, `access`, `steps` and `strictSteps`, and gives the class `useCaseOf` gives for the same settings written inline: the same statics (`useCaseName`, `blueprint`, `response`, `route`, ...), so it runs, is registered, served by every sink, documented by `openapi` and read by `@afora/codegen` exactly as one declared inline. Settings that repeat the contract (`name`, `route`...), and a first argument that is not a contract, throw `InvalidUseCaseDeclaration`. It is a function of its own rather than a second form of `useCaseOf`, so that an overload does not make every inline `useCaseOf` cost the editor more. A copy of a contract (`{ ...AddTodo }`) is not a contract: it is the inline settings of `useCaseOf`.
- **The client.** `contractOf` is also exported by `@afora/core/client`, which reaches none of the code of use cases, repositories, environments or logging (see [API tiers](api-tiers.md)). The types `ContractInput<C>` (what the caller gives), `ContractResponse<C>` (what the use case resolves with), `ContractMethod<C>` (`"post"`) and `ContractPath<C>` (`"/todos/{id}"`) read a contract; `AnyContract` is any of them.
- **Entities in a response.** A response that holds `Todo` describes an instance, but what is sent is its `toJSON`: `recordJsonOf(Todo)` is the blueprint of that JSON, with no second declaration (see [Records](records.md#the-blueprint-of-tojson)). A contract whose response holds an entity class itself still works on the server, but a client then imports the entity to parse it.

### Calling a contract

`clientOf(contracts, { transport })`, from `@afora/core/client` (and `@afora/core`), gives one function per contract. Each takes the input of the contract and resolves with its response, typed by `ContractInput` and `ContractResponse`:

```ts
// api.ts: the client
import { clientOf, fetchTransport } from "@afora/core/client";
import { AddTodo, ListTodos } from "./todos.contract";

const api = clientOf(
	{ AddTodo, ListTodos },
	{ transport: fetchTransport({ baseUrl: "https://api.example.com" }) },
);

const { todo } = await api.AddTodo({ title: "Buy milk" });
const todos = await api.ListTodos();
```

- **The request.** The input is checked with the blueprint of the contract before anything is sent: an invalid input throws `InvalidBlueprintValue` with its `issues`. Each `{name}` segment of `route.path` is filled from the input, and a missing value throws `InvalidBlueprintValue` (code `required`) before any request. So does a value of `""`, `"."` or `".."` (code `invalid_value`), which the URL parser would not keep as one segment. The keys the route reads from the query, headers and cookies (`query`, `headers`, `cookie`) are sent there. The other keys go to the query string of a `get`, or of a `delete` without `body: true`, and to the JSON body of the other methods. A cookie is sent as a `cookie` header, which a browser does not let a script set.
- **The response.** An answer with the status of the route, or one of its `statuses`, is parsed with the response blueprint (or list) of the contract. A value that does not fit throws `InvalidBlueprintValue` with its `issues`, so nothing unchecked is returned. A `204` route resolves with `undefined`. A key the route sends as a cookie (`setCookie`) leaves the body, so the client parses the response without it and the result has no such key, in its type too; the browser keeps the cookie.
- **Errors.** A problem whose `type` (`urn:afora:exception:<Name>`) names a class of the contract `errors` is raised as that class (`instanceof` holds), with the `detail` of the problem as its `message`. Its `details` hold only `{ issues? }`: the `issues` of the problem when it carries a list of them, and nothing else, since the other `details` of the exception are not sent. Read them as `details.issues`, not as the details the class declares. Any other answer is a `ContractCallFailed` (layer `interface`), with the `status` and, when the server sent one, the `problem`: a `ContractProblem`, whose `type` and `title` are checked strings and whose other fields (`status`, `detail`, `layer`, `issues`, `trace`) are kept only when they have their type. A transport that fails gives the same exception, with the error as its `cause` and no `status`.
- **Aborting.** Each call takes an optional second argument, `{ signal }`: `api.AddTodo(input, { signal })`. The signal is handed to the transport in `TransportRequest`, and both transports pass it on, to `fetch` and to the `Request` of the handler. A call whose signal is already aborted is a `ContractCallFailed` before any request, with the reason as its `cause`.
- **The version it expects.** A contract with `versioned: true` takes the version of the entity it changes, as its input `version` (which it must have) and, for the server, as `If-Match` ([The version a change expects](std-use-cases.md#the-version-a-change-expects)). It is what the served contracts say of the standard `update`, `delete` and `restore` of a versioned entity; the client sends `version` in the input.
- **Repeating a call.** A contract with `idempotent: true` sends the header `Idempotency-Key` with each call: a new random key, or the `idempotencyKey` of the second argument, to repeat a call whose answer was lost ([Idempotency](idempotency.md)). Giving one to another contract throws `InvalidClientDeclaration`.
- **Transports.** `fetchTransport({ baseUrl, fetch?, headers? })` sends each request with `fetch` (the global one unless given), to `baseUrl` joined with the path of the route. `headers` are sent with every request: an object, or a function called for each request, which is the place for a token that changes. Header names are compared in lower case: a header the route sets wins over the transport's, except `cookie`, where the cookies of both are sent. `handlerTransport(handler, { baseUrl?, headers? })` calls `handler.fetch(request)` in the same process, without a socket. The handler can be a Hono app, such as an output built by the `hono` sink, or anything that answers a `Request` with a `Response`. A transport is any object with `send(request)`: the request is a `TransportRequest` (`contract`, `method`, `path` with the query, `headers`, `body`, `signal`), and the answer is a `Response`; anything else is a `ContractCallFailed`.
- **Live queries.** A contract with `live` has `api.<name>.live(input, { signal })` too, with the option `live` of `clientOf`: the answers as they change (experimental, see [Live queries](real-time.md#8-live-queries)).
- **What it refuses.** A contract without a `route` or without a `path` cannot be called: the default path of a sink names the command, which a contract does not know. The types refuse it, and at run time `clientOf` throws `InvalidClientDeclaration`. An input that holds a file (`fileOf`) is not sent by `clientOf` yet, since it only sends JSON.

To show the state of each call in a view (`pending`, the response, the error), [`@afora/mvc`](views.md) builds a controller over this client.

`clientOf` imports no module only a server runs: `src/client.test.ts` walks the imports of `@afora/core/client`, and a bundle that calls an API takes the contracts and this function.

`UseCaseInput`, `UseCaseResponse` and `UseCaseDependencies` extract a declaration's types. `isUseCase` identifies instances; `isUseCaseClass` identifies concrete declarations with a prototype `execute`. UseCases carry their own kind and cannot be used as fields of ordinary data blueprints. Validation errors carry `details.issues`; errors crossing an execution boundary preserve their cause and gain a `UseCase` trace frame using the declared name.

## Services

What is not a repository, an environment or another use case (a cache, a file storage, a client of another API, the `waitUntil` of a Worker) is a service: a name and the type of its value, made by `serviceOf`. A use case declares it among its `dependencies`, and an application gives its value per call with `services`, by the same name. (For a cache, [`@afora/cache`](cache.md) has the service `Cache` and its contract; the example below writes one by hand to show how a service is made.)

What a service gets from another API is input like any other: [Parse what another API answers](recipes/parse-another-api.md) checks it with a blueprint and answers a `502` when it does not fit.

```ts
import {
	applicationOf,
	blueprintOf,
	environmentOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";

interface CacheClient {
	get(key: string): Promise<string | null>;
}
const Cache = serviceOf<CacheClient>("cache");

const Env = environmentOf(blueprintOf((ctx) => ({ CACHE_URL: ctx.url })));
// A client written by hand, and one in memory for tests.
declare function remoteCache(url: string): CacheClient;
const memoryCache = (): CacheClient => ({ get: async () => null });

class GetContent extends useCaseOf({
	name: "GetContent",
	blueprint: blueprintOf((ctx) => ({ key: ctx.string })),
	response: blueprintOf((ctx) => ({ value: ctx.optional.string })),
	dependencies: { cache: Cache },
}) {
	override async execute({ cache = this.dependencies.cache } = {}) {
		return { value: (await cache.get(this.input.key)) ?? undefined };
	}
}

const App = applicationOf({
	name: "content",
	environments: { Env },
	useCases: { GetContent },
	// Once per call: the scope has the context, principal, logger, environments and native request.
	services: { cache: (scope) => remoteCache(scope.environment(Env).CACHE_URL) },
});

await new App.useCases.GetContent({ key: "home" }).execute();
// In a test, without an application:
await new GetContent({ key: "home" }).execute({ cache: memoryCache() });
```

The factory of a service gets a `ServiceScope`: its `name`, the `context` of the call (the command's, else the use case's), its `requestId` (the `requestId` of that context when it is one, else one made for the call, the same for every service of the call), the `principal` an output authenticated, the `logger` of the call, `environment(Env)` for the variables of an environment, and `native`, the request of the sink that received the call (with Hono, its context, so `scope.native.executionCtx.waitUntil` on Workers; `undefined` for a call made in process). In a traced application it also has `startSpan(name, attributes?)` (experimental), a span that is a child of that of the use case that asked for the service first: `end(attributes?)` or `fail(error)` close it once, one left open ends with the call, only strings, numbers and booleans are kept, and `fail` records the name of the error, not its message. It is absent when nothing traces, so call it as `scope.startSpan?.(…)`, and put no value of the call in it. A factory may be async, so the factories of the services a use case declares run when its `execute` starts, before the implementation: `this.dependencies.cache` is the value itself, read without `await`. Each runs once per call, and the use cases a call runs (a command operation and its child use cases) share its value. A factory that throws fails the call.

An application keeps the type of what each factory makes, those it inherits through `extends` included: `ServiceOf<typeof App, "cache">` is the value of `cache`, awaited when the factory is async, and a name the application does not give is a type error. A use case declared apart from the factories, such as one of an application that extends a package (`import type { App as ContentApp } from "@acme/content"`), types its service from the application that gives it:

<!-- docs:code continue -->
```ts
import type { ServiceOf } from "@afora/core";

// CacheClient, what the factory of `cache` makes.
const SameCache = serviceOf<ServiceOf<typeof App, "cache">>("cache");
// @ts-expect-error the application has no service named "queue"
type Missing = ServiceOf<typeof App, "queue">;
```

The type follows the factory as TypeScript infers it: an inline factory that returns `{ now: () => 42 }` gives `now` the type `() => 42`, so annotate its return type (or declare the factory as a function of its own) when the value should be wider.

`execute({ cache })` replaces the value for that execution with any value other than `undefined`; its child use cases still get the application's, unless the call gives it with `replace: [[Cache, value]]` (see [Run and replace](#run-and-replace)). A use case that reads a service no application gives, and that `execute` was not given, throws `ServiceNotBound` (`details.service` names it); one that does not read it runs. A service is made when `execute` starts, so reading it before or after (`new GetContent(input).dependencies.cache`) throws `ServiceOutsideExecution`. An application with a use case that declares a service missing from its `services` (its own, or inherited from the applications it `extends`) throws `UnregisteredUseCaseDependency` at declaration, and `describe()` reports the dependency as `{ kind: "service", ref: "cache" }`. `isService(value)` tells a declaration of `serviceOf` apart. A `service` step calls a method of one ([A call to a service](#a-call-to-a-service)). In afora.json, the top-level `services` names the factory of each (see [afora.json](afora-json.md#services)).

A package that offers a service (a mail sender, a geocoder) gives a builder that makes the factory with `serviceFactoryOf` of `@afora/core/adapters`: a `name` for the catalog, the JSON `options` it was made with, and `create(scope, options)`, which makes the value from the scope and a frozen copy of those options. The value and the call are the same as for a factory written by hand; what changes is the description. `describe()` reports such a service as `{ from, kind: "catalog", use, options }`, where a factory written by hand is `{ from }` alone, so an `afora.json` can name it as `{ "use": "smtpMail", "options": {...} }` and extraction gives that back (see [Services from a catalog](afora-json.md#services-from-a-catalog)):

<!-- docs:code continue -->
```ts
import { serviceFactoryOf } from "@afora/core/adapters";

/** A builder of the catalog: `{ "use": "memoryCache", "options": { "prefix": "..." } }`. */
const memoryCacheOf = (options: { prefix?: string } = {}) =>
	serviceFactoryOf({
		name: "memoryCache",
		options,
		// Defaults are applied here, never merged into `options`.
		create: (_scope, { prefix = "" }): CacheClient => {
			const values = new Map<string, string>();
			return { get: async (key) => values.get(prefix + key) ?? null };
		},
	});

const Cached = applicationOf({
	name: "cached",
	useCases: { GetContent },
	services: { cache: memoryCacheOf({ prefix: "home:" }) },
});
Cached.describe().services;
// { cache: { from: "cached", kind: "catalog", use: "memoryCache", options: { prefix: "home:" } } }
```

The options are what the spec gives, exactly: `describe()` reports them and extraction writes them back, so a builder applies its defaults inside `create` and passes `options` as it got them (a key whose value is `undefined` is dropped, as `JSON.stringify` drops it). They are also public, readable in `describe()` and in the extracted `afora.json`: a password, a token or an API key does not go in them, but in an environment that `create` reads with `scope.environment(Env)`.

A factory written by hand says which methods its value has, and how many arguments each takes, with `serviceWithMethodsOf` of `@afora/core/experimental` (experimental). It makes the same value, and `describe()` reports `{ from, methods }`, which an `afora.json` writes beside `import` (see [Calling a service from a step](afora-json.md#calling-a-service-from-a-step)). A method the value lacks does not type, nor does a property that is not a function, nor, on a union of types, a method that not every member has. An optional method can be listed, and so can one that only some of the object literals a factory returns have, since TypeScript infers it as optional. A value typed `any` or `unknown` accepts any name. A factory of `serviceFactoryOf` wrapped in it is described this way too, not as one of the catalog, and extraction writes it as an `import`.

<!-- docs:code continue -->
```ts
import { serviceWithMethodsOf } from "@afora/core/experimental";

const search = serviceWithMethodsOf(
	() => ({
		index: (title: string) => title,
		remove: (_id: string, _hard?: boolean) => {},
	}),
	{ index: 1, remove: [1, 2] },
);
```

`serviceWithMethodsOf` throws `InvalidUseCaseDeclaration` when the factory is not a function or `methods` is not an object of such counts by method name.

`serviceFactoryOf` throws `InvalidUseCaseDeclaration` when `name` is not an identifier, `options` is not a JSON object or `create` is not a function. To check an implementation against what its kind of service must do, run `serviceContract` of `@afora/core/testing` (see [Testing](testing.md#services)). [`@afora/mail`](mail.md) is one such package: a contract, a service in memory, a kit and `smtpMail` in the catalog.

### Another application as a service

When the service is another afora application (a payments app, a catalog app), its [contracts](#contracts) already say how to call it. `remoteServiceOf(name, contracts, { transport })` makes the service from them: its value is the client `clientOf` gives for those contracts, typed by `ContractInput` and `ContractResponse`, and its `factory` is what the application binds:

<!-- docs:code continue -->
```ts
import {
	contractOf,
	ExceptionLayers,
	exceptionOf,
	fetchTransport,
	remoteServiceOf,
} from "@afora/core";

// payments.contract.ts: shared by the payments application and its callers
const PaymentDeclined = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "PaymentDeclined",
	message: "The card was declined.",
});
const Charge = contractOf({
	name: "Charge",
	route: { method: "post", path: "/charges", status: 201 },
	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer, card: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string })),
	errors: [PaymentDeclined],
});

const PaymentsEnv = environmentOf(
	blueprintOf((ctx) => ({ PAYMENTS_URL: ctx.url })),
);
const Payments = remoteServiceOf(
	"payments",
	{ Charge },
	// A transport, or a function of the scope of the call that makes one.
	{
		transport: (scope) =>
			fetchTransport({ baseUrl: scope.environment(PaymentsEnv).PAYMENTS_URL }),
	},
);

class Checkout extends useCaseOf({
	name: "Checkout",
	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer, card: ctx.string })),
	response: blueprintOf((ctx) => ({ charge: ctx.string })),
	context: blueprintOf((ctx) => ({ requestId: ctx.optional.string })),
	dependencies: { payments: Payments },
}) {
	override async execute({ payments = this.dependencies.payments } = {}) {
		const { id } = await payments.Charge(this.input);
		return { charge: id };
	}
}

const Shop = applicationOf({
	name: "shop",
	environments: { PaymentsEnv },
	useCases: { Checkout },
	services: { payments: Payments.factory },
});
```

It is a service like any other: `describe()` reports the dependency as `{ kind: "service", ref: "payments" }`, an application whose `services` lack it throws `UnregisteredUseCaseDependency`, `execute({ payments: fake })` replaces it, and a factory that fails (a `transport` function that throws, say) fails the call. In a test, `handlerTransport` wires the caller to the callee in the same process, with no network.

- **Errors.** A problem whose `type` names a class of the contract `errors` is raised as that class (`instanceof` holds), of layer `Service`, its `source` the remote call (`payments.Charge`). In the trace it comes after the frames of the caller, and `exception.passedThrough(ExceptionLayers.Service)` is true. Its message and `issues` are those of the problem, so a sink of the caller answers with the same status the callee did (a 400 keeps its `issues`) when its output declares the class. Any other answer, and a transport that fails, is one `ContractCallFailed` of layer `Service`, with the `status` and the `problem` in its `details` and the error of the transport as its cause. An input the caller sends or a response it gets that the contract refuses is a `ContractCallFailed` too, its cause the `InvalidBlueprintValue` (`details.status` is the status of a refused response): the two servers disagree on the contract, which is not the fault of whoever called the caller, so a sink answers 500 with a masked detail and no `issues`, and the paths of the callee's response never reach that caller. The input of the caller's own use case is checked by its blueprint before; what the use case builds from it for the callee is its own doing.
- **The trace of the callee.** A callee that runs with `debug` sends its trace in the problem, as text (see [Outputs](outputs.md)). Its frames are then kept on the exception after the frame of the remote call, in order, so the trace no longer ends at the HTTP edge: `exception.trace` and `exception.toString()` read the use case of the caller, then `payments.Charge`, then the frames of the callee down to where it was raised. They are text the callee sent, not exceptions of the caller, and read as such: each is marked `remote: true` in `trace` and `toJSON()` and `(remote)` in `toString()`, line breaks and control characters in it become spaces (so it never prints a line of its own), and at most 32 frames, 1,000 characters per message and 16 KB in all are kept, a last frame saying what was cut. `exception.origin` stays the frame of the remote call, and the status and the problem the caller's sink gives are the same with or without `debug` on the callee. Without `debug`, the remote call is the last frame.
- **The request id.** Each call sends the request id of the use case call in the `x-request-id` header: the `requestId` of the context of the call (the use case's own, or the command's) when it has one, else one made for the call. Every remote call of one use case call sends the same id, through any remote service and from its child use cases; the factory of any service reads it as `scope.requestId`. A `requestId` that is not visible ASCII of at most 200 characters, in the context or in a scope made by hand, is replaced by a fresh one. `requestId: "x-trace"` names another header and `requestId: false` sends none. The callee reads it with `context: { headers: { requestId: "x-request-id" } }` of its HTTP sink, so both logs can carry it. The logger of the caller writes a `remote-service` line (level `debug`) per call, with the `service`, the `call`, the `requestId`, the `outcome` (`ok`, or the name of the exception) and `ms`.
- **What it refuses.** A `name` that is not an identifier throws `InvalidUseCaseDeclaration`, as `serviceOf` does. Contracts `clientOf` would refuse, a `transport` that is neither a transport nor a function, and a `requestId` that is not a boolean or a header name throw `InvalidClientDeclaration`. A `transport` function that gives something other than a transport fails the call with `InvalidClientDeclaration`, naming the service.

The types are `RemoteService<Contracts>` (the declaration, its `contracts` and its `factory`) and `RemoteServiceOptions`. Events published by another application are a different concept, outside services.

## Steps

Instead of writing `execute`, a use case can declare `steps`: plain data that the use case interprets. The class is concrete, so it needs no body, and `describe()` reports the steps (a hand-written `execute` is `{ kind: "opaque" }`). Steps are a sequence, with [conditions and cases](#conditions-and-cases) [a step per item](#a-step-per-item) of a list and [steps that follow an error](#steps-after-an-error) (experimental); a rule that needs more is written in code (see [What steps have, and when to write code](#what-steps-have-and-when-to-write-code)).

```ts
import {
	blueprintOf,
	entityOf,
	ExceptionLayers,
	exceptionOf,
	Password,
	PlainPassword,
	repositoryOf,
	useCaseOf,
} from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		email: ctx.email,
		password: ctx.password,
	})),
	{ unique: ["email"] },
) {}
const Users = repositoryOf({
	entity: User,
	actions: ["findByEmail", "create"],
});
const RegisterInput = blueprintOf((ctx) => ({
	name: ctx.text,
	email: ctx.email,
	plainPassword: PlainPassword,
}));
const UserResponse = blueprintOf(() => ({ user: User }));
const UserAlreadyExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "UserAlreadyExists",
	message: "A user with this email exists.",
});
const hashPassword = async (plain: string) =>
	(await Password.hash(plain)).value as string;

class Register extends useCaseOf({
	name: "Register",
	blueprint: RegisterInput, // { name, email, plainPassword }
	response: UserResponse, // { user: User }
	dependencies: { users: Users },
	errors: [UserAlreadyExists],
	steps: [
		{ find: "users.findByEmail", args: ["$input.email"], as: "existing" },
		{ ensure: "absent", value: "$existing", error: UserAlreadyExists },
		{
			run: "hashPassword",
			fn: hashPassword,
			args: ["$input.plainPassword"],
			as: "hash",
		},
		{
			build: User,
			values: { name: "$input.name", email: "$input.email", password: "$hash" },
			as: "user",
		},
		{ create: "users", value: "$user", as: "saved" },
		{ return: { user: "$saved" } },
	],
}) {}
```

The steps are the same objects in TypeScript and in JSON, except for the class of `build`, the exception class of `ensure.error` and the function of `run`, which the descriptor names or marks `opaque`. TypeScript checks the dependency and action names (`"users.findByEmail"` only exists if `Users` has that read action); with [`strictSteps: true`](#strict-steps) it also checks the references and values, which are otherwise checked at declaration and at execution by the blueprints. Steps run in order, each awaited, and every repository and use case call goes through the same dependency functions as a hand-written `execute`: execution scope, events, trace frames, `UseCaseAlreadyExecuted`, `execute({ ...overrides })`, the static `run` and `replace` behave identically.

A _value_ is a reference, a literal or a mapping:

| Value                             | Meaning                                                                                                                  |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `"$input.email"`                  | the parsed input; a path of identifiers and indices follows the root (`$saved.tags.0`); a missing segment is `undefined` |
| `"$context.userId"`               | the parsed context (only if the use case declares one)                                                                   |
| `"$env.mail.FROM"`                | a variable of an environment dependency                                                                                  |
| `"$now"`                          | the time of the call, one ISO text in UTC for all its steps (experimental)                                               |
| `"$name"`                         | the result of an earlier step bound with `as`                                                                            |
| `"text"`, `1`, `true`, `null`     | a JSON literal; write `{ literal: "$5" }` for a string that starts with `$`                                              |
| `{ user: "$saved" }`, `["$a", 2]` | a mapping, resolved recursively                                                                                          |
| `{ expr: { not: "$paid" } }`      | a value [computed from others](#computed-values) (experimental)                                                          |

The `args` of `find`, `invoke`, `service` and `run` are a list of values or one reference to a list, which is spread (`args: "$input.tags"` calls `tag(...tags)`); a reference that does not resolve to a list throws `InvalidUseCaseStep` while the steps run.

A value has no arithmetic and no text functions: those go through `run`. The [expressions](#expressions) of `ensure` and `when` are conditions, and a value takes one inside `expr` only. The names `input`, `context`, `env`, `now` and `literal` are reserved.

**`fn` gets one argument more than `args`.** After them comes `{ context, dependencies }`, whatever the parameters of `fn` are. A function with an optional parameter there gets that object in it: with `args: ["$input.title"]`, the `loud` of `(title: string, loud = false) => ...` is the object, which is truthy. [`strictSteps`](#strict-steps) refuses such a step, as it does one that leaves out a required parameter. Give the arg (`args: ["$input.title", false]`), or wrap the function: `fn: (title: string) => label(title)`.

**The args of `run` are not checked at run time unless it declares `params`.** `fn` is any function, so without `params` it gets the resolved values as they are, whatever its parameters say (only [`strictSteps`](#strict-steps) checks them, at compile time, and only in TypeScript). `params` is a blueprint whose keys match the `args` by position: the args are parsed before `fn` is called, `fn` gets the values as the keys handled them (an `email` trimmed and lowercased), and a rejected arg throws `InvalidUseCaseStep` with `code: "invalid_args"`, the key in the message and the issues in `details.issues`; `fn` does not run. The number of args must equal the number of keys (checked at declaration for a list, while the steps run for a reference). Declare it whenever `fn` relies on what it gets. In an `afora.json` it is required: a `run` with `args` and no `params` is the error `run_without_params` of `afora-codegen check`, of `generate` and of the [MCP server](../packages/mcp/README.md)'s validation, since no compile step there knows the parameters of `fn` (a `run` without `args` needs none). In TypeScript `useCaseOf` does not require it: with [`strictSteps`](#strict-steps) the parameters of `fn` are checked at compile time, and that is the check for hand-written code; `params` adds the check at run time on top. A use case written without `params` is still extracted by `extractSpec`, but the spec it gives fails validation until `params` is declared:

<!-- docs:code continue -->
<!-- docs:code context
class HashOnly extends useCaseOf({
	name: "HashOnly",
	blueprint: RegisterInput,
	response: blueprintOf((ctx) => ({ hash: ctx.string })),
	steps: [
/* block */
		,
		{ return: { hash: "$hash" } },
	],
}) {}
-->
```ts
{
	run: "hashPassword",
	fn: hashPassword,
	args: ["$input.plainPassword"],
	params: blueprintOf((ctx) => ({ plain: ctx.string })),
	as: "hash",
}
```

**`returns` checks the result of a `run`.** It is a field, such as `blueprintOf((ctx) => ({ hash: ctx.string })).properties.hash`, a blueprint or a list. What `fn` gives, awaited, is parsed by it, and `as` holds the parsed value. A result that does not match throws `InvalidUseCaseStep` with `code: "invalid_result"` and the issues in `details.issues`; with `retry` and `catch` it is an error of the step. A key the field does not declare is refused. Without `returns` the result is bound as it is. `describe()` gives the field, and in an `afora.json` it also tells `check` what [the steps after may read](afora-json.md#the-types-of-the-steps). `strictSteps` keeps typing the result from what `fn` returns.

| Step                                                   | Does                                                                                                                                                                               | Result (`as`) |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `{ find: "<repo>.<action>", args?, include?, lock?, as? }`       | a read action: `findBy*`, `findManyBy*`, `findMany`, `exists`, `findPage`, `findCursor`, `count`, [`search`](#full-text-search-in-a-step), [`aggregate`](#aggregates-in-a-step) (not `forEachPage`); with `lock: true`, on `findBy*` only, it [holds the row](repositories.md#lock-a-row); `include` loads [children](#children-with-a-find) with what it finds (experimental)                                                               | its result    |
| `{ ensure, value, other?, error, details? }`           | `ensure` is `exists`, `absent`, `true`, `false`, `equals`, `notEquals` (structural equality as in queries), `lessThan`, `atMost`, `atLeast` or `greaterThan` (order; see below), or `holds` (a [scope of the caller](#a-scope-of-the-caller)); the six comparisons require `other`, the rest refuse it; on failure throws `new error({ source, details })` | none          |
| `{ ensure: <expression>, error, details? }`            | throws the same way unless the [expression](#expressions) is `true` (experimental)                                                                                                 | none          |
| `{ build: Class, values, as }`                         | `new Class(values)`, a record or entity                                                                                                                                            | the instance  |
| `{ change: "$ref", key, value, ifPresent?, as? }`      | `record.change[key](value)`; `key` must be a change key; with `ifPresent: true` the step is skipped when `value` is `undefined` (a partial update); with `clear`, an empty value clears the key ([Changing several keys](#changing-several-keys)) | the record    |
| `{ change: "$ref", from: "$ref", keys, clear?, trim?, as? }` | changes each key of `keys` that `from` has, with its value there ([Changing several keys](#changing-several-keys)) | the record |
| `{ invoke: "$ref", method, args?, as? }`               | a public method of a record or entity (`publish`, `verifyPassword`...), awaited                                                                                                    | its result    |
| `{ create \| update \| delete: "<repo>", value, as? }` | the repository action of that name                                                                                                                                                 | its result    |
| `{ patch: "<repo>", id, set, where?, as? }` | the `patch` action of a repository, experimental: stores the change keys of `set` in one atomic write when the stored entity matches `where` ([Patch](repositories.md#repositories)). A value that resolves to none is left out of `set`, and `null` clears an optional key; in `where`, a written `null` asks for a key with no value, and a reference that resolves to none matches nothing | the entity as stored, or `undefined` when none matched |
| `{ patchMany: "<repo>", where, set, limit, as? }`, `{ incrementMany: "<repo>", where, by, limit, as? }`, `{ deleteMany: "<repo>", where, limit, as? }` | write every entity that matches, or none when more than `limit` do ([Writes over many rows](#writes-over-many-rows), experimental) | `{ count }` |
| `{ restore: "<repo>", value, as? }`                    | the `restore` action of a repository with soft deletion: `value` is the deleted entity or its id                                                                                   | the entity    |
| `{ increment: "<repo>", id, by, create?, as? }` | adds to number keys of a stored entity in one atomic write ([Counters](#counters), experimental) | the entity as stored |
| `{ call: "<useCase>", input, as? }`                    | the use case dependency: validated child, inherited context, events moved up                                                                                                       | its response  |
| `{ service, args?, as? }` | calls a method of a [service](#a-call-to-a-service), `"<service>.<method>"` (experimental) | what the method gives |
| `{ enqueue: "<job>", input, delay?, at?, key?, as? }` | stores a [job](jobs.md) of the application (experimental), in the transaction of the call when it has one; a `delay`, `at` or `key` given as a reference must hold a value | `{ id, stored }` |
| `{ run: "<name>", fn, args?, params?, returns?, as? }` | `await fn(...args, { context, dependencies })`, the dependencies as the call resolved them (overrides included); `name` is unique in the use case; see `params` and `returns`              | its result    |
| `{ return: value }` | the response, validated by the response blueprint; last, once, unless it has a [`when`](#conditions-and-cases) | none |
| `{ cases, present?, absent? }` or `{ cases, of, default? }` | runs the list of steps the value of the reference `cases` chooses ([Conditions and cases](#conditions-and-cases), experimental) | none |
| `{ each, item, steps, collect?, limit?, as? }` | runs `steps` once per item of the list `each` references ([A step per item](#a-step-per-item), experimental) | the list of what `collect` gives |
| `{ try, catch }` | runs the steps of `try` and, when one fails, those of the first entry of `catch` that is for the error ([Steps after an error](#steps-after-an-error), experimental) | |

Any step may add `when`, an [expression](#expressions): the step runs only if it is `true` ([Conditions and cases](#conditions-and-cases), experimental). A step that calls something may add `catch` and `retry` ([Errors and retries](#errors-and-retries), experimental).

**Ordering checks.** `lessThan` (<), `atMost` (<=), `atLeast` (>=) and `greaterThan` (>) compare `value` with `other` when both are finite numbers or both are `Date`s (by time). Any other pair (a string, `undefined`, `NaN`, a number and a `Date`) throws `InvalidUseCaseStep` with `code: "invalid_comparison"` and the `index` while the steps run, not the error of the step. A guard on capacity is a `count` and a `lessThan`, which keeps refusing once the count has passed the limit, where `notEquals` would not:

<!-- docs:code skip: two steps of a steps array, shown alone -->
```ts
{ find: "tickets.count", args: [{ where: { event: "$input.eventId" } }], as: "sold" },
{ ensure: "lessThan", value: "$sold", other: "$event.capacity", error: EventSoldOut },
```

The check alone does not stop two concurrent calls from reading the same count; run the use case in a command with `transaction: true` (see [Commands](commands.md)).

**The delivery.** In a use case run by a [job](jobs.md), `$delivery.id` and `$delivery.attempt` are those of the delivery. They are `undefined` when the use case was called in another way, so ensure one `exists` before a step that requires it. An earlier step that binds `as: "delivery"` takes the name.

`useCaseOf` validates the steps at declaration and throws `InvalidUseCaseStep` (`UseCase` layer, `details: { index, reason, code, pointer? }`) for an unknown or malformed step, a bad or repeated `as`, a reference to an unbound name, a `$context` without a declared context, a path of `$input` or `$context` the blueprint lacks at any depth (`$input.address.zipp`, `$input.tags.first`, `$input.name.length` below a string; a list has its indices and its `length`, a number, as in `$input.tags.length`; below a key of a record that its blueprint lacks but its class has, such as a getter, the path is not followed), an unknown repository, action, use case or environment, a `find` of a write action, a `build` that is not a record class, an `ensure.error` or a class of a `catch` missing from `errors`, a `retry` out of its bounds, a `change.key` that is not a change key of the class `build` made, and a missing, repeated or misplaced `return`. For a step inside a list of `cases`, or a part of an expression, `pointer` says where it is from the step at `index`. A `change` or `invoke` on something that is not a record, or on a member it lacks, throws `InvalidUseCaseStep` with the `index` while the steps run. In an application, the classes of `build`, `ensure.error` and `catch` must be registered (`UnregisteredApplicationReference`); `describe()` gives `implementation: { kind: "steps", steps }` with them by name (`"User"`, `"UserAlreadyExists"`, or `{ core: "RepositoryUniqueViolation" }` for an exported exception) and `run.fn` as `{ kind: "opaque" }` (its `params` by their fields, as the `input` of a use case). A subclass that overrides `execute` is hand-written, so it is `{ kind: "opaque" }`.

#### Children with a find

Experimental. `include` loads the children of each entity a `find` gives, their number, or values added up over them, with one query for each include:

<!-- docs:code skip: two steps of a steps array, shown alone -->
```ts
{
	find: "projects.findById",
	args: ["$input.id"],
	include: {
		languages: { orderBy: [{ key: "code" }], limit: 20 },
		versions: { count: true },
	},
	as: "project",
},
{ return: { name: "$project.entity.name", languages: "$project.languages", versions: "$project.versions" } },
```

- Each key is a repository in `dependencies` whose `parents` name the repository read, so `describe()` and the graph show what the use case reads. An include that is not one, or a relation no `parents` declares, is an `InvalidUseCaseStep` (`invalid_include`) when the use case is declared.
- `as` is `{ entity, languages, versions }`, or a list of those for a read that gives a list (in `items` for `findPage` and `findCursor`). With `strictSteps`, TypeScript knows both.
- The options are `where`, `orderBy`, `limit` (per entity), `count`, `by` and `give`. Their values take references, except those of `give`, which is written out. What each does, and what the provider needs, is in [Include](repositories.md#include).
- A repository is included once in a step: for its children and their number, use two steps.

#### Full-text search in a step

Experimental. A `find` of [`search`](repositories.md#full-text-search) takes the text, then the query, and binds the page:

<!-- docs:code skip: one step of a steps array, shown alone -->
```ts
{
	find: "articles.search",
	args: ["$input.q", { where: { section: "$input.section" }, limit: 10 }],
	as: "page",
},
```

Give the text a `max` of 200 in the input, so that a longer one is a 400 of its own.

#### Aggregates in a step

Experimental. A `find` of [`aggregate`](repositories.md#aggregate) counts and adds up by group, and binds the list of its rows:

<!-- docs:code skip: two steps of a steps array, shown alone -->
```ts
{
	find: "orders.aggregate",
	args: [{
		where: { paidAt: { gte: "$input.from" } },
		by: ["shop"],
		give: { orders: "count", revenue: { sum: "total" } },
	}],
	as: "shops",
},
{ return: { shops: "$shops" } },
```

The values of `where` take references. Write `by` and `give` out: with `strictSteps`, TypeScript reads the type of the rows from them. A key of `by` can come from the input in a step written in TypeScript, and the caller then chooses what to group by: list the keys you allow, with an enum in the input. The response declares the rows as a list of a blueprint, which is what OpenAPI and the typed client describe.

#### Writes over many rows

Experimental. `patchMany`, `incrementMany` and `deleteMany` run the [actions of those names](repositories.md#writes-over-many-rows), and bind how many entities they wrote:

<!-- docs:code skip: two steps of a steps array, shown alone -->
```ts
{
	patchMany: "tasks",
	where: { listId: "$input.listId", ownerId: "$context.userId" },
	set: { status: "done" },
	limit: 500,
	as: "written",
	catch: { RepositoryLimitExceeded: TooManyTasks },
},
{ return: { done: "$written.count" } },
```

- The keys of `where`, the branches of its `or` and the `limit` are written in the step: a reference gives the value of a key, never the keys nor how many rows. A `where` that is empty, or a reference as a whole, is an `InvalidUseCaseStep`.
- A reference that gives no value matches nothing, under `not` too, so an optional input that is left out writes no row.
- The tenant of a scoped repository always applies. The owner is a condition as any other: write it, as above.
- Without the `catch`, past the limit the use case throws `RepositoryLimitExceeded`, which is among its errors: an output answers 409.

#### A scope of the caller

`ensure: "holds"` passes when the caller has the scope `value`, a text or a reference to one: in the tenant of the call when the use case declares [`access.tenant`](auth.md#access-per-tenant), or everywhere; only everywhere without it. It is for a check that `access`, made before anything is read, cannot make:

<!-- docs:code skip: one step of a steps array, shown alone -->
```ts
{ ensure: "holds", value: "entries:publish", error: MayNotPublish },
```

The caller is the one an output gives. With none (a job, `command.run` or `execute` in process, an anonymous call) the step fails with its `error`, and so does a reference whose value is not a text. A sink authenticates only an operation that declares a non-public `access`, so a use case an output serves needs one for the step to pass: `access: {}`, any authenticated caller, is enough. In `afora.json` the warning `holds_without_caller` says when it is missing. A use case run by a `call` asks for the same caller, by its own `access`. With `access.tenant`, the use case must declare that context key.

#### Expressions

Experimental. An expression is a condition or a value computed from others, written as a JSON tree with one operator per object. `ensure` takes one in place of a kind:

<!-- docs:code skip: one step of a steps array, shown alone -->
```ts
{
	ensure: { and: [{ eq: ["$entry.status", "published"] }, { not: "$canPublish" }] },
	error: NotAllowed,
},
```

| Operator                     | Takes                    | Gives                                                                                       |
| ---------------------------- | ------------------------ | ------------------------------------------------------------------------------------------- |
| `eq`, `ne`                   | two operands             | whether they are equal, or not: strict deep equality, with no conversion between types       |
| `lt`, `lte`, `gt`, `gte`     | two operands             | their order, between two numbers or two strings (by code point); `false` for anything else   |
| `in`                         | an operand and a list    | whether an item of the list equals it; `false` when the second is not a list                 |
| `and`, `or`                  | a list of operands       | whether each one is `true`, or one at least                                                  |
| `not`                        | one operand              | whether it is not `true`                                                                     |
| `exists`                     | one operand              | whether it is neither `undefined` nor `null`                                                 |
| `coalesce`                   | a list of operands       | the first that is neither `undefined` nor `null`, else the last                              |
| `concat`                     | a list of operands       | the texts and numbers joined in one text; `undefined` when one is anything else              |

An operand is a reference, a literal, a list of operands, or another expression. An object that is data goes in `{ literal: ... }`, as a string that starts with `$` does.

- **An expression never throws over data.** A missing path is `undefined`, and a comparison that means nothing is `false`. An error that a getter of a record throws is not hidden.
- **It reads data only.** A function is `undefined`, so a member every object inherits (`$post.toString`) does not exist, and neither do `__proto__`, `constructor` and `prototype`.
- **Only `true` holds.** A condition whose value is a text or a number does not pass, and `{ not: "$text" }` does.
- **Two missing values are equal.** `{ eq: ["$post.ownerId", "$context.userId"] }` passes when neither is there: where a key may be absent, add an `exists` in the `and`.
- **Dates.** Values of the Std properties are texts: two of the same form in UTC (`2026-12-22T10:00:00Z`) are in order as texts, and two with different offsets are not. A `Date` that a function gave has no order here; `ensure: "lessThan"` compares two of them.
- **Bounds.** An expression nests at most 16 levels and has at most 256 nodes, and `eq` compares values down to 64 levels: two that differ only further down are not equal.

An invalid tree, or a reference to what is not in scope, throws `InvalidUseCaseStep` at declaration, with the JSON Pointer from the step in `details.pointer` (`/ensure/and/0/eq/1`). What each operator means is also written as data that another implementation can check itself against ([Conformance](conformance.md#expressions-of-steps)).

### Computed values

Experimental. Where a step takes a value, `{ expr: <expression> }` is what the [expression](#expressions) gives: a default, an id made of others, a boolean. `$now` is the time of the call.

<!-- docs:code skip: some steps of a steps array, shown alone -->
```ts
{
	find: "members.findById",
	args: [{ expr: { concat: ["$context.workspaceId", ":", "$context.userId"] } }],
	as: "member",
},
{ change: "$task", key: "status", value: { expr: { coalesce: ["$input.status", "in_review"] } } },
{ change: "$task", key: "movedAt", value: "$now" },
```

- **`$now` is one text for the whole call,** such as `"2026-12-22T10:00:00.000Z"`, also in the steps of an `each`. It is read when the steps start, from the clock of the application or of `withRuntime`, so `manualClock` sets it in a test. A use case that a `call` runs has its own.
- **`concat` never gives a text with a missing part.** When an operand is not a text or a finite number, the whole is `undefined`. A number is written as in JSON.
- **Only `{ expr }` is computed.** An object that has other keys, or whose `expr` is a reference, a list or a `{ literal }`, is a mapping. `{ literal: { expr: ... } }` is data as it is.
- **A reference stays a reference** where a step asks for one: `change`, `invoke`, `each`, `cases`, `collect`, and `args` given as a whole.

#### Counters

Experimental. `increment` adds to number keys of a stored entity in one atomic write, so concurrent calls lose nothing, where a `find`, a `change` and an `update` would lose one of two. A quota adds first, and then checks what it got:

<!-- docs:code skip: two steps of a steps array, shown alone -->
```ts
{
	increment: "counters",
	id: "$counterId",
	by: { used: 1 },
	create: { metric: "$input.metric", period: "$period" },
	as: "counter",
},
{ ensure: "atMost", value: "$counter.used", other: "$limit", error: QuotaSpent },
```

- **`by`** has the number keys of the entity's `change` list to add to, each with a number, a reference or a [computed value](#computed-values). A key that is not one is refused at declaration (`invalid_change_key`). A fraction for an integer, or a number that is not a multiple of an integer `multipleOf` of the key, is refused too: at declaration when it is written there. A reference that gives one, or gives no number, is `InvalidRepositoryIncrement` while the steps run, and nothing is written.
- **`create`** is the entity to create when the `id` holds none, as in [`increment(id, deltas, { create })`](repositories.md): each delta is added to its value there, or to 0. Of two calls at once, one creates it and both are counted. Without `create`, that is `RepositoryEntityNotFound`.
- **`as`** binds the entity as stored after the write, so what an `ensure` checks is the count of this call.
- **It is a write.** `catch` and `retry` apply as to the others, a `retry` after it in a transaction is refused, and a scoped repository keeps the tenant. The repository needs the action `increment`.
- **The minimum and the maximum of a key do not limit it.** The sum is stored before it is validated, so one past them leaves a row that cannot be read. When a delta may go past them, run the use case in a command with `transaction: true`, which undoes the write (not on `@afora/dynamodb`, which has no transaction: check the bound before the step, or [write with a `where`](repositories.md#writes-over-many-rows)), or leave the key unbounded and check with an `ensure`.
- **A call that is refused has already counted,** unless a transaction undoes it: run the use case in a command with `transaction: true` when a refused call must not count.

#### Conditions and cases

Experimental. A step with `when` runs only if the expression is `true`. When it is skipped, nothing of it is read, and the name of its `as` is bound to `undefined`. A `return` with `when` ends the use case early, with that response:

<!-- docs:code skip: steps of a steps array, shown alone -->
```ts
{ find: "posts.findById", args: ["$input.id"], as: "post" },
{ when: { eq: ["$post.status", "published"] }, return: { post: "$post" } },
{ when: { exists: "$input.title" }, change: "$post", key: "title", value: "$input.title" },
```

`cases` takes a reference, and its value chooses which list of steps runs:

<!-- docs:code skip: steps of a steps array, shown alone -->
```ts
{
	cases: "$existing",
	present: [{ update: "users", value: "$existing", as: "saved" }],
	absent: [{ create: "users", value: "$built", as: "saved" }],
},
{
	cases: "$order.status",
	of: {
		paid: [{ call: "ship", input: { id: "$order.id" } }],
		cancelled: [{ return: { order: "$order" } }],
	},
	default: [{ ensure: "absent", value: "$order", error: OrderNotReady }],
},
```

- **`present` and `absent`**, one or both: `absent` runs when the value is `undefined` or `null`, and `present` for any other, `false` and `0` included.
- **`of`**, a list per value: a text chooses the list with its name, and a number or a boolean the one written as in JSON (`"2"`, `"true"`). Any other value, or one without a list, runs `default`. Without a `default`, nothing runs.
- **An early `return` is an ordinary end.** The response is validated, the events are published and the transaction of the command is committed. To undo what was written, throw: an `ensure` that fails rolls it back.
- **What ends the steps.** The last step is a `return` without `when`, or a `cases` in which every list ends with one. A step after such an end is refused, as it never runs.
- **Names.** A list reads what is bound before it, and cannot bind a name of it again. After the `cases`, a name is in scope only when every way through it binds the name: every list that does not return, with a `default` (or both `present` and `absent`) and no `when` on the step itself. A name only some lists bind can be bound again later.
- **Position.** The errors of a step in a list have the `index` of the outer step, and the JSON Pointer from it in `details.pointer`: `/present/0`, `/of/paid/0`.

Lists nest about eight deep. These forms run the same way on the [step engine](#running-on-the-step-engine).

#### A step per item

Experimental. `each` takes a reference to a list and runs its `steps` once per item, in order and one at a time:

<!-- docs:code skip: one step of a steps array, shown alone -->
```ts
{
	each: "$others",
	item: "other",
	steps: [
		{ change: "$other", key: "isCurrent", value: false },
		{ update: "versions", value: "$other", as: "saved" },
	],
	collect: "$saved",
	limit: 100,
	as: "unset",
},
```

- **`item`** is the name of the item inside `steps`. It and the names the steps bind are not in scope after the step.
- **`collect` and `as`** go together: `as` binds the list of what `collect` references at the end of each run. An `undefined` is left out, so an item whose step a `when` skipped adds nothing. An `each` that its own `when` skips binds `as` to `undefined`, not to an empty list.
- **`limit`** is the most items the list may have. Above it, or on a value that is not a list, the step throws `InvalidUseCaseStep` before it runs any (`limit_exceeded`, `invalid_target`). For a list that comes in the input, a `maxItems` in the blueprint answers the caller with a validation issue instead.
- **An error stops it.** The items after it do not run, and what the items before it did stays, unless the transaction of the command rolls it back. The error keeps its class and its `details`, and its `trace` has a frame with the step and the item, both counted from 0: `UnsetOthers (step 1, item 3)`.
- **A `return` in `steps`** ends the use case, as anywhere.

The items are those the list has when the step starts. There is no concurrency.

#### Errors and retries

Experimental. `find`, `create`, `update`, `delete`, `restore`, `increment`, `patch`, `patchMany`, `incrementMany`, `deleteMany`, `call`, `service` and `run` may say what an error becomes, with `catch`, and when to run again, with `retry`:

<!-- docs:code skip: steps of a steps array, shown alone -->
```ts
{
	run: "listRepositories",
	fn: listRepositories,
	as: "repos",
	catch: { GitHubDirectoryError: GitHubUnavailable },
},
{
	create: "deploys",
	value: { site: "$input.site" },
	as: "deploy",
	retry: { times: 4, delay: 50, when: ["RepositoryUniqueViolation"] },
},
```

**Names.** Both name an error by the `name` of the exception, as it reaches the step. An error that is not an afora exception has its own name (`TypeError`), even when a layer in between wrapped it, and `UnexpectedError` as well. What neither names passes through unchanged.

**`catch`** throws the exception it maps to, with the original as its `cause`, so the `trace` starts where the error did. The class must be in `errors`, and its message must need no `details`, as there are none to give it. The use case still fails: to go on after an error, use [`try`](#steps-after-an-error).

**`retry`** runs that step again, `times` more at most (1 to 10), waiting `delay` milliseconds before each (0 to 10,000; none by default), while it fails with what `when` names. The steps before it do not run again, so a value they made is the same in every attempt. After the last attempt, or on another error, the error goes to `catch`, if there is one.

- **A failed attempt leaves nothing in the call.** It binds no name, and the events it collected are dropped. The events an entity already had before the attempt go back to it, to be collected by the next one.
- **Outside a transaction, what an attempt wrote stays written.** This is about a `call` or a `run` with more than one write: retry it only when running it twice is safe.
- **In a transaction** (a command with `transaction: true`), each attempt has a transaction of its own inside it, a savepoint in SQL, so that what a failed one wrote is undone. On Postgres it is also what lets the next one run: there, a statement that fails aborts the transaction it is in. A `delay` keeps the transaction open.
- **In a transaction, not after a write.** Once the call has written, a step with `retry` throws `InvalidUseCaseStep` (`retry_unavailable`) before it runs, whether or not it would have needed another attempt. A second item of an `each` comes after the writes of the first. Put the step before the writes, or run the use case in a command without a transaction. The validation of an `afora.json` reports it (`retry_after_write`), for the writes that the steps show.
- **The writes seen are those of the methods of a repository**, called from the steps or from code. One that a method of your own makes in another way, through `provider.insert` or `super.create`, is not seen, and a step with `retry` after it is not refused. Its attempts still have a savepoint each, so the write stays and only what a failed attempt did is undone.
- **What a `run` changed in memory stays when the writes stay**, such as an entity it was given. An event it raised on that entity stays there too, and the next attempt raises another: raise it in a step after the one with `retry`. Where an attempt has a savepoint, the entities it changed are put back with it, as [after a `try`](#steps-after-an-error).

#### A call to a service

Experimental. A `service` step calls a method of a [service](#services) the use case depends on, named as `find` names an action:

<!-- docs:code skip: steps of a steps array, shown alone -->
```ts
{ update: "entries", value: "$entry", as: "saved" },
{ service: "search.index", args: ["$saved"], as: "indexed" },
```

The call is the one a hand-written `execute` makes: the factory of the service gets the same `ServiceScope`, `execute({ search: fake })` and `replace` take its place, and with a `trace` it has its span, under the one of the step. A service that no application gives throws `ServiceNotBound`.

- **`as`** binds what the method gives, awaited. **`catch` and `retry`** apply, as to any step that calls something.
- **What is checked.** The declaration checks that the service is a dependency and that the method has a name a service may give (not `constructor`, nor another member of every object). A value has no list of methods to read, so one it lacks is `InvalidUseCaseStep` when the step runs (`invalid_target`). In TypeScript the name of the method is checked, and with [`strictSteps`](#strict-steps) its `args`, how many there are, and what `as` holds.
- **A service that is a function** has no method to name: call it from a [`run`](#steps) step.

**What a service did is not rolled back.** A file stored or a message sent stays when the command fails after it, and a `try` does not undo it either. When the command has one connection for all its writes, it is held from the first query to the end, a slow service included, so call a service before the first query where the rule allows it, or in a [job](jobs.md) that an `enqueue` stores with the rest and that runs after the commit.

#### Steps after an error

Experimental. `try` holds a list of steps, and its `catch` says what follows when one of them fails:

<!-- docs:code skip: a step of a steps array, shown alone -->
```ts
{
	try: [
		{ run: "capture", fn: capture, args: ["$input.url"], as: "captured" },
		{ call: "store", input: { captured: "$captured" } },
	],
	catch: [
		{
			on: ["AddressRefused"],
			steps: [
				{ call: "block", input: { id: "$input.id" } },
				{ return: { status: "blocked" } },
			],
		},
		{
			when: { gte: ["$delivery.attempt", 5] },
			as: "error",
			steps: [
				{ call: "fail", input: { id: "$input.id", reason: "$error.name" } },
				{ return: { status: "failed" } },
			],
		},
	],
},
```

The first entry whose `on` and `when` match runs its `steps`, and the use case goes on after the step. An entry with neither is for every error, and must be the last. An empty list of `steps` goes on without doing anything.

- **`on`** has names of errors, as [`catch` and `retry`](#errors-and-retries) know them. **`when`** is an [expression](#expressions) over the names in scope at the step.
- **Prefer `on`.** An entry with neither also handles a refusal of access or of the tenant, so what a check in the list refused would go on.
- **`as`** binds `{ name }`, the name of the error, in the `steps` of its entry. The message and the details are not there, as they may hold what the answer must not show.
- **An error that no entry is for passes through unchanged,** and so does one of the `steps` of an entry: only a `try` around it can catch it. `InvalidUseCaseStep` always passes through, as it says that a step cannot run as it is written (`args` that are not a list, an argument its `params` refuse).
- **Names** follow the rule of `cases`: one that a list binds is in scope after the step only when every list that does not return binds it. What the list of `try` bound is not in scope in `catch`.
- **A `return`** in any of the lists ends the use case, and keeps what was written.

What the failed list did depends on the command:

- **In a transaction** (a command with `transaction: true`), the list has a savepoint of its own. When it fails, what it wrote, the events it collected and the jobs it stored are undone before the `catch` runs, and what came before the step stays. The entities it changed are put back with their rows, wherever they are held: values, `version`, `deletedAt` and the events they raised, so the `catch` can change and write them again. This follows the call with `AsyncLocalStorage`; a runtime without it (a browser, Workers without `nodejs_compat`) puts back only those in scope, not one held by an instance of a class of yours, and looks through the scope at each `try`. It may come after a write. On Postgres it is also what lets the next steps run, since a statement that fails there aborts what it is in.
- **Without one nothing is undone.** What the list wrote before it failed stays, with its events and its jobs, so the steps of the `catch` find it there.
- **The rest is never undone**: a message sent, a call to another system, a plain object a `run` changed, what the class of an entity keeps outside its blueprint.
- A provider with no savepoints refuses the step, before the list runs: `InvalidUseCaseStep`, with the code `try_unavailable`. It is told then and not at declaration, as only what is open knows. `inMemoryProvider()` and `@afora/drizzle` have savepoints.

A `retry` in the list runs its attempts first, and the `catch` gets the last error. It is refused there too after a write.

### Changing several keys

A `change` with `from` and `keys` applies a partial update in one step: each key of `keys` is read from the object `from` references, and changed when it is there.

<!-- docs:code skip: one step of a steps array, shown alone -->
```ts
{ change: "$project", from: "$input", keys: ["name", "tagline"], clear: "empty", trim: true, as: "changed" },
```

- A key that is absent or `undefined` in `from` keeps what the record has. Any other value goes through the property of the key, as `record.change[key](value)` does.
- `clear: "null"` clears an optional key given `null`, as an input field made with [`clearableOf`](blueprints.md#a-key-that-null-clears) gives it. `clear: "empty"` clears it for `null` and for `""` too, as a form sends an emptied field. Without `clear`, both go to the property.
- `trim: true` trims texts before they are compared and changed, so that spaces alone are empty.
- An empty value that the input gives for a required key is `InvalidUseCaseInput`, a 400 with an issue at the key of the input, and the record does not change. One that comes from elsewhere (a literal, a result, a computed value) is `PropertyRequired`, a 500: the steps are wrong, not the call. A value the property refuses for another reason is a 500 too, so give the input a field with the same rules.
- `keys` holds change keys of the record, each once. A sensitive key is refused, as in the standard `update`: change it with `key` and `value`. A `clear` that reaches no optional key is refused at declaration when the record is known there, and when the step runs otherwise.

`clear` works in the form with `key` and `value` too, for that key.

### Strict steps

With `strictSteps: true`, TypeScript checks the steps written inline in `useCaseOf` as it checks a hand-written `execute`. The steps are read in order, each against the values in scope: the input, the context, the environments and the results of the earlier steps, typed (`find` gives what the repository method returns, `build` the instance, `change` the record, `invoke` and `run` what the method or function returns, awaited, `call` the response of the use case). An `ensure: "exists"` on a bound name removes `undefined` from it for the steps after. A `change` with `ifPresent: true` takes a value that may be `undefined`, such as an optional field of the input, since the step is skipped when the value is absent; without `ifPresent`, or with `ifPresent: false`, the value must be defined.

<!-- docs:code continue -->
<!-- docs:code expect-error: Type '"$input.emial"' is not assignable to type '"$input.email" | "$input.plainPassword" | "$input.name"'. Did you mean '"$input.email"'? -->
```ts
class StrictRegister extends useCaseOf({
	name: "Register",
	blueprint: RegisterInput,
	response: UserResponse,
	dependencies: { users: Users },
	errors: [UserAlreadyExists],
	strictSteps: true,
	steps: [
		// Type '"$input.emial"' is not assignable to type '"$input.email" | "$input.plainPassword" | "$input.name"'. Did you mean '"$input.email"'?
		{ find: "users.findByEmail", args: ["$input.emial"], as: "existing" },
		// ...
	],
}) {}
```

- every reference must name a value in scope, at any depth (`$input.address.zip`, `$existing.email`, `$env.mail.FROM`); a name bound by a later step is an error;
- the `args` of `find`, `invoke` and `run` must fit the parameters of the repository method, the record method and the function (for `run`, a parameter of the function after the `args` must take the `{ context, dependencies }` the interpreter adds); the `values` of `build` the input of the record class, keys included (a missing key or one it does not declare is an error); the `value` of `change` the change key, and of `create`, `update`, `delete` and `restore` the repository method; the `id`, `by` and `create` of `increment`, and the `id`, `set` and `where` of `patch`, that method too; the `input` of `call` the input of the use case;
- the id of another entity that a plugin holds (an `OwnerId`, such as the `ownerId` of `ownable`: `string | number`) is taken where a text or a number is, since the step parses it or looks it up: `{ find: "users.findById", args: ["$doc.ownerId"] }`. The `args` of `run`, `invoke` and `service` must fit as they are;
- `invoke.method` must be a public method of the record, and `change.key` one of its change keys;
- the `return` must fit what the response blueprint takes, keys included (a missing key, a value of another type, or a result that may be `undefined` is an error);
- the values of `ensure` and `details` are checked as references only, but for the `value` of `holds`, which must be a text;
- the operands of an expression are checked as references, and those of `lt`, `lte`, `gt` and `gte` must be numbers or texts, absent ones included, as those of `concat`. The value of an `{ expr }` must fit where it is: a `concat` with a part that may be absent is `string | undefined`. `ensure: { exists: "$found" }` removes `undefined` from the name as `ensure: "exists"` does, and so does an `exists` in an `and`;
- the result of a step with `when` may be `undefined` for the steps after. What its condition says `exists` is there for the step itself, what chose `present` is there in that list, and after `{ when: { not: { exists: "$found" } }, return }`, or a `cases` whose `absent` returns, the name is there for good. A list of `cases` is checked as the steps are.
- `each` must reference a list, which types the `item`; its `as` is the list of what `collect` references, without `undefined`.
- the method of a `service` step, its `args` and how many there are must fit the type of the service. A `serviceOf` with no type takes any;
- the lists of a `try` are checked as those of `cases`, and the `as` of an entry of its `catch` is `{ name: string }`.

A reference that does not fit is reported with the references that would (`'"$input.emial"' is not assignable to type '"$input.name" | "$input.email" | ...'`), and the editor offers them inside a `"$"` string. When no reference in scope fits, the error names the type that is taken (`Type 'string' is not assignable to type 'number'`); when a reference only fails because it may be `undefined` (the result of a `find` before an `ensure: "exists"`), the references offered include the hint `"$found.email may be undefined: ensure it exists first"`. A path through a value that may be `undefined` (the result of `findByEmail`, an optional key) resolves to a possibly `undefined` value, as `followPath` reads it. A list index is typed as the item. Paths are offered three keys deep below their root.

Checking costs the editor about 10,000 more type instantiations per edit (19%) on a use case of five steps (see `bun run test:type-perf`), which is why it is opt-in. It only applies to steps written inline (a tuple); steps built at run time are checked at declaration only. `strictSteps` has no effect at run time and must be a boolean. The code [codegen](../packages/codegen/README.md) generates from `afora.json` declares it.

**Renaming a key or a dependency.** The references are strings, so an editor rename (F2) of a key of a blueprint, of a dependency name or of a repository action does not touch the `"$..."` and `"<repo>.<action>"` strings of the steps. Nothing goes stale silently:

| Mode                  | What a rename leaves behind                                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `strictSteps: true`   | A compile error at every stale reference, with the references in scope offered in its place; each one is fixed by hand.                                                                                     |
| without `strictSteps` | TypeScript checks the dependency and action names (`"users.findByEmail"`); a stale `$input.<key>` or `$<name>.<key>` throws `InvalidUseCaseStep` when the module loads (at declaration), not in the editor. |

So write hand-written steps with `strictSteps: true`. The code generated from `afora.json` always declares it, and there the spec is the source: rename the key in `afora.json`, and `afora-codegen check` reports every reference that still names the old key, but for those it does not type, such as a key of the input or the response of a `call` to a standard use case ([The types of the steps](afora-json.md#the-types-of-the-steps)): type-checking the generated code reports these. This is a known cost of steps against a hand-written `execute`, whose property accesses the editor renames; afora does not ship a language service plugin or typed references for it, so that steps stay the same plain data in TypeScript, in `afora.json` and in `describe()`.

### What steps have, and when to write code

Steps are for a rule that is a sequence: read, check, build, change, store, call and return, in order. Each step names declared things (a repository action, a record class, an exception, a dependency) and values that are references or literals, so the whole rule is data that a spec, a reviewer or an agent can govern: `useCaseOf` and the `afora.json` validator check every name and path, `describe()` reports the rule, and [`afora.json`](afora-json.md) generates it and extracts it back unchanged.

[`examples/rental`](../examples/rental/README.md) is an application whose use cases are all steps.

The vocabulary is the table above. A step can be skipped, end the use case early or choose between lists ([Conditions and cases](#conditions-and-cases), experimental), a list of steps can run per item of a list ([A step per item](#a-step-per-item), experimental), and another can follow an error ([Steps after an error](#steps-after-an-error), experimental). There is no other loop (`while`). The [expressions](#expressions) of `when` and `ensure` are conditions, as data, and a [computed value](#computed-values) is a default, a joined text or a boolean: there is no arithmetic. From 27.0 on the vocabulary is bound by compatibility: a step added once stays in every later version.

A step that calls something can translate its errors and run again ([Errors and retries](#errors-and-retries), experimental). The experimental forms are outside that compatibility until they are promoted ([VERSIONING.md](../VERSIONING.md#what-is-not-the-contract)). Their meaning (scope, order of evaluation, errors) comes from a specification that exists, the one of [`@esteira/core`](https://www.npmjs.com/package/@esteira/core), and not from a small language invented here. afora keeps its own vocabulary and translates it, so a change of the engine does not change a spec.

What does not fit leaves the steps in one of two ways, and neither changes the declaration:

- **A value computed from others by more than an [expression](#computed-values)** (a hash, a total, a slug): keep the steps and add a `run` step with a function. The function is code; the flow stays data.
- **A rule that branches at every turn, runs items at the same time, or reads better as code**: implement the use case in code. In TypeScript, the class drops `steps` and overrides `execute`. In `afora.json`, `implementation` becomes `{ "import": "../handlers/reserve#Reserve" }`: the generator writes `export abstract class ReserveBase extends useCaseOf({...}) {}` with the same declaration (in `reserve.use-case.ts`), and the hand-written `Reserve` extends it and implements `execute`. The input, response, context, dependencies, errors, route and access stay declared, so the response is still validated, the errors are still listed, and every use case that depends on it stays as it is, a steps use case that `call`s it included. A class that declares another `route`, `access`, `input`, `response`, `context`, `errors`, `idempotent` or `limits` than the spec is refused when the application is declared ([what is compared](afora-json.md#a-class-is-checked-against-its-spec)). [When steps are not enough](afora-json.md#when-steps-are-not-enough) shows the move, before and after.

Bending a rule into steps with flags and `ensure` tricks to avoid code is not the intent: a use case implemented in code is the supported way out, not a failure of the spec.

### Running on the step engine

A plain list of steps is interpreted by `@afora/core`. `stepsOf`, from `@afora/core/steps`, gives the same list to run on a step engine, [`@esteira/core`](https://www.npmjs.com/package/@esteira/core):

```ts
import { blueprintOf, useCaseOf } from "@afora/core";
import { stepsOf } from "@afora/core/steps";

class Greet extends useCaseOf({
	name: "Greet",
	blueprint: blueprintOf((ctx) => ({ name: ctx.text })),
	response: blueprintOf((ctx) => ({ name: ctx.string })),
	strictSteps: true,
	steps: stepsOf([{ return: { name: "$input.name" } }]),
}) {}
```

- **The use case is the same.** The validation at declaration, `strictSteps`, `describe()`, the response, the errors with their details and trace frames, the events, the transaction, the overrides of `execute` and the spans do not change. The engine adds no error and no span of its own, and captures no value. When a `run` step calls a pipe of your own and it fails, `failureOf` of `@esteira/core` describes the outer pipe, the one of the use case; give it `error.cause` when what your pipe threw was not an afora exception, since the use case wraps it.
- **Today there is no need to choose it.** It runs the vocabulary above and nothing more, and a plain list keeps working with no new import.
- **The choice belongs to the list.** Nothing is registered when the entry is imported, and a copy (`[...steps]`) is a plain list again. `afora.json` has no field for it: the generated code declares plain lists, and extraction gives the same steps for both.
- **Only this entry loads the engine**, about 28 kB gzipped by itself. An application that does not import `@afora/core/steps` does not ship it, although the package is installed with `@afora/core`.
- **With `stepsOf`, the editor helps less.** It does not know the dependencies of the use case, so it does not complete their names, and a wrong one is reported on `steps`, not on the step.

The entry is experimental (see [API tiers](api-tiers.md)).

## Plugins

A use case plugin is a use case that is made for a repository: its blueprints, dependencies and steps follow the entity, the actions the repository declares and the record plugins of the entity. The [standard ones](std-use-cases.md) (`create`, `list`, `publish`...) are plugins; this is how to write another.

```ts
import {
	type AnyRepository,
	blueprintBuilderOf,
	blueprintOf,
	entityOf,
	type EntityOfRepository,
	type Id,
	repositoryOf,
	type StepsUseCaseConstructor,
	UseCaseEntityNotFound,
	type UseCaseTarget,
	useCaseCatalogOf,
	useCasePluginOf,
} from "@afora/core";

const fields = blueprintBuilderOf();

class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
const Posts = repositoryOf({ entity: Post, actions: ["findById"] });

type GetMaker = <Repository extends AnyRepository>(
	repository: Repository & UseCaseTarget<Repository, "findById">,
	options?: { readonly name?: string },
) => StepsUseCaseConstructor<
	{ readonly id: typeof Id },
	{ readonly item: EntityOfRepository<Repository> },
	{ readonly repository: Repository }
>;

const get = useCasePluginOf<"get", GetMaker>("get", {
	description: "Finds an entity by id.", // optional
	version: "1.0.0", // optional, the default
	requires: { actions: ["findById"] }, // and plugins: ["publishable"]
	compile: (target, options) => ({
		name: (options.name as string | undefined) ?? `Get${target.entityName}`,
		blueprint: fields(() => ({ id: target.field("id").field })),
		response: fields(() => ({ item: target.entity })),
		dependencies: { repository: target.repository },
		errors: [UseCaseEntityNotFound],
		steps: [
			{ find: "repository.findById", args: ["$input.id"], as: "found" },
			{ ensure: "exists", value: "$found", error: UseCaseEntityNotFound },
			{ return: { item: "$found" } },
		],
	}),
});

const GetPost = get.make(Posts); // a class, as useCaseOf({ steps }) gives
const Generics = useCaseCatalogOf(get); // for commandBuilderOf, see Commands
```

`compile` gives the settings of `useCaseOf` with `steps`, so what a plugin makes is an ordinary steps use case: validated at declaration, described by `describe()`, with scope, events and overrides as any other. A use case that [answers in parts](parts.md) has no steps: in their place, `compile` gives `parts` and `stream`, an async generator that yields them and returns the response, as `async *stream(input, { dependencies, context, signal })` (experimental). It gives exactly one of the two, else `make` throws `InvalidUseCasePlugin`. `describe()` shows such a use case with its plugin and `implementation: { kind: "opaque" }`, and a [formula](formulas.md) that has one refuses `before` and `after` for it. Its two arguments are the target and the options of the call (a plain object, `{}` when none):

| `target`                                          | Is                                                                                                                                                                                              |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repository`, `repositoryName`                    | the repository the use case is for, to list in `dependencies`                                                                                                                                   |
| `entity`, `entityName`                            | its entity class and name (the declared `name`, else the name of the class)                                                                                                                     |
| `actions`, `deletion`, `changeKeys`, `uniqueKeys` | what the repository and the entity declare                                                                                                                                                      |
| `fields`, `field(key)`                            | a plan of each key: `field`, `kind` (`property`, `blueprint`, `list`, `record`, `entity`, `entity-list`), `identity`, `plugin`, `sensitive`, `unique`, `optional`, `change`, `related`, `input` |
| `relation(key, actions?)`                         | the repository of the entity a key holds, taken from the `relations` of the target, to load it by id                                                                                            |
| `unavailable(reason)`                             | throws `UseCaseUnavailable` for an option the entity cannot satisfy                                                                                                                             |

The `input` of a plan is what an input blueprint takes for the key: the key and its field, `<key>Id` and the `id` field of the related entity for a key that holds an entity, or the property a `PropertyInput` accepts (see [Properties](properties.md)), whose `convert` the plan then carries. `useCaseTargetOf(repository)`, from `@afora/core/experimental`, gives the same target outside a plugin.

`plugin.make(repository, options)` gives one class per repository and options: the same call anywhere gives the same class (options are compared by value, classes among them by identity), which is what lets a command, an application and a test name the same use case. It throws `UseCaseUnavailable` (`UseCase` layer, `details: { repository, reason, missing }`) when the repository lacks an action of `requires.actions` or the entity a record plugin of `requires.plugins`, `InvalidUseCasePlugin` for what is not a repository or options that are not a plain object, and whatever `useCaseOf` throws for the compiled steps. `useCaseOriginOf(UseCase)` gives `{ plugin, repository, options }` for a class a plugin made (and for a class extending it), `undefined` otherwise.

`requires` also says which keys the use case reads in the store, so that one the store cannot read is refused with `UseCaseUnavailable` when the use case is declared, and by `validateSpec` when the plugin is one of afora or of a formula (experimental):

<!-- docs:code skip: one option of a plugin, shown alone -->
```ts
requires: {
	actions: ["findMany"],
	plugins: [],
	// Matched, ordered or added to by a call: it cannot be `encrypted`.
	reads: { repository: ["status", { option: "orderBy", or: "createdAt" }] },
	// Copied to another key or another entity: nor can it be `sensitive`,
	// or hold a record, a list or an entity with something that is.
	copies: { "repository.product": ["price"] },
},
```

Each entry is a place and its keys: `repository`, or an option that holds another repository, then the keys that hold an entity. `{ option }` is the key an option names, and `or` the one without the option.

The second type argument is the call signature of `make`. TypeScript cannot derive it from `compile`, which returns data, so a plugin that wants typed inputs and responses states it; without it any repository is accepted and the class is `AnyUseCaseClass`. `UseCaseTarget<Repository, Actions, Members, Plugin>` is the precondition, written as an intersection with the repository argument: it is nothing when the repository declares every action and its entities have the members of the record plugin, and otherwise a type that names what is missing, so the error reads `MissingRepositoryAction<"update">` or `MissingRecordPlugin<"publishable">`. The plugin check is structural (the entity has the members), so an entity that declares the same members by hand passes the type and fails at declaration.

`useCaseCatalogOf(...plugins)` groups plugins by name (`InvalidUseCasePlugin` for two with one name): `catalog.plugins`, `catalog.list`, `catalog.context` (the `make` of each, by name) and `catalog.resolve("get")` or `("get@1.0.0")`, which throws `UnknownUseCasePlugin` or `IncompatibleUseCasePlugin` (same major version, not older; same minor below 1.0.0). `isUseCasePlugin` and `isUseCaseCatalog` identify them, and `plugin.toJSON()` gives `{ kind: "use-case-plugin", name, version, description?, requires }`.

A plugin checks what every plugin promises with `useCasePluginContract` of `@afora/core/testing`: the shape of `toJSON()`, one class per repository and equal options and its `useCaseOriginOf`, a class that registers in an application, `UseCaseUnavailable` with `details.missing` for a repository that lacks what `requires` names, `InvalidUseCasePlugin` for options that are not a plain object, and `resolve` of a catalog. It takes the functions of the test runner, the plugin and a factory of fresh repositories it can serve (see [Testing](testing.md#properties-and-use-case-plugins)):

<!-- docs:code continue -->
```ts
import { describe, expect, it } from "bun:test";
import { useCasePluginContract } from "@afora/core/testing";

useCasePluginContract({ describe, it, expect }, get, {
	target: () => repositoryOf({ entity: Post, actions: ["findById"] }),
	options: [{}, { name: "ReadPost" }],
});
```

`UseCaseEntityNotFound`, `UseCaseEntityConflict` and `UseCaseInvalidCredentials` are exceptions for plugins to throw by default; `statusOf` gives them 404, 409 and 401. Being exported by the package, they need no registration in an application.
