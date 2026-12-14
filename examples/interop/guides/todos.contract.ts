// todos.contract.ts: imported by the server and by the client
import { blueprintOf, contractOf, recordJsonOf } from "@afora/core";
import { Todo } from "./todo";

const TodoJson = recordJsonOf(Todo);

export const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	response: blueprintOf(() => ({ todo: TodoJson })),
});
