import { describe, expect, test } from "bun:test";
import {
	blueprintOf,
	commandOf,
	contractOf,
	entityOf,
	implementationOf,
	listOf,
	MASK,
	outputOf,
	Password,
	recordJsonOf,
	useCaseOf,
} from "@afora/core";
import type { HonoOptions } from "../src/index";
import { hono } from "../src/index";

// What a client imports: the entity and the contracts, no use case.
class Todo extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, pin: Password })),
) {}
const TodoJson = recordJsonOf(Todo);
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
});
const ListTodos = contractOf({
	name: "ListTodos",
	route: { method: "get", path: "/todos" },
	blueprint: blueprintOf(() => ({})),
	response: listOf(TodoJson),
});

/** The server: the same contracts implemented, or the same use cases inline. */
function server(fromContracts: boolean) {
	const todos = new Map<string, Todo>();
	const add = async (title: string) => {
		const todo = new Todo({ title, pin: Password.demo().value });
		todos.set(todo.id, todo);
		// The entity itself, not its toJSON: the response masks it.
		return { todo } as never;
	};
	const get = async (id: string) => ({ todo: todos.get(id) }) as never;
	const list = async () => [...todos.values()] as never;
	const useCases = fromContracts
		? {
				add: class extends implementationOf(AddTodo) {
					override execute() {
						return add(this.input.title);
					}
				},
				get: class extends implementationOf(GetTodo) {
					override execute() {
						return get(this.input.id);
					}
				},
				list: class extends implementationOf(ListTodos) {
					override execute() {
						return list();
					}
				},
			}
		: {
				add: class extends useCaseOf({ ...AddTodo }) {
					override execute() {
						return add(this.input.title);
					}
				},
				get: class extends useCaseOf({ ...GetTodo }) {
					override execute() {
						return get(this.input.id);
					}
				},
				list: class extends useCaseOf({ ...ListTodos }) {
					override execute() {
						return list();
					}
				},
			};
	const options = {
		docs: { path: "/openapi.json", info: { title: "Todos", version: "1.0.0" } },
	} satisfies HonoOptions;
	return outputOf({
		name: "Api",
		commands: [commandOf({ name: "Todos", useCases })],
		pipe: [hono(options)],
	}).build();
}

const post = (body: unknown) => ({
	method: "POST",
	body: JSON.stringify(body),
	headers: { "content-type": "application/json" },
});

describe("use cases implementing contracts", () => {
	test("are routed by the contract, and answer what its response parses", async () => {
		const app = server(true);
		const created = await app.request("/todos", post({ title: "Write" }));
		expect(created.status).toBe(201);
		const body = await created.json();
		const parsed = AddTodo.response.safeParse(body);
		expect(parsed.issues).toBeUndefined();
		const { todo } = body as { todo: { id: string; pin: string } };
		expect(todo.pin).toBe(MASK);

		const got = await app.request(`/todos/${todo.id}`);
		expect(got.status).toBe(200);
		expect(GetTodo.response.safeParse(await got.json()).issues).toBeUndefined();

		const listed = await app.request("/todos");
		const items = await listed.json();
		expect(ListTodos.response.safeParse(items).issues).toBeUndefined();
		expect(items).toEqual([body.todo]);
	});

	test("are documented as the same use cases declared inline", async () => {
		const document = async (fromContracts: boolean) =>
			(await server(fromContracts).request("/openapi.json")).json();
		expect(await document(true)).toEqual(await document(false));
	});
});
