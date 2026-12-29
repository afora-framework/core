/** A module worker over the Elysia output of afora, as the README writes it. */

import {
	applicationOf,
	blueprintOf,
	commandOf,
	outputOf,
	serviceOf,
	useCaseOf,
} from "@afora/core";
import { elysia } from "@afora/elysia";
import { Elysia } from "elysia";
import { workerBindingsOf, workerOf } from "../../src/index";

interface Env {
	readonly DATABASE_URL: string;
}

interface Seen {
	read(): string;
}
const SeenService = serviceOf<Seen>("seen");

class Read extends useCaseOf({
	name: "Read",
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ database: ctx.string })),
	route: { method: "get", path: "/read" },
	dependencies: { seen: SeenService },
}) {
	override async execute() {
		return { database: this.dependencies.seen.read() };
	}
}

class Add extends useCaseOf({
	name: "Add",
	blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
	response: blueprintOf((ctx) => ({ title: ctx.string, database: ctx.string })),
	route: { method: "post", path: "/notes" },
	dependencies: { seen: SeenService },
}) {
	override async execute() {
		return {
			title: this.input.title,
			database: this.dependencies.seen.read(),
		};
	}
}

const Api = commandOf({ name: "Api", useCases: { read: Read, add: Add } });
const Http = outputOf({
	name: "Http",
	commands: [Api],
	pipe: [elysia({}, { app: new Elysia({ precompile: true }) })],
});

const App = applicationOf({
	name: "workerd-elysia",
	useCases: { Read, Add },
	commands: { Api },
	outputs: { Http },
	services: {
		seen: (scope): Seen => {
			const worker = workerBindingsOf<Env>(scope.native);
			return { read: () => worker?.env.DATABASE_URL ?? "no worker" };
		},
	},
});

const worker = workerOf<Env>(App.outputs.Http.build(), { start: App });

export default {
	fetch(
		request: Request,
		env: Env,
		ctx: { waitUntil(promise: Promise<unknown>): void },
	) {
		if (new URL(request.url).pathname === "/ping") return new Response("up");
		return worker.fetch(request, env, ctx);
	},
};
