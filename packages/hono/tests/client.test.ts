import { afterAll, describe, expect, test } from "bun:test";
import {
	commandOf,
	entityOf,
	implementationOf,
	MASK,
	outputOf,
	Password,
} from "@afora/core";
import {
	blueprintOf,
	ContractCallFailed,
	type ContractResponse,
	clientOf,
	contractOf,
	ExceptionLayers,
	exceptionOf,
	fetchTransport,
	handlerTransport,
	listOf,
	recordJsonOf,
	type Transport,
} from "@afora/core/client";
import { hono } from "../src/index";

// The contracts, as a client imports them.
class Todo extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, pin: Password })),
) {}
const TodoJson = recordJsonOf(Todo);
const TodoNotFound = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TodoNotFound",
	message: ({ id }: { readonly id: string }) => `There is no todo ${id}.`,
});
const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text })),
	response: blueprintOf(() => ({ todo: TodoJson })),
});
const GetTodo = contractOf({
	name: "GetTodo",
	route: { method: "get", path: "/todos/{id}" },
	blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
	response: blueprintOf(() => ({ todo: TodoJson })),
	errors: [TodoNotFound],
});
const ListTodos = contractOf({
	name: "ListTodos",
	route: { method: "get", path: "/todos" },
	blueprint: blueprintOf((ctx) => ({ title: ctx.optional.string })),
	response: listOf(TodoJson),
});
const Fail = contractOf({
	name: "Fail",
	route: { method: "post", path: "/fail" },
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf(() => ({})),
});
const ReadNote = contractOf({
	name: "ReadNote",
	route: {
		method: "get",
		path: "/notes/{slug}",
		query: ["page", "draft"],
		headers: { locale: "X-Locale" },
		cookie: { session: "sid" },
	},
	blueprint: blueprintOf((ctx) => ({
		slug: ctx.string,
		page: ctx.integer,
		draft: ctx.boolean,
		locale: ctx.string,
		session: ctx.string,
	})),
	response: blueprintOf((ctx) => ({
		slug: ctx.string,
		page: ctx.integer,
		draft: ctx.boolean,
		locale: ctx.string,
		session: ctx.string,
	})),
});
const SignIn = contractOf({
	name: "SignIn",
	route: {
		method: "post",
		path: "/sign-in",
		setCookie: { token: { name: "sid", httpOnly: true } },
	},
	blueprint: blueprintOf((ctx) => ({ user: ctx.string })),
	response: blueprintOf((ctx) => ({ user: ctx.string, token: ctx.string })),
});
const contracts = { AddTodo, GetTodo, ListTodos, Fail, ReadNote, SignIn };

/** The server: the contracts implemented and served by the hono sink. */
function server() {
	const todos = new Map<string, Todo>();
	const useCases = {
		add: class extends implementationOf(AddTodo) {
			override async execute() {
				const todo = new Todo({
					title: this.input.title,
					pin: Password.demo().value,
				});
				todos.set(todo.id, todo);
				return { todo } as never;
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
				return { todo } as never;
			}
		},
		list: class extends implementationOf(ListTodos) {
			override async execute() {
				const { title } = this.input;
				return [...todos.values()].filter(
					(todo) => title === undefined || todo.title === title,
				) as never;
			}
		},
		read: class extends implementationOf(ReadNote) {
			override async execute() {
				return { ...this.input } as never;
			}
		},
		signIn: class extends implementationOf(SignIn) {
			override async execute() {
				return { user: this.input.user, token: "t-1" } as never;
			}
		},
		fail: class extends implementationOf(Fail) {
			override async execute(): Promise<never> {
				throw new Error("boom");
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

/** The same calls, whatever the transport. */
async function roundTrip(transport: Transport) {
	const api = clientOf(contracts, { transport });

	const added = await api.AddTodo({ title: "Write" });
	const typed: ContractResponse<typeof AddTodo> = added;
	expect(typed.todo.title).toBe("Write");
	expect(typed.todo.pin).toBe(MASK);

	expect(await api.GetTodo({ id: added.todo.id })).toEqual(added);
	await api.AddTodo({ title: "Read" });
	const all: ContractResponse<typeof ListTodos> = await api.ListTodos();
	expect(all.map((todo) => todo.title)).toEqual(["Write", "Read"]);
	expect(
		(await api.ListTodos({ title: "Read" })).map((todo) => todo.title),
	).toEqual(["Read"]);

	const missing = await api
		.GetTodo({ id: "nope" })
		.catch((error: unknown) => error);
	expect(missing).toBeInstanceOf(TodoNotFound);
	expect((missing as Error).message).toBe("There is no todo nope.");

	// The path, the query, a header and a cookie, coerced by the server.
	for (const slug of ["a/b", "with space", "100%", "x?y#z"]) {
		const note = await api.ReadNote({
			slug,
			page: 2,
			draft: false,
			locale: "pt-BR",
			session: "s 1",
		});
		expect(note).toEqual({
			slug,
			page: 2,
			draft: false,
			locale: "pt-BR",
			session: "s 1",
		});
	}

	// A key the route sends as a cookie leaves the body, and the result.
	const signedIn = await api.SignIn({ user: "ana" });
	expect(signedIn).toEqual({ user: "ana" });

	const failed = await api.Fail().catch((error: unknown) => error);
	expect(failed).toBeInstanceOf(ContractCallFailed);
	expect(
		(failed as InstanceType<typeof ContractCallFailed>).details.status,
	).toBe(500);
}

describe("clientOf against @afora/hono", () => {
	test("handlerTransport calls the contracts in process and returns ContractResponse (#306)", async () => {
		await roundTrip(handlerTransport(server()));
	});

	const listening = Bun.serve({ port: 0, fetch: server().fetch });
	afterAll(() => listening.stop(true));

	test("fetchTransport calls them on a local server and returns ContractResponse (#306)", async () => {
		await roundTrip(fetchTransport({ baseUrl: `${listening.url}` }));
	});
});
