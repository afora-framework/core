// todos.contract.ts: imported by the server and by the client
import {
	blueprintOf,
	contractOf,
	ExceptionLayers,
	exceptionOf,
	recordJsonOf,
} from "@afora/core";
import { Todo } from "./todo";

const TodoJson = recordJsonOf(Todo);

export const TodoAlreadyExists = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "TodoAlreadyExists",
	message: "A todo with this slug exists.",
});

export const AddTodo = contractOf({
	name: "AddTodo",
	route: { method: "post", path: "/todos", status: 201 },
	blueprint: blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	response: blueprintOf(() => ({ todo: TodoJson })),
	errors: [TodoAlreadyExists], // what a caller should expect
});
