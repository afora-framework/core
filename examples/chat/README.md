# A chat

A chat with a language model in [`afora.json`](afora.json), made of the formulas of [`@afora/ai/chat`](../../docs/chat.md): threads of each caller, messages answered in parts, and two operations of the application as tools of the model, run as whoever sends the message. Written by hand: the model [`src/model.ts`](src/model.ts), the tools [`src/tools.ts`](src/tools.ts), [`src/server.ts`](src/server.ts), which serves the app, and [`catalogs.ts`](catalogs.ts), which tells the generator what a project that installs the packages has in them.

```sh
bun install
bun run generate      # src/domain from afora.json
ANTHROPIC_API_KEY=... CHAT_SYSTEM=... JWT_SECRET=... bun run start
bun test
```

`JWT_SECRET` has at least 32 characters. The data is in memory. The test puts `fakeModel` in place of the model, so it needs no key and no network.

## The path

1. `POST /threads` opens a thread of the caller.
2. `POST /threads/{threadId}/messages` with `{ "text": "..." }` and `accept: text/event-stream` streams the answer. A part `{ "tool": "desk_create" }` says a tool started.
3. `GET /notes` gives the notes of the caller, those the model wrote for them included.
4. `GET /threads/{threadId}/messages` pages the messages, the newest first.

The guide is in [Threads and messages](../../docs/chat.md).
