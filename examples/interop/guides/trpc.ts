import { statusOf } from "@afora/core/adapters";
import { initTRPC, TRPCError } from "@trpc/server";
import { AddTodo } from "./todos";
import { AddTodo as AddTodoContract } from "./todos.contract";

const t = initTRPC.create();

// An exception declared in afora crosses tRPC with the status afora gives it.
const codeByStatus = {
	400: "BAD_REQUEST",
	401: "UNAUTHORIZED",
	403: "FORBIDDEN",
	404: "NOT_FOUND",
	409: "CONFLICT",
	422: "UNPROCESSABLE_CONTENT",
} as const;

const withStatus = t.middleware(async ({ next }) => {
	const result = await next();
	if (result.ok) return result;
	const status = statusOf(result.error.cause);
	const code = codeByStatus[status as keyof typeof codeByStatus];
	if (!code) return result;
	throw new TRPCError({
		code,
		message: (result.error.cause as Error).message,
		cause: result.error.cause,
	});
});

const procedure = t.procedure.use(withStatus);

export const router = t.router({
	addTodo: procedure
		.input(AddTodoContract.blueprint) // the blueprint is a Standard Schema
		.mutation(({ input }) => AddTodo.run(input)), // the domain is the use case
});

export type Router = typeof router;
