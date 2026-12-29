# @afora/ws

<!-- maturity:start -->

[![afora: stable](https://img.shields.io/badge/afora-stable-4E7C5B)](https://github.com/afora-framework/core/blob/main/VERSIONING.md#maturity)

Entries: `./client`, `./redis`, `./testing` experimental.

<!-- maturity:end -->

Real time for [`@afora/core`](../../README.md) outputs: clients call operations over a WebSocket and hear of changes as they are committed. The `websocket` sink serves the operations of an output over JSON messages, with the same validation, masked responses and RFC 9457 problems as the HTTP sink, and lets a connection subscribe to topics that [`publishEvents`](../../docs/commands.md#event-policies) fills with domain events. [Server-sent events](#server-sent-events), [live queries](#live-queries), [rooms](#rooms-and-presence) and the hub over [Redis](#redis) are experimental. The package depends on no runtime: the sink builds an endpoint, and a few lines of Bun, Hono or Workers feed it the messages of a socket.

```bash
bun add @afora/core @afora/ws typebox
# or: npm install @afora/core @afora/ws typebox
```

`@afora/core` and TypeBox (`^1`) are peer dependencies. The package uses only web APIs, so it runs on Bun, Node >= 22 and Workers.

## Example

<!-- docs:code file: realtime.ts -->
```ts
// realtime.ts
import { wsHub } from "@afora/ws";
export const hub = wsHub();
```

<!-- docs:code file: app.ts -->
<!-- docs:code context
// your use cases
import { blueprintOf, useCaseOf } from "@afora/core";

const Title = blueprintOf((ctx) => ({ title: ctx.string }));
class CreatePost extends useCaseOf({ name: "CreatePost", blueprint: Title, response: Title }) {
	override async execute() {
		return this.input;
	}
}
class ListPosts extends useCaseOf({ name: "ListPosts", blueprint: blueprintOf(() => ({})), response: blueprintOf(() => ({})) }) {
	override async execute() {
		return {};
	}
}
-->
```ts
// app.ts
import { applicationOf, commandOf, outputOf, publishEvents } from "@afora/core";
import { websocket } from "@afora/ws";
import { hub } from "./realtime";

const Posts = commandOf({
	name: "Posts",
	useCases: { create: CreatePost, list: ListPosts },
	events: publishEvents({ publisher: "realtime", topic: "posts" }),
});

const Live = outputOf({
	name: "Live",
	commands: [Posts],
	pipe: [
		websocket({
			context: { userId: "x-user" },
			subscriptions: { topics: ["posts", "posts/*"] },
		}),
	],
});

export const App = applicationOf({
	name: "Blog",
	commands: { Posts },
	outputs: { Live },
	publishers: { realtime: hub },
	// ...entities, repositories, use cases
});
```

```text
→ { "id": 1, "subscribe": "posts" }
← { "id": 1, "subscribed": "posts" }

→ { "id": 2, "op": "Posts.create", "input": { "title": "Hello" } }
← { "id": 2, "value": { "post": { "id": "...", "title": "Hello", ... } } }
← { "topic": "posts", "event": { "name": "postCreated", "command": "Posts", "operation": "create", "entity": { ... } } }

→ { "id": 3, "op": "Posts.create", "input": {} }
← { "id": 3, "problem": { "type": "urn:afora:exception:InvalidUseCaseInput", "status": 400, "issues": [...], ... } }
```

An operation declared `idempotent` takes `"idempotencyKey"` beside `op`: the same message sent again with it gets the first answer, also from another socket or instance ([Idempotency](../../docs/idempotency.md)).

A standard `update`, `delete` or `restore` of a versioned entity takes the `version` it expects in `input`; when another one is stored, the problem has the entity in `current` ([The version a change expects](../../docs/std-use-cases.md#the-version-a-change-expects)).

The push goes to every socket subscribed to the topic, including the one that made the call, after the call succeeded and committed.

## Adapters

Build the endpoint once (`App.outputs.Live.build()`), then give each socket a session. The session reads each message and sends the reply through `socket.send`; `close()` leaves its topics.

**Bun**

<!-- docs:code context
import type { WsSession } from "@afora/ws";
import { App } from "./app";
import { hub } from "./realtime";
-->
```ts
const endpoint = App.outputs.Live.build();

Bun.serve<{ values: Record<string, string | undefined>; session?: WsSession }>({
	fetch(request, server) {
		const values = { "x-user": request.headers.get("x-user") ?? undefined };
		if (server.upgrade(request, { data: { values } })) return undefined;
		return new Response("Upgrade required", { status: 426 });
	},
	websocket: {
		open(ws) {
			ws.data.session = endpoint.session(ws, { hub, values: ws.data.values });
		},
		message(ws, message) {
			void ws.data.session?.message(message);
		},
		close(ws) {
			ws.data.session?.close();
		},
	},
});
```

**Hono** (`upgradeWebSocket` from `@hono/bun` or `@hono/cloudflare-workers`, for Hono 5 and for 4.13.9 or later; on Node, `@hono/node-ws`)

<!-- docs:code context
import type { WsSession } from "@afora/ws";
import { Hono } from "hono";
import { upgradeWebSocket } from "@hono/bun";
import { App } from "./app";
import { hub } from "./realtime";

const app = new Hono(); // your Hono app
const endpoint = App.outputs.Live.build();
-->
```ts
app.get(
	"/ws",
	upgradeWebSocket((c) => {
		let session: WsSession;
		return {
			onOpen: (_event, ws) => {
				session = endpoint.session(ws, {
					hub,
					values: { "x-user": c.req.header("x-user") },
				});
			},
			onMessage: (event) => session.message(event.data as string),
			onClose: () => session.close(),
		};
	}),
);
```

**Workers**

<!-- docs:code isolated -->
<!-- docs:code context
import { App } from "./app";
import { hub } from "./realtime";

// the Workers types this block uses (from @cloudflare/workers-types in a Workers project)
declare global {
	const WebSocketPair: new () => { 0: WebSocket; 1: WebSocket & { accept(): void } };
	interface ResponseInit {
		webSocket?: WebSocket;
	}
}
const endpoint = App.outputs.Live.build();

export default {
	async fetch(request: Request): Promise<Response> {
		const values = { "x-user": request.headers.get("x-user") ?? undefined };
/* block */
	},
};
-->
```ts
const { 0: client, 1: server } = new WebSocketPair();
server.accept();
const session = endpoint.session(server, { hub, values });
server.addEventListener("message", (event) => session.message(event.data));
server.addEventListener("close", () => session.close());
return new Response(null, { status: 101, webSocket: client });
```

`wsHub()` keeps its subscribers in memory, so it reaches the sockets of one process or isolate. For more, use a hub of [More than one process](#more-than-one-process).

## More than one process

A hub is a `WsHub`: `subscribe`, `unsubscribe`, `size` (the sockets of this process) and `publish`. What follows is experimental.

### Redis

`redisHub({ client })`, from `@afora/ws/redis`, sends each event to the hubs of the other processes over the publish and subscribe of Redis. It takes the place of `wsHub()`, and nothing else changes:

<!-- docs:code context
import type { RedisHubClient } from "@afora/ws/redis";
declare const client: RedisHubClient;
-->
```ts
import { redisHub } from "@afora/ws/redis";

export const hub = redisHub({ client });

// publishers: { realtime: hub }, and endpoint.session(ws, { hub })
```

The package depends on no Redis library. `client` is two functions over the one you use, and over two connections, since one that subscribes usually takes no other command: `publish(channel, message)`, and `subscribe(channel, listener)`, which calls `listener(message)`. The hub calls `subscribe` again when it no longer hears the channel: open a new connection then, since one can stay open and carry nothing. Let the connection that publishes refuse a command while it is away, rather than queue it: what is queued goes out late, once the broker is back. Of the three clients below, the tests run the one of Bun, on a Redis in a container; those of node-redis and ioredis are not run by them.

**node-redis**

<!-- docs:code skip: node-redis is not a dependency of this repository -->
```ts
import { createClient } from "redis";

const publisher = createClient({ url, disableOfflineQueue: true });
publisher.on("error", console.error); // without it, a lost connection ends the process
void publisher.connect();
let subscriber: ReturnType<typeof createClient> | undefined;

export const client: RedisHubClient = {
	publish: (channel, message) => publisher.publish(channel, message),
	async subscribe(channel, listener) {
		// Called again when the subscription was lost: use a new connection.
		subscriber?.destroy();
		const connection = createClient({ url });
		subscriber = connection;
		connection.on("error", console.error);
		await connection.connect();
		await connection.subscribe(channel, listener);
	},
};
```

**ioredis**, whose `subscribe` takes no listener: do not give the library itself as `client`

<!-- docs:code skip: ioredis is not a dependency of this repository -->
```ts
import { Redis } from "ioredis";

const publisher = new Redis(url, { enableOfflineQueue: false });
publisher.on("error", console.error);
let subscriber: Redis | undefined;

export const client: RedisHubClient = {
	publish: (channel, message) => publisher.publish(channel, message),
	subscribe(channel, listener) {
		// Called again when the subscription was lost: use a new connection.
		subscriber?.disconnect();
		subscriber = new Redis(url);
		subscriber.on("error", console.error);
		subscriber.on("message", (from, message) => {
			if (from === channel) listener(message);
		});
		return subscriber.subscribe(channel);
	},
};
```

**Bun**, whose client neither subscribes again when it reconnects, nor reconnects for ever

```ts
import type { RedisHubClient } from "@afora/ws/redis";
import { RedisClient } from "bun";

export function bunRedis(url: string): RedisHubClient & { close(): void } {
	const publisher = new RedisClient(url, { enableOfflineQueue: false });
	let subscriber: RedisClient | undefined;
	return {
		async publish(channel, message) {
			// After its retries, a RedisClient connects only when asked.
			if (!publisher.connected) await publisher.connect();
			return publisher.publish(channel, message);
		},
		async subscribe(channel, listener) {
			// A RedisClient that connects again does not subscribe again: use a new one.
			subscriber?.close();
			subscriber = new RedisClient(url);
			return subscriber.subscribe(channel, listener);
		},
		close() {
			publisher.close();
			subscriber?.close();
		},
	};
}
```

| Option            | Meaning                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `client`          | The two functions above.                                                                                                                                     |
| `channel`         | The channel the processes share, `"afora:hub"` by default. Applications, or environments, on one Redis need one each.                                        |
| `maxMessageBytes` | The largest message sent to or read from the channel, in bytes. 1 MiB by default.                                                                            |
| `checkMs`         | How often the hub checks that it hears the channel, by a message to itself. 5000 by default.                                                                 |
| `onError`         | Told of each `HubSubscriptionLost` and `InvalidHubMessage`, which no caller sees. Give it your log: a client written wrong shows here as a subscription lost. |

- **Delivery.** An event reaches the sockets of its own process at once, with no broker in between, and those of the others through it: once each.
- **Order.** The events of a topic published by one process arrive everywhere in that order. Between two processes there is none: two events at the same moment may reach their sockets in either order. Publish over one connection, not a pool: an event that another of the same process overtakes on the way is lost to the other processes, though its `publish` settled.
- **While the broker is away,** sockets stay open with their topics, and events reach the sockets of the process that published them. What the others missed is not sent again. `publish` rejects with `HubPublishFailed`, at most 2 seconds later: `publishEvents` logs it and the call goes on.
- **When it returns,** the hub goes on, and subscribes again if its client did not. It finds that out within `checkMs` and a second.
- **What must arrive** goes through the [outbox](../../docs/recipes/outbox.md), with the hub as its publisher: an event the broker did not take is tried again, and a hub that already had it leaves out the repeat. It reaches the sockets connected by then, so a client that was away itself still reads the current state when it returns.
- **`hub.ready()`** settles once the hub hears the others. The first subscription starts the hub otherwise, and until it is connected an event of another process can be missed. `hub.close()` stops it; the connections are yours to close.
- **Load.** Every process reads every event of the channel, and gives it to the sockets it has.
- **Trust.** A message that is malformed or too large is left out. One that is well formed is delivered: whoever can publish to the channel can send an event to any socket, so keep the Redis to the application.

### Bun's `server.publish`

One process, with Bun keeping which socket follows what:

```ts
import { type WsHub, type WsSocket, wsHub } from "@afora/ws";
import type { Server, ServerWebSocket } from "bun";

export function bunHub<Data>(server: () => Server<Data>): WsHub {
	/** What is no socket of Bun.serve: rooms, live queries and streams. */
	const others = wsHub();
	const isSocket = (socket: WsSocket): socket is ServerWebSocket<Data> =>
		"subscribe" in socket;
	return {
		subscribe(topic, socket) {
			if (isSocket(socket)) socket.subscribe(topic);
			else others.subscribe(topic, socket);
		},
		unsubscribe(topic, socket) {
			if (isSocket(socket)) socket.unsubscribe(topic);
			else others.unsubscribe(topic, socket);
		},
		size: (topic) => server().subscriberCount(topic) + others.size(topic),
		publish(topic, event) {
			void others.publish(topic, event);
			server().publish(topic, JSON.stringify({ topic, event }));
		},
	};
}
```

### A Durable Object

On Workers, a request cannot write to the socket of another, so one Durable Object holds the sockets, their sessions and a `wsHub()`. The application, wherever it runs, publishes to the object:

<!-- docs:code skip: needs the types of Workers; packages/ws/tests/recipes/durable has it, checked and run on workerd -->
```ts
import { env } from "cloudflare:workers";
import type { IEventPublisher } from "@afora/core";

export const object = () => env.REALTIME.get(env.REALTIME.idFromName("hub"));

/** Declared in `applicationOf({ publishers: { realtime } })`. */
export const realtime: IEventPublisher = {
	publish: (topic, event) => object().publish(topic, event),
};
```

<!-- docs:code skip: needs the types of Workers; packages/ws/tests/recipes/durable has it, checked and run on workerd -->
```ts
import { DurableObject } from "cloudflare:workers";
import type { PublishedEvent } from "@afora/core";
import { wsHub } from "@afora/ws";
import { App } from "./app";
import { object } from "./realtime";

const endpoint = App.outputs.Live.build();

export class Realtime extends DurableObject {
	readonly hub = wsHub();

	override async fetch(request: Request) {
		const values = { "x-user": request.headers.get("x-user") ?? undefined };
		const { 0: client, 1: server } = new WebSocketPair();
		server.accept();
		const session = endpoint.session(server, { hub: this.hub, values });
		server.addEventListener("message", (event) => session.message(event.data));
		server.addEventListener("close", () => session.close());
		return new Response(null, { status: 101, webSocket: client });
	}

	publish(topic: string, event: PublishedEvent) {
		this.hub.publish(topic, event);
	}
}

export default { fetch: (request: Request) => object().fetch(request) };
```

One object serves a bounded number of sockets: to spread them, name an object per tenant or per document in place of `"hub"`. The object above keeps its sessions in memory, so it does not hibernate.

### A hub of your own

`hubContract`, from `@afora/ws/testing`, checks a hub: each event once and in order, unsubscribing, a socket that is gone, two hubs, and a broker that goes away and returns. `wsHub()`, `redisHub()` and the two recipes above pass it.

<!-- docs:code context
import { redisHub, type RedisHubClient } from "@afora/ws/redis";
declare const client: () => RedisHubClient;
-->
```ts
import { describe, it } from "bun:test"; // or vitest, or jest
import { hubContract } from "@afora/ws/testing";

hubContract(
	{ describe, it },
	{
		name: "my hub",
		processes: "many", // it reaches other processes: `peer` is the hub of one
		create: () => ({
			hub: redisHub({ client: client() }),
			peer: redisHub({ client: client() }),
		}),
		// broker: { stop, start }, to check a lost connection
	},
);
```

## Server-sent events

`sse(options, hooks?)` (experimental) is a transform that goes before a sink that serves HTTP (`hono`, `fastify`, `express`, `elysia`) and adds `GET {path}?topic=…&topic=…`, a `text/event-stream` with the events of the hub. The operations are left as they are. Before a sink that does not serve streams, the build throws `InvalidOutputStage`. The guide is in [Real time](../../docs/real-time.md#7-without-a-websocket-server-sent-events).

| Option                | Meaning                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `path`                | The path of the route, with no parameters. `basePath` is not added.                                                                       |
| `topics`              | The topics a stream may follow; `*` is one segment.                                                                                       |
| `publisher`           | The key of the hub in the `publishers` of the application.                                                                                |
| `access`              | `{ scopes?, verified? }` or `{ "public": true }`. Any authenticated caller by default.                                                    |
| `headers`             | The request headers `authorize` reads in `values`.                                                                                        |
| `resume`              | `true`, or `{ "queue": … }`: after a reconnection, sends what was missed from the outbox, as it was stored. Needs the `delivery` of the application.         |
| `live`                | `true`, or `{ "everyMs"?, "maxReads"? }`: also follows [live queries](#live-queries). `topics` may then be empty.                          |
| `keepAliveSeconds`    | How often a quiet stream sends a comment. 15 by default.                                                                                  |
| `checkSeconds`        | How often an open stream asks again who calls and what they may follow. 60 by default.                                                    |
| `maxTopics`           | The most topics of a stream: past it, a 400 `InvalidSseRequest`. 50 by default.                                                           |
| `maxStreamsPerCaller` | The most streams of a caller in each process: past it, a 429 `SseStreamLimit`. 10 by default. Callers nobody knows count in `maxStreams`. |
| `maxStreams`          | The most streams of each process: past it, a 503 `SseStreamsFull`. 10,000 by default.                                                     |
| `maxQueueBytes`       | The most bytes that wait for a slow reader: past it, the stream ends. 1 MiB by default.                                                   |

`hooks.authorize(topic, values, principal)` is the function a session takes. An event is `id` and `data: {"topic", "event"}`, with no type, so `onmessage` reads it. `reset` says that something may be missing, and `end` why the server ended the stream.

### Live queries

`live` of `sse` and of `websocket` (experimental) lets a client follow the answer of a query: the server says when it changed, and only then, and the client reads it again. The guide is in [Real time](../../docs/real-time.md#8-live-queries).

| Option     | Meaning                                                                               |
| ---------- | ------------------------------------------------------------------------------------- |
| `everyMs`  | The least time between two reads of one followed query. 1000 by default.              |
| `maxReads` | The most queries read at once in each process; the others wait. 10 by default.        |

`@afora/ws/client` has the two links for the option `live` of `clientOf`, and imports nothing a browser lacks:

- **`eventStreamLink({ path, idleMs?, retryMs? })`** follows each query over a stream of its own, asked for with the transport of the client, headers included. A stream that says nothing for `idleMs` (45,000) is taken for lost: keep it above `keepAliveSeconds`.
- **`webSocketLink({ connect, idleMs?, retryMs? })`** follows each query over a socket that `connect()` opens, a `WebSocket` or anything with its `send`, `close` and `addEventListener`. A socket that says nothing for `idleMs` (45,000) is taken for lost; halfway, the link asks the server for a sign of life. A query whose socket never opened rejects.

Without them, `GET {path}?live=ListTasks:{"status":"open"}` (encoded) follows a query over a stream, once for each `live`. An event `live`, with `data: {"live": …}` as it was asked, says that its answer changed, and one comes for each query after a reconnection. The stream ends with the reason `failed` when a query cannot be read several times in a row. Over a socket, see the [protocol](#protocol): a session follows at most 100.

### Rooms and presence

`roomsOf({ name, hub, rooms, maxRooms?, checkSeconds? })` (experimental) declares rooms whose members know of each other. Rooms of two declarations, told apart by `name`, share no member; give them to the sink, `websocket(options, { rooms })`. Each key of `rooms` is a name, `"lobby"`, or a pattern, `"docs/{id}"`:

| Of a room           | Meaning                                                                                                     | Default |
| ------------------- | ----------------------------------------------------------------------------------------------------------- | ------- |
| `access`            | The operation that says who may join, called with the parameters of the name, or `{ public: true }`.         |         |
| `tenant`            | The key of the context of that operation that holds the tenant, or `false`.                                  | that of its `access.tenant` |
| `state`             | The blueprint of what each member says of itself.                                                            | none    |
| `member`            | `{ view, of }`: what the others see of a member, given by `of({ principal, values })`.                       | its id  |
| `leaveAfterSeconds` | A silent client or process is out within this time: say something every half of it.                                           | 30      |
| `maxMembers`        | The most members, in every process.                                                                          | 100     |
| `updatesPerSecond`  | The most joins, updates and reads of a session in the rooms of this kind.                                         | 20      |
| `maxStateBytes`     | The largest state, as JSON.                                                                                  | 4096    |

`rooms.presence(name, { tenant }?)` and `rooms.count(name, { tenant }?)` read one in the process. Call `session.alive()` when a socket answers a ping. The guide has the rest: [Rooms and presence](../../docs/real-time.md#9-rooms-and-presence).

## Options

All options are JSON, so the stage can live in an `afora.json` (`{ "sink": "websocket", "options": { ... } }`).

| Option            | Meaning                                                                                                                                               |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `include`         | Operation ids to serve (`"Posts.create"`); every operation when omitted. An id that is not an operation throws `InvalidOutputStage` on build.         |
| `context`         | `{ [contextKey]: valueName }`: the context of an operation from the `values` of the session (headers of the upgrade, a token).                        |
| `subscriptions`   | `{ topics: ["posts", "posts/*"] }`: the topics a session may subscribe to; `*` is one segment between `/`. Without it, every subscription is refused. |
| `live`            | `true`, or `{ "everyMs"?, "maxReads"? }`: also follows [live queries](#live-queries). Needs a session with a hub.                                   |
| `maxMessageBytes` | The largest message read, in bytes. 1 MiB by default.                                                                                                 |
| `maxStreams`      | The most calls with `parts` one session runs at once, 1 to 1000; 32 by default. Past it, a 429 problem.                                              |
| `debug`           | `true` adds the `trace` to problems and the real `detail` to 5xx ones. Off by default.                                                                |

Invalid options throw `InvalidOutputStage` when the stage is made.

## Protocol

| Client sends                    | Server answers                                                              |
| ------------------------------- | --------------------------------------------------------------------------- |
| `{ id?, op, input? }`           | `{ id, value }` or `{ id, problem }`                                        |
| `{ id, op, input?, parts: true }` | `{ id, part }` for each part, then `{ id, value }` or `{ id, problem }`   |
| `{ cancel: id }`                | the call of that `id` ends with a 499 `CallAborted`; nothing for an `id` that is not running |
| `{ id?, subscribe: topic }`     | `{ id, subscribed: topic }` or `{ id, problem }`                            |
| `{ id?, unsubscribe: topic }`   | `{ id, unsubscribed: topic }`                                               |
| `{ id?, live, input? }`         | `{ id, live: key }`, then `{ live: key }` each time the answer changes, or `{ live: key, end }` |
| `{ id?, unfollow: key }`        | `{ id, unfollowed: key }`                                                   |
| `{ id?, join: room, state? }`   | `{ id, joined: room, you, members, count }`, then `{ room, joined?, changed?, left?, count }` as the room changes, or `{ room, end }` |
| `{ id?, update: room, state }`  | `{ id, updated: room }`                                                     |
| `{ id?, leave: room }`          | `{ id, left: room }`                                                        |
| `{ id?, stay: room }`           | `{ id, stayed: room }`: a sign of life                                      |
| `{ id?, presence: room }`       | `{ id, presence: room, members, count }`                                    |
| `{ id?, count: room }`          | `{ id, counted: room, count }`                                              |
| (an event published to a topic) | `{ topic, event: { name, command, operation, entity }, eventId? }` to its subscribers |

- **Calls.** `op` is an operation id. The input is validated by the operation (a 400 problem with `issues`), the response goes through `outputValueOf` (sensitive values masked), and an error is `problemOf` with the status of `statusOf` and the output `statuses`; a 5xx says `"Internal error."` unless `debug` is on or the output declares the exception. An unknown `op` is a 404 `NotFound` problem.
- **Parts.** An operation with `parts` sends them to a call with `parts: true`, which needs an `id` no running call has; each is masked as a response. Without it the value comes alone. The next part waits while the socket holds over 1 MiB unsent, on a socket that says so (`getBufferedAmount` of Bun, `bufferedAmount`); on one that does not, as on Workers, nothing holds it back. Closing the session aborts every call. A session runs at most `maxStreams` of them at once, a cancelled one counting until its generator settles. `handle` has no connection: it answers the value. Experimental.
- **`id`** is a non-empty string or a number, echoed in the reply; `null` when the request had none.
- **`eventId`** is the id of the stored delivery of an event that comes from `outboxEvents`, the same when it is sent again; absent for the others.
- **Invalid messages.** Text that is not UTF-8 or JSON, a frame that is not an object, an unknown key, not exactly one of the verbs above, `state` without `join` or `update`, `input` without `op` or `live`, `idempotencyKey` without `op`, an `idempotencyKey` that is not a text or is sent to an operation that is not `idempotent`, a `subscribe` or `unsubscribe` topic over 512 bytes (UTF-8), or a message over `maxMessageBytes`: a 400 problem `InvalidWsMessage`, whose `detail` says why.
- **Subscriptions.** A topic must match `subscriptions.topics`, then `authorize(topic, values, principal)` of the session, if given (ownership, roles): otherwise a 403 `WsTopicForbidden`. A session holds at most 1000 topics, since a pattern such as `posts/*` matches endless ones: past that, a new topic is a 403 `WsTopicForbidden` too, until the session unsubscribes from one. Subscribing again to a topic it holds answers `subscribed` and does not count twice. A topic is at most 512 bytes (UTF-8): a longer one is a 400 `InvalidWsMessage`, before `subscriptions.topics` and `authorize` are asked, so a session holds at most 1000 × 512 bytes of topics. Publishing is done by the server (`publishEvents`, `hub.publish`), never by a client; an event published to a longer topic reaches no one. A session without a hub, or `handle`, answers a 501 `WsSubscriptionsUnavailable`. The output `statuses` can change these three statuses.
- **Rooms.** One that is not declared, or that `authorize` refuses, is a 403 `RoomForbidden`; what the operation of its `access` answers to a caller it refuses is the answer here too. A state that does not fit is a 400 `InvalidRoomState`, a limit passed a 429 `RoomLimitReached`, and an `update` or `stay` in a room the session is not in a 409 `NotInRoom`. `end` is `forbidden`, `failed` (its access could not be asked, several times in a row) or `silent`.
- **Never throws.** `session.message` catches everything and answers a problem; a socket whose `send` throws is dropped by the hub.

`endpoint.handle(message, { values })` answers one message with no connection (calls only), for tests or a transport that is not a socket. `endpoint.operations` lists the operations served with their input JSON Schema.

## Security

- Authenticate on the upgrade, then pass what you trust as `values`; the client never chooses its context.
- Topics are private by default. Published entities are masked by `toJSON`, but the other fields reach every subscriber of a topic: scope topics (`posts/{id}`, `users/{userId}`) and check them in `authorize`.

## Catalog

`WsStages` is `stageCatalogOf(websocket, sse)` (from `@afora/core/adapters`), and `stages` are the entries codegen reads to resolve `{ "sink": "websocket" }` and `{ "transform": "sse" }` in an `afora.json`. The package.json of `@afora/ws` declares them in its `"afora"` field, which the CLIs and the MCP server read in the packages a project depends on, so a project that lists `@afora/ws` needs no flag ([Catalogs](../../docs/cli.md#catalogs)). With `--no-discover`, the CLIs read `--stages` as a file: re-export them from a module of the project (`export { stages } from "@afora/ws";` in `stages.ts`) and pass `--stages ./stages.ts`:

```ts
import { stages } from "@afora/ws";
// [{ name: "websocket", module: "@afora/ws", export: "websocket", kind: "sink" },
//  { name: "sse", module: "@afora/ws", export: "sse", kind: "transform" }]
```
