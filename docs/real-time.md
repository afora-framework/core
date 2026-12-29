# Real time with WebSockets

This guide serves a small task board over a WebSocket: clients call the same operations an HTTP API would, and every client subscribed to a topic receives the change once it is committed. It uses [`@afora/ws`](../packages/ws/README.md), which depends on no runtime, so the same endpoint runs on Bun, Node and Workers; only the few lines that accept a socket change.

Sections 6 to 9 go further, and are experimental: [several processes](#6-more-than-one-process) over Redis, [server-sent events](#7-without-a-websocket-server-sent-events) for a page that only listens, [live queries](#8-live-queries) that give a list again when it changes, and [rooms](#9-rooms-and-presence) that know who is in them.

```bash
bun add @afora/core @afora/ws typebox
# or: npm install @afora/core @afora/ws typebox
```

A call may also answer while it runs, part by part, over HTTP or the same socket: see [Answers in parts](parts.md).

## 1. The domain and its events

An entity declares the events it queues ([Entities](entities.md)), and a command publishes the events of its calls with the `publishEvents` policy ([Commands](commands.md#event-policies)). Here every created or updated task goes to the topic `tasks`:

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	entityOf,
	type EventDefinition,
	eventOf,
	inMemoryProvider,
	outputOf,
	publishEvents,
	repositoryOf,
} from "@afora/core";
import { websocket, wsHub } from "@afora/ws";

class Task extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, done: ctx.boolean })),
	{
		name: "Task",
		change: ["done"],
		onCreate: () => TaskCreated,
		onUpdate: () => TaskUpdated,
	},
) {}

// No handler: each event only carries the task, for the policy to publish
const TaskCreated: EventDefinition = eventOf("task.created", Task);
const TaskUpdated: EventDefinition = eventOf("task.updated", Task);

const TaskStore = repositoryOf({
	entity: Task,
	actions: ["create", "findById", "findPage", "update"],
});

const hub = wsHub(); // the subscribers of this process

const Tasks = commandOf({
	name: "Tasks",
	useCases: (ctx) => ({
		create: ctx.create(TaskStore, { as: "task" }),
		list: ctx.list(TaskStore),
		update: ctx.update(TaskStore, { as: "task" }),
	}),
	events: publishEvents({ publisher: "realtime", topic: "tasks" }),
});
```

`topic` may also name `{id}`, `{event}`, `{command}` or `{operation}`: `"tasks/{id}"` gives each task a topic of its own, which the sink below allows as `tasks/*`. `publishEvents` publishes after the call succeeded and, in a command with a transaction, after it committed: a client never sees a change that was rolled back. The entity goes out through its `toJSON`, so a sensitive value is masked in a push as it is in a response.

## 2. The sink

The `websocket` sink turns the operations of an output into messages. `subscriptions.topics` lists the topics a client may ask for; without it, every subscription is refused.

<!-- docs:code continue -->
```ts
const Live = outputOf({
	name: "Live",
	commands: [Tasks],
	pipe: [websocket({ subscriptions: { topics: ["tasks", "tasks/*"] } })],
});

export const App = applicationOf({
	name: "board",
	entities: { Task },
	repositories: { TaskStore },
	commands: { Tasks },
	outputs: { Live },
	publishers: { realtime: hub },
	provider: inMemoryProvider(),
});
```

The options are JSON, so the same output can be written in an [`afora.json`](afora-json.md) (`{ "sink": "websocket", "options": { ... } }`, with a local module that re-exports the stages, `export { stages } from "@afora/ws";`, given as `--stages ./stages.ts`).

## 3. Accepting sockets

Build the endpoint once, then give each socket a session. The session reads each message, runs the operation and sends the reply; `close()` leaves its topics. On Bun:

<!-- docs:code continue -->
```ts
import type { WsSession, WsValues } from "@afora/ws";

const endpoint = App.outputs.Live.build();

Bun.serve<{ values: WsValues; session?: WsSession }>({
	port: 3000,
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

On Node, serve it through Hono with `@hono/node-ws`, and on Workers with a `WebSocketPair`: the [package README](../packages/ws/README.md#adapters) has both. The session is the same in each.

## 4. The conversation

A client subscribes, then calls an operation by its id (`<command>.<operation>`). The reply carries the `id` of the request; the push carries the topic and goes to every subscriber, the caller included, so match replies by `id` rather than by order:

```text
→ { "id": 1, "subscribe": "tasks" }
← { "id": 1, "subscribed": "tasks" }

→ { "id": 2, "op": "Tasks.create", "input": { "title": "Write the guide", "done": false } }
← { "topic": "tasks", "event": { "name": "task.created", "command": "Tasks", "operation": "create", "entity": { ... } } }
← { "id": 2, "value": { "task": { "id": "...", "title": "Write the guide", "done": false, ... } } }

→ { "id": 3, "op": "Tasks.create", "input": {} }
← { "id": 3, "problem": { "type": "urn:afora:exception:InvalidUseCaseInput", "status": 400, "issues": [...], ... } }
```

Input is validated as on HTTP, an error is the same `application/problem+json` body under `problem`, and the status of each exception comes from the output's `statuses`, as for any sink ([Outputs](outputs.md)). A use case whose response is a list sends the array as it is, and a status chosen with [`withStatus`](use-cases.md#a-status-chosen-at-run-time) stays with the HTTP sinks: a WebSocket reply carries the body.

## 5. Who is calling, and what they may follow

The socket is authenticated once, on the upgrade, and the session carries the result. Two ways:

- **Values.** Pass what you trust in `values` (a header of the upgrade, the subject of a verified token), and fill the context of the operations from them with the `context` option: `websocket({ context: { userId: "x-user" } })`. The client never chooses its context.
- **A principal.** `endpoint.session(ws, { hub, principal })` with the `Principal` your upgrade authenticated: every operation that declares an [`access`](auth.md) is checked against it, as on HTTP. With neither a principal nor an `authenticator` hook (`websocket(options, { authenticator })`), those operations answer 401.

Topics are private by default, and a topic pattern is not a permission on its own: an entity pushed to `tasks/*` reaches every subscriber of it. Check the topic against the caller with `authorize`:

<!-- docs:code continue -->
<!-- docs:code context
declare function canFollow(user: string | undefined, topic: string): boolean;

function open(ws: import("bun").ServerWebSocket<{ values: WsValues; session?: WsSession }>) {
/* block */
}
-->
```ts
endpoint.session(ws, {
	hub,
	values: ws.data.values,
	authorize: (topic, values) => canFollow(values["x-user"], topic), // false is a 403
});
```

With [rooms](#9-rooms-and-presence), `authorize` is given their names too, so let it know them.

A session holds at most 1000 topics: past that, a new subscription is a 403 `WsTopicForbidden` until the client unsubscribes from one. Subscribing again to a topic it holds does not count twice. A topic is at most 512 bytes (UTF-8): a longer `subscribe` or `unsubscribe` is a 400 `InvalidWsMessage`, before `authorize` is asked, so keep the topics `publishEvents` fills (`tasks/{id}`) under that length.

## 6. More than one process

`wsHub()` keeps its subscribers in memory, so it reaches the sockets of one process. Behind a load balancer, the client that follows a task may be on another instance than the one that changes it. `redisHub` (experimental) takes its place, and the command and the sink do not change:

<!-- docs:code context
import type { RedisHubClient } from "@afora/ws/redis";
declare const client: RedisHubClient;
-->
```ts
import { redisHub } from "@afora/ws/redis";

const hub = redisHub({ client }); // instead of wsHub()
```

`client` is two functions, `publish` and `subscribe`, over the Redis library you already use: the [package README](../packages/ws/README.md#redis) has them for node-redis, ioredis and Bun, with the options. The tests run it on a Redis in a container, with the client of Bun.

An event reaches the sockets of its own process at once, and those of the others through Redis, once each. The events of a topic published by one process arrive in that order everywhere; between two processes there is no order.

**When Redis is away,** no socket is closed and no topic is lost. Events still reach the sockets of the process that published them, and the call that raised them succeeds, with the failure in the log. The sockets of the other processes miss those events, and they are not sent again when Redis returns. So:

- a client that shows a state should read it again now and then, and when it reconnects;
- an event that must reach the other processes goes through the [outbox](recipes/outbox.md): declare `outboxEvents` in place of `publishEvents`, with the same hub as its publisher, and what Redis did not take is tried again.

Keep that Redis to the application: whoever can publish to its channel can send an event to any socket.

For Bun's `server.publish`, and for a Durable Object that holds the sockets, the README has [a hub of each](../packages/ws/README.md#buns-serverpublish). For another broker, write a `WsHub` and check it with `hubContract` from `@afora/ws/testing`.

## 7. Without a WebSocket: server-sent events

A page that only listens needs no socket. `sse` (experimental) is a stage that goes before the sink that serves HTTP (`hono`, `fastify`, `express` or `elysia`) and adds one route to it, `GET /events?topic=…`, a stream of the events of the hub:

<!-- docs:code skip: a fragment of a pipe; the cases of packages/ws/tests/sse-cases.ts run it -->
```ts
pipe: [
	sse(
		{ path: "/events", topics: ["tasks/*"], publisher: "realtime", resume: true },
		{ authorize: (topic, values, principal) => canFollow(principal, topic) },
	),
	hono({ auth: { jwt: { secret: { env: "JWT_SECRET" }, cookie: "session" } } }),
],
```

`publisher` is the key of the hub in the `publishers` of the application, so what `publishEvents` sends to the sockets reaches the streams too, from any process with `redisHub`. In a browser:

<!-- docs:code skip: browser code, with a page's own functions -->
```ts
const events = new EventSource("/events?topic=tasks/42");
events.onmessage = ({ data }) => show(JSON.parse(data)); // { topic, event }
events.addEventListener("reset", () => readAgain());
```

**Who may listen.** The sink authenticates the request as it does a call, with its `auth` or its `authenticator`, and each topic passes `topics` and then `authorize`, the function a WebSocket session takes. One topic refused is a 403 and no stream. An `EventSource` cannot send headers, so give it the session in a cookie (`auth.jwt.cookie`, `HttpOnly` and `Secure`), or read the stream with `fetch`, which sends `authorization`. Do not put a token in the URL: addresses are kept in logs and histories.

In an application with tenants, the `access.scopes` of a stream count only the scopes held everywhere, not those held in one tenant. With `auth.team`, `authorize` gets a token's principal with no `tenants`, since a stream names none: read the membership of the topic's tenant from the store. A tenant's API key keeps its `tenants`.

**When it ends.** The server ends a stream with an event `end` whose data is `{ "reason": … }`: `expired` at the date of the token or the API key, `forbidden` when the caller no longer holds (`auth.check`, a revoked key) or may no longer follow one of the topics, which is asked again every `checkSeconds` (60), and `slow` when what waits for the reader passes `maxQueueBytes` (1 MiB) or nothing is read for two `keepAliveSeconds` (15). An `EventSource` then connects again by itself, and stops at a 401 or a 403. An authenticator written by hand gives no date: its streams end by the check.

**What was missed.** Each event has an id, which the browser sends back when it reconnects. With `resume: true` and [`outboxEvents`](recipes/outbox.md) in the command, the stream first sends what the outbox kept since then, of the topics it asks for and may follow. Events of the last seconds may come twice, in order and with the same ids; the last one sent is the last the client had, or a newer one. When the stream cannot tell that nothing is missing, it starts with an event `reset`: read the state again. It never says which of these cases it was:

- there is no outbox, the id is unknown, or its delivery is no longer kept;
- a delivery of those topics was given up on since then;
- there is too much to read: a thousand deliveries of the queue, of any topic, counting those still waiting and those of the 5 seconds before the last event, or half of `maxQueueBytes`. A queue that ends about 200 deliveries a second always resets;
- `redisHub` did not hear the other processes within 2 seconds. Await `hub.ready()` before the server takes requests, and a client that moves to a new process does not wait.

What is sent again is the event as the outbox stored it, not what the hub made of it. A hub only carries events: to leave one out, or a part of it, use the event policy, a payload, the topic or `authorize`.

**Limits, in each process:** 10 streams for each caller (`maxStreamsPerCaller`, a 429), 10,000 in all (`maxStreams`, a 503) and 50 topics for each stream (`maxTopics`, a 400). A browser opens at most six connections to a host over HTTP/1.1, so follow several topics in one stream, or serve HTTP/2.

**Where it runs.** On any server that keeps a response open. Four things to look at:

- `Bun.serve` closes a connection after 10 seconds of silence: give it an `idleTimeout` of 30 or more, or set `keepAliveSeconds` to 5. Closer figures can still be cut.
- An open stream holds the shutdown of a server, and `app.stop()` does not end it. After a short wait, call `server.closeAllConnections()` on Node or `server.stop(true)` on Bun: the clients connect again, to another process.
- A proxy that buffers or compresses responses holds the events back. The answer asks it not to (`x-accel-buffering: no`, `no-transform`).
- `@afora/lambda` gives a response only when it is complete, so it answers a stream with a 501. Serve this output from a server.

The options are in the [package README](../packages/ws/README.md#server-sent-events).

## 8. Live queries

A topic says that something happened. A page that shows a list wants the list. A live query (experimental) is a `list`, a `get` or a use case of your own that a client follows: it gets the answer, and the answer again each time it changes. Ask for it on a stage, `live: true`:

<!-- docs:code skip: a fragment of a pipe; the cases of packages/ws/tests/live.test.ts run it -->
```ts
pipe: [
	sse({ path: "/events", topics: [], publisher: "realtime", live: true }),
	hono({ auth: { jwt: { secret: { env: "JWT_SECRET" } } } }),
],
// or, over a socket: websocket({ live: true })
```

**Which topics.** A standard `list` or `get` follows the topics that the commands publish the events of its entity to, with `publishEvents` or `outboxEvents`. A `list` cannot follow a topic with `{id}`, since it does not know the ids to come: publish to `tasks` too, or instead. An application where no output has `live`, or whose commands publish nothing, stays as it was. Any other use case that reads declares its own, and so does a `list` or `get` that needs others:

<!-- docs:code skip: a setting of useCaseOf -->
```ts
live: { topics: ["tasks", "projects/{input.projectId}"] },
```

`{input.<key>}` is a required, scalar key of the input. The use case has a `get` route, or none, and its input holds nothing sensitive, as a stream has it in its URL. In an [`afora.json`](afora-json.md#live-queries), a topic that no command publishes to is an issue. `app.describe()`, the [contracts](outputs.md#serving-the-contracts) a server serves and `extractSpec` have the topics; `describe()` marks those it worked out with `derived: true`.

**The client.** A contract with `live` has a second function, `live`, once `clientOf` is given a link:

<!-- docs:code skip: client code, with the contracts of an application -->
```ts
import { clientOf, fetchTransport } from "@afora/core/client";
import { eventStreamLink } from "@afora/ws/client";

const api = clientOf(contracts, {
	transport: fetchTransport({ baseUrl: "https://api.example.com" }),
	live: eventStreamLink({ path: "/events" }),
});

const stop = new AbortController();
for await (const { items } of api.ListTasks.live({}, { signal: stop.signal })) {
	show(items); // at once, and after each change
}
```

Each answer is read by the normal call, so it is always one the caller could have asked for. After a lost connection the client connects and reads again, so nothing has to be sent twice. Abort the `signal` to stop while it waits for a change; `break` stops it between two answers. A query the server refuses rejects as its call does. `webSocketLink({ connect: () => new WebSocket(url) })` follows over a socket instead. Each query followed with `eventStreamLink` is a stream, and counts in `maxStreamsPerCaller`.

**What a client may learn.** A signal carries no row and no event. After an event, the server calls the query as that client, with its `access`, `owner`, tenant, `where` and team, and sends the signal only when the answer is another one. So:

- a change to a row the caller may not read sends nothing;
- a row that stops matching is one signal, as it leaves the answer, and none after;
- a caller who loses access gets no more signals, and the query ends, whatever status the output gives the refusal;
- a query is followed even when its topic is not in `topics`, as the caller never sees the topic's events.

One case skips that read: when the caller may follow every topic of the query themselves (`topics`, then `authorize`) and the query has no context. They could see each event anyway, so the signal goes at once, even if the answer is the same. A query with a context, such as a tenant or an owner, is always read. Without a read, access that was lost is noticed at the next check: within `checkSeconds` over a stream, and a minute over a WebSocket.

A stream calls the query itself, not its route. A middleware of your server on that route, such as one on `/admin/*`, does not run, so whoever may open the stream can follow the query and learn whether it answers and when that changes. Say who may call it in its `access`, or put the middleware on the path of the stream too.

An answer that differs at each call, such as one with the current time, sends a signal at each event. Leave that out of a live query.

**What it costs.** One read for each client that follows, after an event, and no more than one each second for each query: the events that come meanwhile share the next read (`live: { everyMs: 1000 }`). At most 10 are read at once in each process, and the others wait (`maxReads: 10`), those of one stream or session in half of the places. A read, an `authorize` or an authenticator that takes over 30 seconds has failed, and a query that fails five times in a row ends. The place of a read that failed goes to the next one, so a store that hangs does not stop the queries of everyone. The read itself may still run: give your store a time limit of its own. Between two events, each is read once a minute (`checkSeconds` of `sse`) to notice access that was lost. An event of one tenant makes the server read the queries of the others on the same topic too, though they are sent nothing. For many tenants or very busy topics, give the query a narrower topic. Of these reads, only the one that opens the query counts in the [`limits`](auth.md#limiting-calls) of the use case, and so does each call of the client.

**With several processes,** use `redisHub` and `outboxEvents`: the signal follows the commit, in every process. An event that is lost is found by the read of each minute.

## 9. Rooms and presence

A topic does not know who follows it. A room (experimental) does: who is in it, what each one says of itself, such as a cursor, and when they leave. Declare the rooms over the hub of the application, and give them to the sink:

<!-- docs:code skip: a fragment of an application; packages/ws/tests/rooms.test.ts runs one like it -->
```ts
import { roomsOf, websocket } from "@afora/ws";

export const rooms = roomsOf({
	name: "desk", // of this declaration, the same in every process
	hub,
	rooms: {
		"docs/{id}": {
			access: "Docs.get", // whoever this operation answers may join
			state: blueprintOf((ctx) => ({ cursor: ctx.integer })),
			member: {
				view: blueprintOf((ctx) => ({ name: ctx.string })),
				of: ({ principal }) => ({ name: String(principal?.claims?.name) }),
			},
		},
	},
});

pipe: [websocket({}, { rooms })],
```

```text
→ { "id": 1, "join": "docs/42", "state": { "cursor": 0 } }
← { "id": 1, "joined": "docs/42", "you": "m2", "count": 2, "members": [{ "id": "m1", "member": { "name": "Ana" }, "state": { "cursor": 7 } }, ...] }
→ { "id": 2, "update": "docs/42", "state": { "cursor": 3 } }
← { "id": 2, "updated": "docs/42" }
← { "room": "docs/42", "changed": [{ "id": "m1", "state": { "cursor": 9 } }], "count": 2 }
← { "room": "docs/42", "left": ["m1"], "count": 1 }
```

A push has what happened in a moment, in `joined`, `changed` and `left`, with the last state of each member. It may tell a client of itself, or of a member it already has, so keep the members by `id`.

**Who may join.** `access` names an operation of the output that only reads. It is called as the caller, with the parameters of the name as its input, so its `access`, owner, tenant and team decide, and its own problem is the answer to one it refuses. Name an operation that fails for whoever may not read the entity, as a `get` does: a `list` answers everyone, with an empty page. Then the `authorize` of the session, if it has one, is asked with the name of the room, as it is for a topic. Reading who is there asks the same. The access of each member is asked again every `checkSeconds` (60), and one who lost it leaves, with `{ room, end: "forbidden" }`, as does a session that is now of another person. A check that takes over 30 seconds, or waits that long for its turn, has failed, and five in a row put the member out with `failed`: whatever hangs in the application, nobody stays for longer than those five. `{ public: true }` lets anyone in.

**Tenants.** Rooms of one name in two tenants are two rooms, by the `tenant` of the access of the operation. An operation with a context that does not declare one makes you say it in the room: `tenant: "shopId"`, the key of the context that holds it, or `tenant: false` when a name is never of two tenants, as with an id. A public room has no tenant.

**What the others see.** A member is an id and what `member.of` gives, which `view` has to allow: never the principal, unless you put it there. Neither a view nor a state may hold a key that is sensitive or encrypted, by its property or by the options of the entity it comes from. A state that does not fit its blueprint is a 400 with its `issues`, and is sent to nobody.

**Leaving.** A client leaves with `{ leave }` or when its socket closes. A socket that dies says nothing, so a member whose client is silent is out within `leaveAfterSeconds` (30), with `{ room, end: "silent" }`. To keep within that time the server puts it out a little before, so a client gives a sign of life at least every half of it, 15 seconds by default. Any message counts. With nothing to say, send `{ "stay": "docs/42" }`, or ping from the server and call `session.alive()` when the pong comes:

<!-- docs:code skip: one more handler of the Bun.serve above -->
```ts
pong(ws) {
	ws.data.session?.alive();
},
```

Bun pings on its own (`sendPings`), but only a socket that has been idle for a good part of its `idleTimeout`: keep that time at half of `leaveAfterSeconds` or less, or ping on a timer of yours.

**Reading a room.** `await rooms.count("docs/42")` and `await rooms.presence("docs/42")` answer in the process, for a use case that is given `rooms` as a service. A room of a tenant needs it, `{ tenant }`. They ask nothing of the caller: the `access` of the use case does. Over `redisHub`, a process with no member in the room asks the others first, which takes about 200 milliseconds. A client that is not in the room sends `{ presence }` or `{ count }`.

**Limits,** each refused past it with a 429: `maxMembers` (100) of a room, `updatesPerSecond` (20) that a session sends to the rooms of one kind, joins and reads (`presence`, `count`) included, and `maxRooms` (20) of a session. A state holds at most `maxStateBytes` (4096), else it is a 400.

**Two declarations.** A declaration has a `name`, and rooms of two of them are never the same rooms, even with one name for both rooms: a public page and an office that both have `docs/{id}` do not see the members of each other. Over one hub a name is taken once. For two outputs to share rooms, give both what one `roomsOf` returns: its `access` must then ask the same operation in each.

**With several processes,** the rooms are those of the hub: with `redisHub`, each process sees the members of the others, and no store is needed. Each says who it has a few times in `leaveAfterSeconds`, so the members of a process that died are gone within that time, and those of one that was cut off come back with it. Two processes that admit a member at the same moment may pass `maxMembers` by a few. Give the declaration the same `name` in every process, and another to one of a different application. Processes whose pattern, `access`, `tenant`, `state` or `view` differ do not share members, so while a new version that changes one of these rolls out, the members on the old one and on the new one do not see each other.

A room holds only what is true now. Text that several people edit together, and anything that must outlive the last member, belong in your entities.

## 10. Testing it

`endpoint.handle(message, { values })` answers one message with no connection, so a test calls operations without a socket. Subscriptions need a session: give `endpoint.session` an object with a `send` method and read what it received.

<!-- docs:code continue -->
```ts
const reply = await endpoint.handle({
	id: 1,
	op: "Tasks.create",
	input: { title: "Write the guide", done: false },
});
// { id: 1, value: { task: { ... } } }

const received: string[] = [];
const session = endpoint.session(
	{ send: (text) => received.push(text) },
	{ hub },
);
await session.message(JSON.stringify({ id: 1, subscribe: "tasks" }));
```

For the rest of an application's tests (spying on the database, overriding a dependency), see [Testing an application](testing.md).
