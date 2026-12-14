import { expect, test } from "bun:test";
import { ExceptionLayers, exceptionOf } from "@afora/core";
import { clientOf, handlerTransport } from "@afora/core/client";
import type { ContractRouterClient } from "@orpc/contract";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { contract } from "./orpc";
import { Api } from "./todos";
import { AddTodo, TodoAlreadyExists } from "./todos.contract";
import { procedure, router, t } from "./trpc";

const trpc = (path: string, body: unknown, on: typeof router = router) =>
	fetchRequestHandler({
		endpoint: "/trpc",
		req: new Request(`http://localhost/trpc/${path}`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		}),
		router: on,
		createContext: () => ({}),
	});

test("trpc: a procedure calls a use case, and the declared TodoAlreadyExists arrives with the status of statuses, 409 (#327)", async () => {
	const first = await trpc("addTodo", { title: "Buy milk", slug: "Buy Milk" });
	expect(first.status).toBe(200);
	const { result } = (await first.json()) as {
		result: { data: { todo: { slug: string } } };
	};
	expect(result.data.todo.slug).toBe("buy-milk");

	const second = await trpc("addTodo", { title: "Buy milk", slug: "buy-milk" });
	expect(second.status).toBe(409);
	const { error } = (await second.json()) as {
		error: { message: string; data: { code: string; httpStatus: number } };
	};
	expect(error.data).toMatchObject({ code: "CONFLICT", httpStatus: 409 });
	expect(error.message).toBe("A todo with this slug exists.");
});

test("trpc: an exception the procedure declares and statuses does not name is a 422; an undeclared one stays a 500 (#327)", async () => {
	const Rejected = exceptionOf({
		layer: ExceptionLayers.UseCase,
		name: "Rejected",
		message: "Rejected.",
	});
	const local = t.router({
		declared: procedure.meta({ errors: [Rejected] }).mutation(() => {
			throw new Rejected({ source: "test" });
		}),
		undeclared: procedure.mutation(() => {
			throw new Rejected({ source: "test" });
		}),
	});
	const declared = await trpc("declared", {}, local as never);
	expect(declared.status).toBe(422);
	expect(
		((await declared.json()) as { error: { data: { code: string } } }).error
			.data.code,
	).toBe("UNPROCESSABLE_CONTENT");
	expect((await trpc("undeclared", {}, local as never)).status).toBe(500);
});

test("trpc: invalid input is a 400 from the blueprint (#327)", async () => {
	expect((await trpc("addTodo", { title: "x" })).status).toBe(400);
});

test("afora: the contract is served and called with a typed client (#327)", async () => {
	const api = clientOf(
		{ AddTodo },
		{ transport: handlerTransport(Api.build()) },
	);
	const { todo } = await api.AddTodo({ title: "Walk", slug: "walk" });
	expect(todo.slug).toBe("walk");
	// the declared exception is raised again as its class
	await expect(
		api.AddTodo({ title: "Walk", slug: "walk" }),
	).rejects.toBeInstanceOf(TodoAlreadyExists);
});

test("orpc: a procedure takes an afora blueprint as its input and calls a use case (#327)", async () => {
	const { addTodo } = await import("./orpc");
	const { call } = await import("@orpc/server");
	const result = await call(addTodo, { title: "Read", slug: "Read More" });
	expect(result.todo.slug).toBe("read-more");
	await expect(call(addTodo, { title: "x" } as never)).rejects.toMatchObject({
		code: "BAD_REQUEST",
	});
});

test("orpc: a contract with an afora input is implemented and called with a client (#327)", async () => {
	const { client } = await import("./orpc");
	const { todo } = await client.addTodo({ title: "Cook", slug: "Cook It" });
	expect(todo.slug).toBe("cook-it");
});

test("trpc: a typed client calls the procedure and receives the declared exception (#327)", async () => {
	const { createTRPCClient, httpBatchLink, TRPCClientError } = await import(
		"@trpc/client"
	);
	const client = createTRPCClient<typeof router>({
		links: [
			httpBatchLink({
				url: "http://localhost/trpc",
				fetch: ((input: string, init?: RequestInit) =>
					fetchRequestHandler({
						endpoint: "/trpc",
						req: new Request(input, init),
						router,
						createContext: () => ({}),
					})) as never,
			}),
		],
	});
	const { todo } = await client.addTodo.mutate({ title: "Sew", slug: "sew" });
	expect(todo.slug).toBe("sew");
	const error = await client.addTodo
		.mutate({ title: "Sew", slug: "sew" })
		.catch((thrown: unknown) => thrown);
	expect(error).toBeInstanceOf(TRPCClientError);
	expect(
		(error as { data: { code: string; httpStatus: number } }).data,
	).toMatchObject({
		code: "CONFLICT",
		httpStatus: 409,
	});
});

test("orpc: a client of the contract calls the implemented router over fetch (#327)", async () => {
	const { createORPCClient } = await import("@orpc/client");
	const { RPCLink } = await import("@orpc/client/fetch");
	const { RPCHandler } = await import("@orpc/server/fetch");
	const { implemented } = await import("./orpc");
	const handler = new RPCHandler(implemented);
	// typed by the contract, as orpc-client.ts is
	const client: ContractRouterClient<typeof contract> = createORPCClient(
		new RPCLink({
			url: "http://localhost/rpc",
			fetch: async (request) =>
				(await handler.handle(request, { prefix: "/rpc" })).response ??
				new Response(null, { status: 404 }),
		}),
	);
	const { todo } = await client.addTodo({ title: "Iron", slug: "Iron It" });
	expect(todo.slug).toBe("iron-it");
});
