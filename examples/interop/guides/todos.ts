// todos.ts: the server only
import {
	commandOf,
	implementationOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
} from "@afora/core";
import { hono } from "@afora/hono";
import { Todo } from "./todo";
import {
	AddTodo as AddTodoContract,
	TodoAlreadyExists,
} from "./todos.contract";

export const Todos = repositoryOf({
	entity: Todo,
	actions: ["findBySlug", "create"],
	provider: inMemoryProvider(),
});

export class AddTodo extends implementationOf(AddTodoContract, {
	dependencies: { Todos },
}) {
	override async execute() {
		if (await this.dependencies.Todos.findBySlug(this.input.slug)) {
			throw new TodoAlreadyExists({ source: "AddTodo" });
		}
		const todo = await this.dependencies.Todos.create(new Todo(this.input));
		return { todo: todo.toJSON() };
	}
}

export const Api = outputOf({
	name: "Api",
	commands: [commandOf({ name: "Todos", useCases: { addTodo: AddTodo } })],
	statuses: { TodoAlreadyExists: 409 },
	pipe: [hono()],
});
