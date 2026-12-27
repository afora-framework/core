import { describe, expect, test } from "bun:test";
import { blueprintOf } from "../../std/blueprint";
import { InvalidBlueprintValue } from "../blueprint/exceptions";
import { listOf } from "../blueprint/list";
import { contractOf } from "../contract/contract";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";
import { clientOf } from "./client";
import { ContractCallFailed, InvalidClientDeclaration } from "./exceptions";
import { fetchTransport, handlerTransport } from "./transports";
import type {
	ClientOf,
	ContractProblem,
	Transport,
	TransportRequest,
} from "./types/client.interface";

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
	blueprint: blueprintOf((ctx) => ({
		id: ctx.string,
		full: ctx.optional.boolean,
	})),
	response: blueprintOf(() => ({ todo: Todo })),
	errors: [TodoNotFound],
});
const ListTodos = contractOf({
	name: "ListTodos",
	route: { method: "get", path: "/todos" },
	blueprint: blueprintOf(() => ({})),
	response: listOf(Todo),
});
const RenameTodo = contractOf({
	name: "RenameTodo",
	route: {
		method: "patch",
		path: "/todos/{id}",
		query: ["notify"],
		headers: { locale: "Accept-Language" },
		cookie: { session: "sid" },
	},
	blueprint: blueprintOf((ctx) => ({
		id: ctx.string,
		title: ctx.text,
		notify: ctx.optional.boolean,
		locale: ctx.optional.string,
		session: ctx.optional.string,
	})),
	response: blueprintOf(() => ({ todo: Todo })),
});
const RemoveTodo = contractOf({
	name: "RemoveTodo",
	route: { method: "delete", path: "/todos/{id}", status: 204 },
	blueprint: blueprintOf((ctx) => ({
		id: ctx.string,
		reason: ctx.optional.string,
	})),
	response: blueprintOf(() => ({})),
});
const PurgeTodos = contractOf({
	name: "PurgeTodos",
	route: { method: "delete", path: "/todos", body: true },
	blueprint: blueprintOf((ctx) => ({ before: ctx.string })),
	response: blueprintOf((ctx) => ({ removed: ctx.integer })),
});
const Health = contractOf({
	name: "Health",
	route: { method: "get", path: "/health", statuses: [503] },
	blueprint: blueprintOf(() => ({})),
	response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
});

const json = (body: unknown, status = 200, type = "application/json") =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": type },
	});
const problem = (body: Record<string, unknown>) =>
	json(body, body.status as number, "application/problem+json");

/** A transport that records each request and answers with `answer`. */
function spy(
	answer: (request: TransportRequest) => Response | Promise<Response>,
) {
	const requests: TransportRequest[] = [];
	const transport: Transport = {
		send: async (request) => {
			requests.push(request);
			return answer(request);
		},
	};
	return { requests, transport };
}

const todo = { id: "t1", title: "Write" };

describe("clientOf", () => {
	test("sends the input as the route says and resolves with the checked response (#306)", async () => {
		const { requests, transport } = spy((request) =>
			request.method === "GET" && request.path === "/todos"
				? json([todo])
				: json({ todo }, request.method === "POST" ? 201 : 200),
		);
		const api = clientOf(
			{ AddTodo, GetTodo, ListTodos, RenameTodo },
			{ transport },
		);

		expect(await api.AddTodo({ title: "Write" })).toEqual({ todo });
		expect(await api.GetTodo({ id: "a b/c", full: true })).toEqual({ todo });
		expect(await api.ListTodos()).toEqual([todo]);
		await api.RenameTodo({
			id: "t1",
			title: "Read",
			notify: false,
			locale: "pt-BR",
			session: "s 1",
		});

		expect(requests).toEqual([
			{
				contract: "AddTodo",
				method: "POST",
				path: "/todos",
				headers: {
					accept: "application/json, application/problem+json",
					"content-type": "application/json",
				},
				body: JSON.stringify({ title: "Write" }),
			},
			{
				contract: "GetTodo",
				method: "GET",
				path: "/todos/a%20b%2Fc?full=true",
				headers: { accept: "application/json, application/problem+json" },
			},
			{
				contract: "ListTodos",
				method: "GET",
				path: "/todos",
				headers: { accept: "application/json, application/problem+json" },
			},
			{
				contract: "RenameTodo",
				method: "PATCH",
				path: "/todos/t1?notify=false",
				headers: {
					accept: "application/json, application/problem+json",
					"content-type": "application/json",
					"accept-language": "pt-BR",
					cookie: "sid=s%201",
				},
				body: JSON.stringify({ title: "Read" }),
			},
		]);
	});

	test("sends a delete as a query, or as a body when the route says body: true (#306)", async () => {
		const { requests, transport } = spy((request) =>
			request.path.startsWith("/todos/")
				? new Response(null, { status: 204 })
				: json({ removed: 2 }),
		);
		const api = clientOf({ RemoveTodo, PurgeTodos }, { transport });

		expect(await api.RemoveTodo({ id: "t1", reason: "done" })).toBeUndefined();
		expect(await api.PurgeTodos({ before: "2026-01-01" })).toEqual({
			removed: 2,
		});
		expect(
			requests.map(({ method, path, body }) => ({ method, path, body })),
		).toEqual([
			{ method: "DELETE", path: "/todos/t1?reason=done", body: undefined },
			{
				method: "DELETE",
				path: "/todos",
				body: JSON.stringify({ before: "2026-01-01" }),
			},
		]);
	});

	test("checks the input before the transport is called (#306)", async () => {
		const { requests, transport } = spy(() => json({ todo }));
		const api = clientOf({ AddTodo, GetTodo }, { transport });

		const invalid = await api
			.AddTodo({ title: 1 } as never)
			.catch((error: unknown) => error);
		expect(invalid).toBeInstanceOf(InvalidBlueprintValue);
		expect(
			(
				invalid as InstanceType<typeof InvalidBlueprintValue>
			).details.issues.map((issue) => issue.path),
		).toEqual([["title"]]);

		const undeclared = await api
			.AddTodo({ title: "a", extra: 1 } as never)
			.catch((error: unknown) => error);
		expect(undeclared).toBeInstanceOf(InvalidBlueprintValue);
		expect(requests).toEqual([]);
	});

	test("throws before any request when a key of the path has no value (#306)", async () => {
		const Find = contractOf({
			name: "Find",
			route: { method: "get", path: "/things/{slug}" },
			blueprint: blueprintOf((ctx) => ({ slug: ctx.optional.string })),
			response: blueprintOf(() => ({})),
		});
		const { requests, transport } = spy(() => json({}));
		const error = await clientOf({ Find }, { transport })
			.Find({})
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(InvalidBlueprintValue);
		const { issues } = (error as InstanceType<typeof InvalidBlueprintValue>)
			.details;
		expect(issues.map(({ code, path }) => ({ code, path }))).toEqual([
			{ code: "required", path: ["slug"] },
		]);
		expect(requests).toEqual([]);
	});

	test("throws InvalidBlueprintValue with the issues of a response that fails its blueprint (#306)", async () => {
		const { transport } = spy(() =>
			json({ todo: { id: "t1" }, extra: true }, 201),
		);
		const error = await clientOf({ AddTodo }, { transport })
			.AddTodo({ title: "a" })
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(InvalidBlueprintValue);
		const { issues } = (error as InstanceType<typeof InvalidBlueprintValue>)
			.details;
		expect(issues.map(({ code, path }) => ({ code, path }))).toEqual(
			expect.arrayContaining([
				{ code: "required", path: ["todo", "title"] },
				{ code: "undeclared_key", path: ["extra"] },
			]),
		);
	});

	test("raises a declared error as its class, with the detail and the issues of the problem (#306)", async () => {
		const issues = [
			{ path: ["id"], code: "invalid_value", message: "Bad id." },
		];
		const { transport } = spy(() =>
			problem({
				type: "urn:afora:exception:TodoNotFound",
				title: "TodoNotFound",
				status: 404,
				detail: "There is no todo t9.",
				layer: "use-case",
				issues,
			}),
		);
		const error = await clientOf({ GetTodo }, { transport })
			.GetTodo({ id: "t9" })
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(TodoNotFound);
		const raised = error as InstanceType<typeof TodoNotFound>;
		expect(raised.message).toBe("There is no todo t9.");
		expect(raised.layer).toBe(ExceptionLayers.UseCase);
		expect(raised.source).toBe("GetTodo");
		expect((raised.details as unknown as { issues: unknown }).issues).toEqual(
			issues,
		);
	});

	test("raises an undeclared 4xx or 5xx as ContractCallFailed with its status (#306)", async () => {
		const sent = {
			type: "urn:afora:exception:Forbidden",
			title: "Forbidden",
			status: 403,
			detail: "No.",
		};
		const answers = [problem(sent), new Response("down", { status: 502 })];
		const { transport } = spy(() => answers.shift() as Response);
		const api = clientOf({ AddTodo }, { transport });

		const forbidden = await api
			.AddTodo({ title: "a" })
			.catch((caught: unknown) => caught);
		expect(forbidden).toBeInstanceOf(ContractCallFailed);
		const failed = forbidden as InstanceType<typeof ContractCallFailed>;
		expect(failed.layer).toBe(ExceptionLayers.Interface);
		expect(failed.details.status).toBe(403);
		expect(failed.details.problem).toEqual(sent);
		expect(failed.message).toBe("The call of AddTodo failed with 403: No.");

		const down = await api
			.AddTodo({ title: "a" })
			.catch((caught: unknown) => caught);
		expect(down).toBeInstanceOf(ContractCallFailed);
		expect((down as InstanceType<typeof ContractCallFailed>).details).toEqual({
			status: 502,
		});
	});

	test("raises a failure of the transport as ContractCallFailed with the cause (#306)", async () => {
		const cause = new TypeError("fetch failed");
		const transport: Transport = { send: () => Promise.reject(cause) };
		const error = await clientOf({ AddTodo }, { transport })
			.AddTodo({ title: "a" })
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(ContractCallFailed);
		expect((error as Error).cause).toBe(cause);
		expect(
			(error as InstanceType<typeof ContractCallFailed>).details.status,
		).toBeUndefined();
	});

	test("reads a status of route.statuses as the response, and a body that is not JSON as a failure (#306)", async () => {
		const answers = [
			json({ ok: false }, 503),
			new Response("<html>", {
				status: 200,
				headers: { "content-type": "text/html" },
			}),
		];
		const { transport } = spy(() => answers.shift() as Response);
		const api = clientOf({ Health }, { transport });

		expect(await api.Health()).toEqual({ ok: false });
		const error = await api.Health().catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ContractCallFailed);
		expect(
			(error as InstanceType<typeof ContractCallFailed>).details.status,
		).toBe(200);
	});

	test("refuses what it cannot call (#306)", () => {
		const transport: Transport = { send: async () => json({}) };
		const NoPath = contractOf({
			name: "NoPath",
			route: { method: "post" },
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
		});
		const NoRoute = contractOf({
			name: "NoRoute",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
		});
		// @ts-expect-error: a contract without a path cannot be called
		expect(() => clientOf({ NoPath }, { transport })).toThrow(
			InvalidClientDeclaration,
		);
		// @ts-expect-error: nor one without a route
		expect(() => clientOf({ NoRoute }, { transport })).toThrow(
			InvalidClientDeclaration,
		);
		expect(() => clientOf({ AddTodo: {} } as never, { transport })).toThrow(
			InvalidClientDeclaration,
		);
		expect(() => clientOf({ AddTodo }, {} as never)).toThrow(
			InvalidClientDeclaration,
		);
	});

	test("types each call by its contract (#306)", async () => {
		const { transport } = spy(() => json({ todo }, 201));
		const api = clientOf({ AddTodo, ListTodos, RemoveTodo }, { transport });
		const added: { todo: { id: string; title: string } } = await api.AddTodo({
			title: "a",
		});
		expect(added.todo.id).toBe("t1");
		// @ts-expect-error: the input of AddTodo has a title
		await api.AddTodo({ name: "a" }).catch(() => undefined);
		// @ts-expect-error: and it is required
		await api.AddTodo().catch(() => undefined);
		const removed: undefined = await api
			.RemoveTodo({ id: "t1" })
			.catch(() => undefined);
		expect(removed).toBeUndefined();
		// @ts-expect-error: there is no such contract
		expect(api.Other).toBeUndefined();
	});
});

describe("transports", () => {
	test("fetchTransport joins the base URL and sends the headers it is given (#306)", async () => {
		const seen: { url: string; init: RequestInit }[] = [];
		let token = "a";
		const transport = fetchTransport({
			baseUrl: "https://api.example.com/v1/",
			fetch: async (url, init) => {
				seen.push({ url, init });
				return json({ todo }, 201);
			},
			headers: () => ({ authorization: `Bearer ${token}` }),
		});
		const api = clientOf({ AddTodo }, { transport });
		await api.AddTodo({ title: "a" });
		token = "b";
		await api.AddTodo({ title: "b" });

		expect(seen.map(({ url }) => url)).toEqual([
			"https://api.example.com/v1/todos",
			"https://api.example.com/v1/todos",
		]);
		expect(
			seen.map(({ init }) => new Headers(init.headers).get("authorization")),
		).toEqual(["Bearer a", "Bearer b"]);
		expect(seen[0]?.init.method).toBe("POST");
		expect(seen[0]?.init.body).toBe(JSON.stringify({ title: "a" }));
	});

	test("fetchTransport trims any number of trailing slashes of the base URL in linear time (#306)", async () => {
		const seen: string[] = [];
		const transport = fetchTransport({
			baseUrl: `https://api.example.com/v1${"/".repeat(100_000)}`,
			fetch: async (url) => {
				seen.push(url);
				return json({ todo }, 201);
			},
		});
		const started = performance.now();
		await clientOf({ AddTodo }, { transport }).AddTodo({ title: "a" });
		expect(performance.now() - started).toBeLessThan(1_000);
		expect(seen).toEqual(["https://api.example.com/v1/todos"]);
	});

	test("handlerTransport calls fetch of the handler with a Request (#306)", async () => {
		const seen: Request[] = [];
		const transport = handlerTransport(
			{
				fetch: async (request) => {
					seen.push(request);
					return json({ todo }, 201);
				},
			},
			{ baseUrl: "http://app.local/api", headers: { "x-test": "1" } },
		);
		await clientOf({ AddTodo }, { transport }).AddTodo({ title: "a" });

		expect(seen[0]?.url).toBe("http://app.local/api/todos");
		expect(seen[0]?.method).toBe("POST");
		expect(seen[0]?.headers.get("x-test")).toBe("1");
		expect(await seen[0]?.json()).toEqual({ title: "a" });
	});
});

describe("clientOf: the path", () => {
	const Comment = contractOf({
		name: "RemoveComments",
		route: { method: "delete", path: "/todos/{id}/comments" },
		blueprint: blueprintOf((ctx) => ({ id: ctx.string })),
		response: blueprintOf(() => ({})),
	});

	test("rejects a path value of '', '.' or '..' before any request, on both transports (#306)", async () => {
		const reached: string[] = [];
		const handler = {
			fetch: async (request: Request) => {
				reached.push(new URL(request.url).pathname);
				return json({});
			},
		};
		const transports = [
			handlerTransport(handler),
			fetchTransport({
				baseUrl: "http://api.local",
				fetch: async (url) => {
					reached.push(new URL(url).pathname);
					return json({});
				},
			}),
		];
		for (const transport of transports) {
			const api = clientOf({ Comment }, { transport });
			for (const id of ["", ".", ".."]) {
				const error = await api
					.Comment({ id })
					.catch((caught: unknown) => caught);
				expect(error).toBeInstanceOf(InvalidBlueprintValue);
				const issues = (
					error as { details: { issues: { path: unknown; code: string }[] } }
				).details.issues;
				expect(issues[0]?.path).toEqual(["id"]);
				expect(issues[0]?.code).toBe("invalid_value");
			}
			// Text that only looks like dots once encoded stays one segment.
			await api.Comment({ id: "%2E%2E" });
			await api.Comment({ id: "..." });
		}
		expect(reached).toEqual([
			"/todos/%252E%252E/comments",
			"/todos/.../comments",
			"/todos/%252E%252E/comments",
			"/todos/.../comments",
		]);
	});
});

describe("clientOf: declared errors", () => {
	test("gives a declared error an object as details when the problem has no issues (#306)", async () => {
		const { transport } = spy(() =>
			problem({
				type: "urn:afora:exception:TodoNotFound",
				title: "TodoNotFound",
				status: 404,
				detail: "There is no todo t9.",
			}),
		);
		const error = await clientOf({ GetTodo }, { transport })
			.GetTodo({ id: "t9" })
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(TodoNotFound);
		const details = (error as { details: unknown }).details;
		expect(details).toEqual({});
		expect((details as { issues?: unknown }).issues).toBeUndefined();
	});

	test("passes issues on only when they are an array (#306)", async () => {
		const { transport } = spy(() =>
			problem({
				type: "urn:afora:exception:TodoNotFound",
				title: "TodoNotFound",
				status: 404,
				issues: "not a list",
			}),
		);
		const error = await clientOf({ GetTodo }, { transport })
			.GetTodo({ id: "t9" })
			.catch((caught: unknown) => caught);
		expect((error as { details: unknown }).details).toEqual({});
	});
});

describe("clientOf: cookies the route sets", () => {
	const Login = contractOf({
		name: "Login",
		route: {
			method: "post",
			path: "/login",
			setCookie: { token: { name: "sid", httpOnly: true } },
		},
		blueprint: blueprintOf((ctx) => ({ email: ctx.string })),
		response: blueprintOf((ctx) => ({ user: ctx.string, token: ctx.string })),
	});

	test("parses the response without the keys the route sends as cookies (#306)", async () => {
		const { transport } = spy(() => json({ user: "u1" }));
		const result = await clientOf({ Login }, { transport }).Login({
			email: "a@b.c",
		});
		expect(result).toEqual({ user: "u1" });
		expect(Object.hasOwn(result, "token")).toBe(false);
		// The key is not part of the type of the result either.
		const typed: { readonly user: string } = result;
		// @ts-expect-error the cookie key left the body
		result.token;
		expect(typed.user).toBe("u1");
	});

	test("drops a cookie key that a server sends in the body anyway (#306)", async () => {
		const { transport } = spy(() => json({ user: "u1", token: "secret" }));
		const result = await clientOf({ Login }, { transport }).Login({
			email: "a@b.c",
		});
		expect(result).toEqual({ user: "u1" });
	});
});

describe("clientOf: the frozen surface", () => {
	test("gives ContractCallFailed a problem with only the fields it checked (#306)", async () => {
		const { transport } = spy(() =>
			problem({
				type: "urn:afora:exception:Teapot",
				title: "Teapot",
				status: 418,
				detail: 7,
				issues: "many",
				layer: "use-case",
			}),
		);
		const error = await clientOf({ GetTodo }, { transport })
			.GetTodo({ id: "t1" })
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ContractCallFailed);
		const details = (error as InstanceType<typeof ContractCallFailed>).details;
		expect(details.status).toBe(418);
		const checked: ContractProblem | undefined = details.problem;
		expect(checked).toEqual({
			type: "urn:afora:exception:Teapot",
			title: "Teapot",
			status: 418,
			layer: "use-case",
		});
	});

	test("hands the signal of a call to the transport, fetch and the handler Request (#306)", async () => {
		const controller = new AbortController();
		const { requests, transport } = spy(() => json({ todo }, 201));
		await clientOf({ AddTodo }, { transport }).AddTodo(
			{ title: "a" },
			{ signal: controller.signal },
		);
		expect(requests[0]?.signal).toBe(controller.signal);

		const inits: RequestInit[] = [];
		const viaFetch = fetchTransport({
			baseUrl: "http://api.local",
			fetch: async (_url, init) => {
				inits.push(init);
				return json({ todo }, 201);
			},
		});
		await clientOf({ AddTodo }, { transport: viaFetch }).AddTodo(
			{ title: "a" },
			{ signal: controller.signal },
		);
		expect(inits[0]?.signal).toBe(controller.signal);

		const seen: Request[] = [];
		const viaHandler = handlerTransport({
			fetch: async (request) => {
				seen.push(request);
				return json({ todo }, 201);
			},
		});
		const api = clientOf({ AddTodo }, { transport: viaHandler });
		await api.AddTodo({ title: "a" }, { signal: controller.signal });
		expect(seen[0]?.signal.aborted).toBe(false);
		controller.abort();
		expect(seen[0]?.signal.aborted).toBe(true);
		// A call aborted before it is sent fails as the transport does.
		const aborted = await api
			.AddTodo({ title: "b" }, { signal: controller.signal })
			.catch((caught: unknown) => caught);
		expect(aborted).toBeInstanceOf(ContractCallFailed);
	});

	test("ClientOf takes only contracts that clientOf can call (#306)", () => {
		const Unrouted = contractOf({
			name: "Unrouted",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
		});
		// @ts-expect-error: a contract without a route path cannot be called
		type Refused = ClientOf<{ Unrouted: typeof Unrouted }>;
		type Accepted = ClientOf<{ AddTodo: typeof AddTodo }>;
		const accepted: keyof Accepted = "AddTodo";
		expect(accepted).toBe("AddTodo");
		expect(undefined as unknown as Refused).toBeUndefined();
	});

	test("exports only the client types users name (#306)", async () => {
		for (const entry of ["client.ts", "index.ts"]) {
			const source = await Bun.file(`${import.meta.dir}/../../${entry}`).text();
			const block = source.match(
				/export type \{([^}]*)\} from "\.\/core\/client\/types\/client\.interface";/,
			);
			const names = (block?.[1] ?? "")
				.split(",")
				.map((name) => name.trim())
				.filter(Boolean);
			expect(names).toEqual([
				"ClientCallOptions",
				"ClientOf",
				"ContractProblem",
				"FetchTransportOptions",
				"HandlerTransportOptions",
				"Transport",
				"TransportRequest",
			]);
		}
	});
});

describe("transports: headers and answers", () => {
	test("joins the cookie of the transport with the route's, and lets a route header win whatever its case (#306)", async () => {
		const inits: RequestInit[] = [];
		const seen: Request[] = [];
		const headers = {
			Cookie: "theme=dark",
			"Accept-Language": "pt",
			Authorization: "Bearer t",
		};
		const transports = [
			fetchTransport({
				baseUrl: "http://api.local",
				headers,
				fetch: async (_url, init) => {
					inits.push(init);
					return json({ todo });
				},
			}),
			handlerTransport(
				{
					fetch: async (request) => {
						seen.push(request);
						return json({ todo });
					},
				},
				{ headers: () => headers },
			),
		];
		for (const transport of transports) {
			await clientOf({ RenameTodo }, { transport }).RenameTodo({
				id: "t1",
				title: "a",
				locale: "en",
				session: "s1",
			});
		}
		for (const sent of [new Headers(inits[0]?.headers), seen[0]?.headers]) {
			expect(sent?.get("cookie")).toBe("theme=dark; sid=s1");
			expect(sent?.get("accept-language")).toBe("en");
			expect(sent?.get("authorization")).toBe("Bearer t");
		}
	});

	test("raises an answer of a transport that is not a Response as ContractCallFailed (#306)", async () => {
		const transport = {
			send: async () => ({ status: 200 }) as unknown as Response,
		};
		const error = await clientOf({ ListTodos }, { transport })
			.ListTodos()
			.catch((caught: unknown) => caught);
		expect(error).toBeInstanceOf(ContractCallFailed);
	});
});
