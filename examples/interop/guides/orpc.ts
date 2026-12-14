import { oc } from "@orpc/contract";
import { createRouterClient, implement, os } from "@orpc/server";
import { AddTodo } from "./todos";
import { AddTodo as AddTodoContract } from "./todos.contract";

// An afora blueprint as the schema of an oRPC procedure: both are Standard Schema.
export const addTodo = os
	.input(AddTodoContract.blueprint)
	.handler(({ input }) => AddTodo.run(input));

// oRPC, contract first: the same schemas in an oRPC contract.
export const contract = {
	addTodo: oc.input(AddTodoContract.blueprint).output(AddTodoContract.response),
};

export const implemented = implement(contract).router({
	addTodo: implement(contract).addTodo.handler(({ input }) =>
		AddTodo.run(input),
	),
});

export const client = createRouterClient(implemented);
