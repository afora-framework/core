import { describe, expect, test } from "bun:test";
import { commandOf, implementationOf, outputOf } from "@afora/core";
import {
	blueprintOf,
	ContractCallFailed,
	clientOf,
	contractOf,
	ExceptionLayers,
	exceptionOf,
	handlerTransport,
	InvalidBlueprintValue,
	type Transport,
	type TransportRequest,
} from "@afora/core/client";
import { hono } from "@afora/hono";
import { mount, type ViewHost } from "../src/experimental";
import {
	type BindingState,
	controllerOf,
	InvalidControllerDeclaration,
} from "../src/index";
import { memoryViewHost } from "../src/testing";

const TodoNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TodoNotFound",
	message: ({ id }: { readonly id: string }) => `There is no todo ${id}.`,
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
const Health = contractOf({
	name: "Health",
	route: { method: "get", path: "/health" },
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
});
const contracts = { AddTodo, GetTodo, Health };

/** The server: the contracts implemented and served by the hono sink. */
function server() {
	const todos = new Map<string, { id: string; title: string }>();
	const useCases = {
		add: class extends implementationOf(AddTodo) {
			override async execute() {
				const todo = { id: `t${todos.size + 1}`, title: this.input.title };
				todos.set(todo.id, todo);
				return { todo };
			}
		},
		get: class extends implementationOf(GetTodo) {
			override async execute() {
				const todo = todos.get(this.input.id);
				if (!todo) {
					throw new TodoNotFound({
						source: "GetTodo",
						details: { id: this.input.id },
					});
				}
				return { todo };
			}
		},
		health: class extends implementationOf(Health) {
			override async execute() {
				return { ok: true };
			}
		},
	};
	return outputOf({
		name: "Api",
		commands: [commandOf({ name: "Todos", useCases })],
		statuses: { TodoNotFound: 404 },
		pipe: [hono()],
	}).build();
}

/** A transport that records each request and answers with `answer`. */
function spy(answer: (request: TransportRequest) => Response) {
	const requests: TransportRequest[] = [];
	const transport: Transport = {
		send: async (request) => {
			requests.push(request);
			return answer(request);
		},
	};
	return { requests, transport };
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});

/** A controller over `transport`, with the views named after the bindings. */
function controllerOver(transport: Transport) {
	const client = clientOf(contracts, { transport });
	return controllerOf({
		client,
		bindings: {
			AddTodo: { contract: AddTodo, view: "add-form" },
			GetTodo: { contract: GetTodo, view: "todo-page" },
			Health: { contract: Health, view: "status-bar" },
		},
		onListenerError: () => {},
	});
}

const statuses = (states: readonly BindingState<never>[]) =>
	states.map((state) => state.status);

describe("controllerOf over handlerTransport and a Hono app", () => {
	test("drives idle -> pending -> success, shown through the reference host (#312)", async () => {
		const controller = controllerOver(handlerTransport(server()));
		const host = memoryViewHost();
		const unmount = mount(controller, host);

		expect(controller.state("AddTodo")).toEqual({ status: "idle" });
		const done = controller.call("AddTodo", { title: "Write" });
		expect(controller.state("AddTodo")).toEqual({ status: "pending" });
		const final = await done;

		expect(final).toEqual({
			status: "success",
			value: { todo: { id: "t1", title: "Write" } },
		});
		expect(controller.state("AddTodo")).toEqual(final);
		const shown = host.shown.filter(({ name }) => name === "AddTodo");
		expect(shown.map(({ view }) => view)).toEqual([
			"add-form",
			"add-form",
			"add-form",
		]);
		expect(statuses(shown.map(({ state }) => state))).toEqual([
			"idle",
			"pending",
			"success",
		]);
		unmount();
	});

	test("drives idle -> pending -> failure with an instance of a declared error (#312)", async () => {
		const controller = controllerOver(handlerTransport(server()));
		const host = memoryViewHost();
		mount(controller, host);

		const final = await controller.call("GetTodo", { id: "nope" });

		expect(final.status).toBe("failure");
		if (final.status !== "failure") throw new Error("expected a failure");
		expect(final.error).toBeInstanceOf(TodoNotFound);
		expect(final.error.message).toBe("There is no todo nope.");
		expect(final.issues).toEqual([]);
		const shown = host.shown.filter(({ name }) => name === "GetTodo");
		expect(statuses(shown.map(({ state }) => state))).toEqual([
			"idle",
			"pending",
			"failure",
		]);
	});

	test("a call without input works when the contract needs none (#312)", async () => {
		const controller = controllerOver(handlerTransport(server()));
		expect(await controller.call("Health")).toEqual({
			status: "success",
			value: { ok: true },
		});
	});
});

describe("the input of a call", () => {
	test("an invalid input is a failure with its issues, and no request is made (#312)", async () => {
		const { requests, transport } = spy(() => json({}));
		const controller = controllerOver(transport);
		const seen: string[] = [];
		controller.subscribe("AddTodo", (state) => seen.push(state.status));

		const final = await controller.call("AddTodo", {
			title: 42,
		} as never);

		expect(requests).toEqual([]);
		expect(final.status).toBe("failure");
		if (final.status !== "failure") throw new Error("expected a failure");
		expect(final.error).toBeInstanceOf(InvalidBlueprintValue);
		expect(final.issues.length).toBeGreaterThan(0);
		expect(final.issues[0]?.path).toEqual(["title"]);
		expect(seen).toEqual(["failure"]);
	});

	test("the signal of the call reaches the transport (#312)", async () => {
		const { requests, transport } = spy(() =>
			json({ todo: { id: "t1", title: "Write" } }, 201),
		);
		const controller = controllerOver(transport);
		const abort = new AbortController();

		await controller.call(
			"AddTodo",
			{ title: "Write" },
			{ signal: abort.signal },
		);

		expect(requests[0]?.signal).toBe(abort.signal);
	});

	test("an aborted call is a failure with the client exception (#312)", async () => {
		const { requests, transport } = spy(() => json({}));
		const controller = controllerOver(transport);
		const abort = new AbortController();
		abort.abort();

		const final = await controller.call(
			"AddTodo",
			{ title: "Write" },
			{ signal: abort.signal },
		);

		expect(requests).toEqual([]);
		expect(final.status).toBe("failure");
		if (final.status !== "failure") throw new Error("expected a failure");
		expect(final.error).toBeInstanceOf(ContractCallFailed);
	});

	test("an answer the contract does not declare is a failure with ContractCallFailed (#312)", async () => {
		const { transport } = spy(() => json({ nope: true }, 500));
		const controller = controllerOver(transport);

		const final = await controller.call("Health");

		if (final.status !== "failure") throw new Error("expected a failure");
		expect(final.error).toBeInstanceOf(ContractCallFailed);
	});
});

describe("listeners", () => {
	test("a listener that throws does not break the controller (#312)", async () => {
		const { transport } = spy(() =>
			json({ todo: { id: "t1", title: "Write" } }, 201),
		);
		const errors: unknown[] = [];
		const controller = controllerOf({
			client: clientOf(contracts, { transport }),
			bindings: { AddTodo: { contract: AddTodo, view: "add-form" } },
			onListenerError: (error, name) => errors.push([name, error]),
		});
		const boom = new Error("boom");
		controller.subscribe("AddTodo", () => {
			throw boom;
		});
		const seen: string[] = [];
		controller.subscribe("AddTodo", (state) => seen.push(state.status));

		const final = await controller.call("AddTodo", { title: "Write" });

		expect(final.status).toBe("success");
		expect(seen).toEqual(["pending", "success"]);
		expect(errors).toEqual([
			["AddTodo", boom],
			["AddTodo", boom],
		]);
	});

	test("subscribe gives a function that removes the listener (#312)", async () => {
		const { transport } = spy(() => json({ ok: true }));
		const controller = controllerOver(transport);
		const seen: string[] = [];
		const unsubscribe = controller.subscribe("Health", (state) =>
			seen.push(state.status),
		);
		await controller.call("Health");
		unsubscribe();
		unsubscribe();
		await controller.call("Health");
		expect(seen).toEqual(["pending", "success"]);
	});

	test("after unmount, no listener the host added is left (#312)", async () => {
		const { transport } = spy(() => json({ ok: true }));
		const controller = controllerOver(transport);
		const leaky = {
			mount(
				_view: string,
				handle: { subscribe(listener: () => void): () => void },
			) {
				// A host that never unsubscribes: the controller removes them.
				handle.subscribe(() => shown.push("seen"));
				return () => {};
			},
		};
		const shown: string[] = [];
		const unmount = mount(controller, leaky);
		await controller.call("Health");
		expect(shown).toEqual(["seen", "seen"]);

		unmount();
		unmount();
		await controller.call("Health");
		expect(shown).toEqual(["seen", "seen"]);
	});

	test("a later call wins over an earlier one still pending (#312)", async () => {
		const answers: ((response: Response) => void)[] = [];
		const transport: Transport = {
			send: () => new Promise((resolve) => answers.push(resolve)),
		};
		const controller = controllerOver(transport);
		const first = controller.call("AddTodo", { title: "First" });
		const second = controller.call("AddTodo", { title: "Second" });
		await Bun.sleep(0);
		answers[1]?.(json({ todo: { id: "t2", title: "Second" } }, 201));
		await second;
		answers[0]?.(json({ todo: { id: "t1", title: "First" } }, 201));
		expect((await first).status).toBe("success");

		expect(controller.state("AddTodo")).toEqual({
			status: "success",
			value: { todo: { id: "t2", title: "Second" } },
		});
	});
});

describe("the declaration", () => {
	test("refuses a binding without a contract, or a client without its call (#312)", () => {
		const client = clientOf(contracts, {
			transport: spy(() => json({})).transport,
		});
		expect(() =>
			controllerOf({
				client: client as never,
				bindings: { AddTodo: { contract: {}, view: "x" } } as never,
			}),
		).toThrow(InvalidControllerDeclaration);
		expect(() =>
			controllerOf({
				client: {} as never,
				bindings: { AddTodo: { contract: AddTodo, view: "x" } },
			}),
		).toThrow(InvalidControllerDeclaration);
		expect(() => controllerOf(undefined as never)).toThrow(
			InvalidControllerDeclaration,
		);
	});

	test("refuses an unknown binding name at run time (#312)", () => {
		const controller = controllerOver(spy(() => json({})).transport);
		expect(() => controller.state("Nope" as never)).toThrow(
			InvalidControllerDeclaration,
		);
	});

	test("types the state, the input and the bindings from the contract (#312)", async () => {
		const controller = controllerOver(spy(() => json({ ok: true })).transport);
		const state = controller.state("AddTodo");
		if (state.status === "success") {
			const title: string = state.value.todo.title;
			expect(typeof title).toBe("string");
		}
		const typed = (): void => {
			// @ts-expect-error: the input of AddTodo needs a title
			void controller.call("AddTodo", {});
			// @ts-expect-error: the title is a string
			void controller.call("AddTodo", { title: 1 });
			// @ts-expect-error: there is no binding named Nope
			controller.state("Nope");
			controllerOf({
				// @ts-expect-error: the client has no call for AddTodo
				client: clientOf(
					{ Health },
					{ transport: spy(() => json({})).transport },
				),
				bindings: { AddTodo: { contract: AddTodo, view: "x" } },
			});
		};
		expect(typeof typed).toBe("function");
		await controller.call("Health");
	});
});

describe("the order of states (#312 review)", () => {
	test("a listener that calls again while states are given keeps every listener in order (#312)", async () => {
		const { transport } = spy(() => json({ ok: true }));
		const controller = controllerOver(transport);
		let again: Promise<unknown> | undefined;
		controller.subscribe("Health", (state) => {
			if (state.status === "success" && again === undefined) {
				again = controller.call("Health");
			}
		});
		const seen: string[] = [];
		controller.subscribe("Health", (state) => {
			seen.push(state.status);
		});

		await controller.call("Health");
		expect(controller.state("Health").status).toBe("pending");
		expect(seen).toEqual(["pending", "success", "pending"]);
		expect(seen.at(-1)).toBe(controller.state("Health").status);
		await again;
		expect(seen).toEqual(["pending", "success", "pending", "success"]);
	});

	test("overlapping calls give pending once (#312)", async () => {
		const answers: ((response: Response) => void)[] = [];
		const transport: Transport = {
			send: () => new Promise((resolve) => answers.push(resolve)),
		};
		const controller = controllerOver(transport);
		const seen: string[] = [];
		controller.subscribe("Health", (state) => seen.push(state.status));
		const first = controller.call("Health");
		const second = controller.call("Health");
		await Bun.sleep(0);
		for (const answer of answers) answer(json({ ok: true }));
		await Promise.all([first, second]);
		expect(seen).toEqual(["pending", "success"]);
	});

	test("a value the client refuses itself goes pending, then failure (#312)", async () => {
		const { requests, transport } = spy(() => json({}));
		const controller = controllerOver(transport);
		const seen: string[] = [];
		controller.subscribe("GetTodo", (state) => seen.push(state.status));
		const final = await controller.call("GetTodo", { id: ".." });
		expect(requests).toEqual([]);
		expect(seen).toEqual(["pending", "failure"]);
		if (final.status !== "failure") throw new Error("expected a failure");
		expect(final.error).toBeInstanceOf(InvalidBlueprintValue);
	});
});

describe("the issues of a failure (#312 review)", () => {
	test("only items shaped like an issue are kept from what the server sent (#312)", async () => {
		const good = { code: "required", path: ["id"], message: "Needed." };
		const { transport } = spy(
			() =>
				new Response(
					JSON.stringify({
						type: "urn:afora:exception:TodoNotFound",
						title: "TodoNotFound",
						status: 404,
						detail: "There is no todo x.",
						issues: [
							good,
							"text",
							null,
							{ code: 1, path: [], message: "x" },
							{ code: "a", path: "id", message: "x" },
							{ code: "a", path: [], message: 2 },
						],
					}),
					{
						status: 404,
						headers: { "content-type": "application/problem+json" },
					},
				),
		);
		const controller = controllerOver(transport);
		const final = await controller.call("GetTodo", { id: "x" });
		if (final.status !== "failure") throw new Error("expected a failure");
		expect(final.error).toBeInstanceOf(TodoNotFound);
		expect(final.issues).toEqual([good]);
	});
});

describe("mount and the views (#312 review)", () => {
	test("the stable controller has no mount, and lists its views (#312)", () => {
		const controller = controllerOver(spy(() => json({})).transport);
		expect("mount" in controller).toBe(false);
		expect(controller.views).toEqual([
			{ name: "AddTodo", view: "add-form" },
			{ name: "GetTodo", view: "todo-page" },
			{ name: "Health", view: "status-bar" },
		]);
		expect(Object.isFrozen(controller.views)).toBe(true);
	});

	test("a view host is checked against the views it mounts (#312)", () => {
		const controller = controllerOver(spy(() => json({})).transport);
		const forNumbers: ViewHost<number> = { mount: () => () => {} };
		const narrow: ViewHost<"add-form"> = { mount: () => () => {} };
		const typed = (): void => {
			// @ts-expect-error: the views are strings, not numbers
			mount(controller, forNumbers);
			// @ts-expect-error: a host of one view is not a host of any string
			const wide: ViewHost<string> = narrow;
			void wide;
		};
		expect(typeof typed).toBe("function");
	});
});
