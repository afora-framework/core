/** A module worker with one application for the isolate, as the docs make it. */
import {
	applicationOf,
	blueprintOf,
	commandOf,
	environmentOf,
	inMemoryProvider,
	outputOf,
	providerFrom,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import {
	type ExecutionContextLike,
	workerBindingsOf,
	workerOf,
} from "../../src/index";

interface Env {
	/** A binding that is not a string: another worker. */
	readonly GREETER: { fetch(url: string): Promise<Response> };
	readonly DATABASE_URL: string;
	/** The test server, which counts what the worker does. */
	readonly OUTSIDE: string;
}

// No `source`: it reads `process.env`, which the platform fills.
const Variables = environmentOf(
	blueprintOf((ctx) => ({ DATABASE_URL: ctx.url, OUTSIDE: ctx.url })),
);

interface Seen {
	read(): Promise<{ database: string; greeting: string }>;
}
const SeenService = serviceOf<Seen>("seen");

class Read extends useCaseOf({
	name: "Read",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({
		database: ctx.string,
		greeting: ctx.string,
	})),
	route: { method: "get", path: "/read" },
	dependencies: { seen: SeenService },
}) {
	override execute() {
		return this.dependencies.seen.read();
	}
}

const Api = commandOf({ name: "Api", useCases: { read: Read } });
const Http = outputOf({ name: "Http", commands: [Api], pipe: [hono({})] });

const App = applicationOf({
	name: "workerd",
	environments: { Variables },
	// The start does real I/O, as a connection to a database does.
	provider: providerFrom(Variables, async ({ OUTSIDE }) => {
		const connected = await fetch(`${OUTSIDE}connect`);
		await connected.text();
		if (!connected.ok) throw new Error("cannot connect with s3cret");
		return inMemoryProvider();
	}),
	useCases: { Read },
	commands: { Api },
	outputs: { Http },
	services: {
		seen: (scope): Seen => {
			const worker = workerBindingsOf<Env>(scope.native);
			return {
				read: async () => {
					if (worker === undefined) throw new Error("no bindings");
					const { env, ctx } = worker;
					// Sent after the response: only `waitUntil` lets it out.
					ctx.waitUntil(
						new Promise((done) => setTimeout(done, 200)).then(() =>
							fetch(`${env.OUTSIDE}deferred`),
						),
					);
					const greeting = await env.GREETER.fetch("http://greeter/");
					return {
						database: scope.environment(Variables).DATABASE_URL,
						greeting: await greeting.text(),
					};
				},
			};
		},
	},
});

const api = App.outputs.Http.build();
const worker = workerOf<Env>(api, { start: App });
// The same application, for requests that do not wait long for its start.
const impatient = workerOf<Env>(api, { start: App, startTimeoutMs: 1_500 });

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContextLike) {
		if (new URL(request.url).pathname === "/ping") return new Response("up");
		// A test leaves a variable out of the first request and sets it for the
		// next. In a real deploy, setting it makes a new isolate: what is tried
		// here is that a failed start is made again.
		const without = request.headers.get("x-without");
		if (without === null) process.env.DATABASE_URL = env.DATABASE_URL;
		else delete process.env[without];
		const chosen = request.headers.has("x-impatient") ? impatient : worker;
		return chosen.fetch(request, env, ctx);
	},
};
