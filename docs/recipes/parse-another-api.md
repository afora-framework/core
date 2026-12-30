# Parse what another API answers

A use case calls the API of a catalog that is not yours. What comes back is input like any other: it is parsed by a blueprint before the use case returns or trusts it, and an answer that does not fit is a `502` with a fixed `detail`, not a `500`.

```ts
import {
	applicationOf,
	blueprintOf,
	commandOf,
	ExceptionLayers,
	environmentOf,
	exceptionOf,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";

export const CatalogAnswerRejected = exceptionOf<{ reason: string }>({
	layer: ExceptionLayers.Service,
	name: "CatalogAnswerRejected",
	message: "The catalog gave an answer that cannot be used.",
});

// What a product of the catalog may be: nothing else gets in
const Answer = blueprintOf((ctx) => ({
	id: ctx.text({ max: 40 }),
	name: ctx.text({ max: 120 }),
	image: ctx.url.with({ protocols: ["https:"], hosts: "public" }),
	tags: ctx.listOf(ctx.text({ max: 40 }), { maxItems: 10 }),
}));

type Send = (url: URL, init: RequestInit) => Promise<Response>;
const CatalogFetch = serviceOf<Send>("catalogFetch");
const Env = environmentOf(
	blueprintOf((ctx) => ({ CATALOG_API_KEY: ctx.text })),
);

const BASE = "https://catalog.example.com/v1/"; // never from the input
const MAX_BYTES = 64 * 1024;

const rejected = (reason: string) =>
	new CatalogAnswerRejected({ source: "GetProduct", details: { reason } });

// The JSON of a 2xx answer of at most 64 KiB
const jsonOf = async (response: Response): Promise<unknown> => {
	if (!response.ok) {
		await response.body?.cancel();
		throw rejected(`status ${response.status}`);
	}
	// Counted as it arrives: `response.json()` would hold any size in memory
	const reader = response.body?.getReader();
	const decoder = new TextDecoder();
	let text = "";
	let bytes = 0;
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > MAX_BYTES) {
			await reader.cancel();
			throw rejected("answer too large");
		}
		text += decoder.decode(value, { stream: true });
	}
	return JSON.parse(text + decoder.decode());
};

export class GetProduct extends useCaseOf({
	name: "GetProduct",
	blueprint: blueprintOf((ctx) => ({
		id: ctx.text({ max: 40, pattern: "^[a-z0-9-]+$" }),
	})),
	response: Answer,
	errors: [CatalogAnswerRejected],
	dependencies: { fetch: CatalogFetch, env: Env },
	route: { method: "get", path: "/products/{id}" },
	access: { public: true },
}) {
	override async execute({
		fetch = this.dependencies.fetch,
		env = this.dependencies.env,
	} = {}) {
		let answer: unknown;
		try {
			const url = new URL(
				`products/${encodeURIComponent(this.input.id)}`,
				BASE,
			);
			answer = await jsonOf(
				await fetch(url, {
					redirect: "manual", // a 3xx is then an answer that is not 2xx
					signal: AbortSignal.timeout(5000),
					headers: {
						accept: "application/json",
						authorization: `Bearer ${env.CATALOG_API_KEY}`,
					},
				}),
			);
		} catch (error) {
			if (error instanceof CatalogAnswerRejected) throw error;
			// No cause: the request holds the key, and the body is not ours
			throw rejected("no JSON answer could be read");
		}
		const parsed = Answer.safeParse(answer);
		if (parsed.issues) {
			throw rejected(
				parsed.issues
					.slice(0, 10)
					.map(({ path, code }) => {
						// The other side names keys: none may break a line of your log
						const at = path.join(".").replace(/[^\w.-]/g, "?");
						return `${at}: ${code}`.slice(0, 80);
					})
					.join("; "),
			);
		}
		return parsed.value;
	}
}

const Catalog = commandOf({ name: "Catalog", useCases: { get: GetProduct } });

export const appWith = (send: Send = fetch) => {
	const app = applicationOf({
		name: "shop",
		environments: { Env },
		useCases: { GetProduct },
		commands: { Catalog },
		services: { catalogFetch: () => send },
		outputs: {
			Api: outputOf({
				name: "Api",
				commands: [Catalog],
				statuses: { CatalogAnswerRejected: 502 },
				pipe: [hono()],
			}),
		},
	});
	return { app, api: app.outputs.Api.build() };
};
```

## What is refused

- **A key the blueprint does not declare,** at any depth. A field the other side adds breaks the call until you declare it.
- **A missing key or a wrong type,** and a text or a list over its limit.
- **A body over 64 KiB.** It is counted as it arrives and reading stops there, with or without a `content-length`. `response.json()` and `response.text()` would hold any size.
- **A status that is not 2xx,** redirects included, a body that is not JSON, a call that fails and one that takes over 5 seconds. They are one exception here; if a missing product is a `404` of yours, that is a decision for your application.

The 5 seconds and the 64 KiB are numbers to set for each API.

The check of `image` is on the protocol and the text of the host: nothing is fetched and no name is resolved, so a public name that points to a private address passes. The value is returned as written, credentials in it included. Before the server fetches such a URL, read it with `new URL` and check the address it connects to, after resolving the name and again on every redirect, or send the request through a proxy that does ([`Url.with`](../std-properties.md)).

## Why the status is 502

`statuses: { CatalogAnswerRejected: 502 }` gives the status. The `detail` of the problem is the fixed message of the exception, and neither `issues` nor `details` go in it. Without that entry the same declared error is a `422`, or a `400` if its details hold a list called `issues`: both would blame the caller for the answer of the other side. That is why the recipe names the detail `reason`.

`response: Answer` is a second check: without the parse, an answer with another key is a `500 InvalidUseCaseResponse`.

## The key and the log

The key of the catalog comes from the environment variable `CATALOG_API_KEY` and goes only in the `authorization` header. The exception keeps no `cause`, so neither the request nor the body travel with it. `details.reason` is for your log: it names at most ten paths and codes, and a path may hold a key name the other side chose, so every character of it but letters, digits, `_`, `.` and `-` becomes `?`.

The route is public to keep the recipe short: any caller spends your key and its quota, so give a route like this an `access` or a rate limit.
