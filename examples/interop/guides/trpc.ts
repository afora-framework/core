import { statusOf } from "@afora/core/adapters";
import { initTRPC, TRPCError } from "@trpc/server";
import { AddTodo } from "./todos";
import { AddTodo as AddTodoContract } from "./todos.contract";

// Each procedure names the exceptions it declares, as its meta.
type Declared = NonNullable<Parameters<typeof statusOf>[1]>["errors"];
export const t = initTRPC.meta<{ errors?: Declared }>().create();

// A status for an exception by name, as the `statuses` of an output.
const statuses = { TodoAlreadyExists: 409 };

// An exception crosses tRPC with the status afora gives it.
const codeByStatus = {
	400: "BAD_REQUEST",
	401: "UNAUTHORIZED",
	403: "FORBIDDEN",
	404: "NOT_FOUND",
	409: "CONFLICT",
	422: "UNPROCESSABLE_CONTENT",
} as const;

const withStatus = t.middleware(async ({ meta, next }) => {
	const result = await next();
	if (result.ok) return result;
	const status = statusOf(
		result.error.cause,
		{ errors: meta?.errors ?? [] },
		statuses,
	);
	const code = codeByStatus[status as keyof typeof codeByStatus];
	if (!code) return result;
	throw new TRPCError({
		code,
		message: (result.error.cause as Error).message,
		cause: result.error.cause,
	});
});

export const procedure = t.procedure.use(withStatus);

export const router = t.router({
	addTodo: procedure
		.meta({ errors: AddTodoContract.errors })
		.input(AddTodoContract.blueprint) // the blueprint is a Standard Schema
		.mutation(({ input }) => AddTodo.run(input)), // the domain is the use case
});

export type Router = typeof router;
