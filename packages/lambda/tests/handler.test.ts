import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
	type AlbResult,
	type ApiGatewayV1Result,
	type ApiGatewayV2Result,
	InvalidLambdaHandlerOptions,
	type LambdaContext,
	type LambdaEvent,
	type LambdaResult,
	type LambdaSource,
	lambdaHandler,
	lambdaOf,
	UnsupportedLambdaEvent,
} from "../src/index";
import { build, LOGO } from "./app";

const SOURCES = ["apigw-v1", "apigw-v2", "function-url", "alb"] as const;
const DOMAINS: Record<LambdaSource, string> = {
	"apigw-v1": "abcdef1234.execute-api.us-east-1.amazonaws.com",
	"apigw-v2": "fghij56789.execute-api.us-east-1.amazonaws.com",
	"function-url":
		"abcdefghijklmnopqrstuvwxyz012345.lambda-url.us-east-1.on.aws",
	alb: "afora-lambda-123578498.us-east-1.elb.amazonaws.com",
};

const fixture = async (source: string, name: string): Promise<LambdaEvent> =>
	Bun.file(join(import.meta.dir, "fixtures", source, `${name}.json`)).json();

let invocations = 0;
const contextOf = (awsRequestId?: string): LambdaContext => ({
	awsRequestId:
		awsRequestId ??
		`0b6f1a52-6c1e-4c3f-9f0a-${String(++invocations).padStart(12, "0")}`,
	functionName: "afora-lambda",
	getRemainingTimeInMillis: () => 3000,
});

/** The headers of a result, one list of values per lower-case name, whatever the source. */
function headersOf(result: LambdaResult): Record<string, string[]> {
	const headers: Record<string, string[]> = {};
	const single = (result as ApiGatewayV2Result | AlbResult).headers ?? {};
	for (const [name, value] of Object.entries(single))
		headers[name.toLowerCase()] = [value];
	const multi =
		(result as ApiGatewayV1Result | AlbResult).multiValueHeaders ?? {};
	for (const [name, values] of Object.entries(multi))
		headers[name.toLowerCase()] = [...values];
	return headers;
}

/** The `Set-Cookie` values of a result, wherever its source puts them. */
const setCookiesOf = (result: LambdaResult): string[] =>
	"cookies" in result
		? [...result.cookies]
		: (headersOf(result)["set-cookie"] ?? []);

const jsonOf = (result: LambdaResult): unknown => {
	expect(result.isBase64Encoded).toBe(false);
	return JSON.parse(result.body);
};

const handlerOf = () => lambdaHandler(build().api);

describe("lambdaHandler: the four sources (#332)", () => {
	for (const source of SOURCES) {
		describe(source, () => {
			test("a stream of events is refused and let go, not waited for (#674)", async () => {
				let cancelled = false;
				const endless = () =>
					new Response(
						new ReadableStream({
							cancel() {
								cancelled = true;
							},
						}),
						{ headers: { "content-type": "text/event-stream; charset=utf-8" } },
					);
				const handler = lambdaHandler({ fetch: async () => endless() });
				const result = await handler(
					await fixture(source, "create-note"),
					contextOf(),
				);
				expect(result.statusCode).toBe(501);
				expect(jsonOf(result)).toMatchObject({
					title: "StreamNotSupported",
					status: 501,
				});
				expect(cancelled).toBe(true);
			});

			test(`JSON in and out, the status and the headers of the route (#332)`, async () => {
				const result = await handlerOf()(
					await fixture(source, "create-note"),
					contextOf(),
				);
				expect(result.statusCode).toBe(201);
				expect(headersOf(result)["content-type"]?.[0]).toContain(
					"application/json",
				);
				const { note } = jsonOf(result) as { note: Record<string, unknown> };
				expect(note.title).toBe("Hello");
				expect(note.id).toBeString();
				if (source === "alb")
					expect((result as AlbResult).statusDescription).toBe("201 Created");
			});

			test(`two Set-Cookie values stay apart (#332)`, async () => {
				const names = source === "alb" ? ["session-multi"] : ["session"];
				for (const name of names) {
					const result = await handlerOf()(
						await fixture(source, name),
						contextOf(),
					);
					expect(result.statusCode).toBe(200);
					const cookies = setCookiesOf(result);
					expect(cookies).toHaveLength(2);
					expect(cookies[0]).toStartWith("sid=s-1");
					expect(cookies[1]).toStartWith("theme=dark");
					expect(jsonOf(result)).toEqual({ name: "ana" });
					if (source === "apigw-v2" || source === "function-url") {
						expect(
							(result as ApiGatewayV2Result).headers["set-cookie"],
						).toBeUndefined();
					}
				}
			});

			test(`the cookies of the request reach the app (#332)`, async () => {
				const names = source === "alb" ? ["me", "me-multi"] : ["me"];
				for (const name of names) {
					const result = await handlerOf()(
						await fixture(source, name),
						contextOf(),
					);
					expect(result.statusCode).toBe(200);
					expect(jsonOf(result)).toEqual({ sid: "abc123", theme: "dark" });
				}
			});

			test(`a multipart upload read with ctx.fileOf, byte for byte (#332)`, async () => {
				const event = await fixture(source, "upload");
				const result = await handlerOf()(event, contextOf());
				expect(result.statusCode).toBe(200);
				// The file of the fixture: what was sent, hashed here.
				const headers =
					(event as { headers?: Record<string, string> }).headers ?? {};
				const form = await new Request("http://x/", {
					method: "PUT",
					headers: {
						"content-type":
							headers["content-type"] ?? headers["Content-Type"] ?? "",
					},
					body: Uint8Array.from(atob(event.body as string), (c) =>
						c.charCodeAt(0),
					),
				}).formData();
				const sent = form.get("avatar") as File;
				const digest = new Uint8Array(
					await crypto.subtle.digest("SHA-256", await sent.arrayBuffer()),
				);
				expect(jsonOf(result)).toEqual({
					name: "ana",
					bytes: sent.size,
					type: "image/png",
					sha256: [...digest]
						.map((byte) => byte.toString(16).padStart(2, "0"))
						.join(""),
				});
			});

			test(`a binary response is base64, never decoded as text (#332)`, async () => {
				const result = await handlerOf()(
					await fixture(source, "logo"),
					contextOf(),
				);
				expect(result.statusCode).toBe(200);
				expect(result.isBase64Encoded).toBe(true);
				expect(headersOf(result)["content-type"]).toEqual(["image/png"]);
				expect(
					Uint8Array.from(atob(result.body), (c) => c.charCodeAt(0)),
				).toEqual(LOGO);
			});

			test(`a forged X-Forwarded-Host does not change the URL; the query is as received (#332)`, async () => {
				const names = source === "alb" ? ["echo", "echo-multi"] : ["echo"];
				for (const name of names) {
					const event = await fixture(source, name);
					const result = await handlerOf()(event, contextOf());
					const seen = jsonOf(result) as {
						url: string;
						host: string;
						tags: string[];
						search: string;
					};
					expect(seen.host).toBe(DOMAINS[source]);
					expect(seen.url).not.toContain("evil.example");
					expect(seen.url).toStartWith(`https://${DOMAINS[source]}/raw/echo?`);
					// The single-value ALB event holds the last value of a repeated key only.
					expect(seen.tags).toEqual(
						name === "echo" && source === "alb" ? ["c&d"] : ["a b", "c&d"],
					);
				}
			});

			test(`a body that is not valid base64 is a 400, without calling the app (#332)`, async () => {
				let called = false;
				const handler = lambdaHandler({
					fetch: () => {
						called = true;
						return new Response("{}");
					},
				});
				const result = await handler(
					await fixture(source, "invalid-base64"),
					contextOf(),
				);
				expect(result.statusCode).toBe(400);
				expect(headersOf(result)["content-type"]).toEqual([
					"application/problem+json",
				]);
				expect(jsonOf(result)).toMatchObject({ status: 400 });
				expect(called).toBe(false);
			});

			test(`a service factory reads the event and context.awsRequestId from scope.native (#332)`, async () => {
				const context = contextOf("d4c3b2a1-0000-4000-8000-000000000332");
				const result = await handlerOf()(
					await fixture(source, "where"),
					context,
				);
				expect(result.statusCode).toBe(200);
				expect(jsonOf(result)).toEqual({
					url: `https://${DOMAINS[source]}/where`,
					awsRequestId: "d4c3b2a1-0000-4000-8000-000000000332",
					source,
				});
			});

			test(`awsRequestId is the request id when the client sent none; a sent one is kept (#332)`, async () => {
				const handler = handlerOf();
				const id = "d4c3b2a1-0000-4000-8000-0000000000aa";
				const fresh = await handler(
					await fixture(source, "where"),
					contextOf(id),
				);
				expect(headersOf(fresh)["x-request-id"]).toEqual([id]);

				const event = structuredClone(await fixture(source, "where")) as {
					headers?: Record<string, string>;
					multiValueHeaders?: Record<string, string[]>;
				};
				if (event.headers) event.headers["x-request-id"] = "client-id-1";
				if (event.multiValueHeaders)
					event.multiValueHeaders["x-request-id"] = ["client-id-1"];
				const sent = await handler(event as LambdaEvent, contextOf(id));
				expect(headersOf(sent)["x-request-id"]).toEqual(["client-id-1"]);
			});
		});
	}
});

describe("lambdaHandler: details (#332)", () => {
	test("an event of another service is refused with UnsupportedLambdaEvent (#332)", async () => {
		const handler = handlerOf();
		const sqs = { Records: [{ eventSource: "aws:sqs", body: "{}" }] };
		const error = await handler(sqs as never, contextOf()).catch((e) => e);
		expect(error).toBeInstanceOf(UnsupportedLambdaEvent);
		expect(error.message).toContain("API Gateway");
		const websocket = {
			requestContext: { routeKey: "$connect", eventType: "CONNECT" },
		};
		await expect(
			handler(websocket as never, contextOf()),
		).rejects.toBeInstanceOf(UnsupportedLambdaEvent);
	});

	test("a body larger than maxBodyBytes is a 413, without calling the app (#332)", async () => {
		let called = false;
		const handler = lambdaHandler(
			{
				fetch: () => {
					called = true;
					return new Response("{}");
				},
			},
			{ maxBodyBytes: 8 },
		);
		const event = await fixture("apigw-v2", "create-note");
		const result = await handler(event, contextOf());
		expect(result.statusCode).toBe(413);
		const upload = await handler(await fixture("alb", "upload"), contextOf());
		expect(upload.statusCode).toBe(413);
		expect(called).toBe(false);
	});

	test("the default limit is the 6 MiB payload limit of a synchronous invocation (#332)", async () => {
		let size = -1;
		const handler = lambdaHandler({
			fetch: async (request) => {
				size = (await request.arrayBuffer()).byteLength;
				return new Response(null, { status: 204 });
			},
		});
		const event = structuredClone(await fixture("apigw-v2", "create-note")) as {
			body: string;
		};
		event.body = "x".repeat(6 * 1024 * 1024);
		expect((await handler(event as LambdaEvent, contextOf())).statusCode).toBe(
			204,
		);
		expect(size).toBe(6 * 1024 * 1024);
		event.body += "x";
		expect((await handler(event as LambdaEvent, contextOf())).statusCode).toBe(
			413,
		);
	});

	test("a Host an ALB received that is not a host is a 400 (#332)", async () => {
		const event = structuredClone(await fixture("alb", "echo")) as {
			headers: Record<string, string>;
		};
		event.headers.host = "evil.example/@other";
		const result = await handlerOf()(event as LambdaEvent, contextOf());
		expect(result.statusCode).toBe(400);
	});

	test("a header the runtime refuses is a 400, not a failed invocation (#332)", async () => {
		const event = structuredClone(await fixture("apigw-v2", "where")) as {
			headers: Record<string, string>;
		};
		event.headers["bad header"] = "x";
		const result = await handlerOf()(event as LambdaEvent, contextOf());
		expect(result.statusCode).toBe(400);
	});

	test("a path with ? or # (decoded by API Gateway) stays in the path (#332)", async () => {
		let seen = "";
		const handler = lambdaHandler({
			fetch: (request) => {
				seen = request.url;
				return new Response("");
			},
		});
		const event = structuredClone(await fixture("apigw-v1", "where")) as {
			path: string;
		};
		event.path = "/a?b#c";
		await handler(event as LambdaEvent, contextOf());
		expect(new URL(seen).pathname).toBe("/a%3Fb%23c");
		expect(new URL(seen).search).toBe("");
	});

	test("v2 cookies are joined into one Cookie header (#332)", async () => {
		let cookie: string | null = null;
		const handler = lambdaHandler({
			fetch: (request) => {
				cookie = request.headers.get("cookie");
				return new Response("");
			},
		});
		await handler(await fixture("function-url", "me"), contextOf());
		expect(cookie as string | null).toBe("sid=abc123; theme=dark");
	});

	test("text types are text, other types and encoded bodies base64 (#332)", async () => {
		const cases: [Record<string, string>, boolean][] = [
			[{ "content-type": "text/html; charset=utf-8" }, false],
			[{ "content-type": "application/problem+json" }, false],
			[{ "content-type": "image/svg+xml" }, false],
			[{ "content-type": "application/octet-stream" }, true],
			[{ "content-type": "text/plain; charset=iso-8859-1" }, true],
			[
				{ "content-type": "application/json", "content-encoding": "gzip" },
				true,
			],
		];
		for (const [headers, base64] of cases) {
			const handler = lambdaHandler({
				fetch: () => new Response("café", { headers }),
			});
			const result = await handler(
				await fixture("apigw-v2", "where"),
				contextOf(),
			);
			expect(result.isBase64Encoded, JSON.stringify(headers)).toBe(base64);
			const text = base64
				? new TextDecoder().decode(
						Uint8Array.from(atob(result.body), (c) => c.charCodeAt(0)),
					)
				: result.body;
			expect(text).toBe("café");
		}
	});

	test("without multi-value headers on the ALB, several cookies are a 500 naming the setting (#332)", async () => {
		const warn = console.warn;
		const warnings: unknown[] = [];
		console.warn = (...args: unknown[]) => warnings.push(args);
		try {
			const result = (await handlerOf()(
				await fixture("alb", "session"),
				contextOf(),
			)) as AlbResult;
			expect(result.statusCode).toBe(500);
			expect(result.statusDescription).toBe("500 Internal Server Error");
			expect(result.multiValueHeaders).toBeUndefined();
			expect(result.headers?.["set-cookie"]).toBeUndefined();
			expect(result.headers?.["content-type"]).toBe("application/problem+json");
			const problem = JSON.parse(result.body) as { detail: string };
			expect(problem.detail).toContain("lambda.multi_value_headers.enabled");
			expect(warnings).toHaveLength(0);
		} finally {
			console.warn = warn;
		}
	});

	test("without multi-value headers on the ALB, one cookie is sent (#332)", async () => {
		const handler = lambdaHandler({
			fetch: () =>
				new Response("{}", {
					headers: {
						"content-type": "application/json",
						"set-cookie": "sid=s-1; Path=/; HttpOnly",
					},
				}),
		});
		const result = (await handler(
			await fixture("alb", "session"),
			contextOf(),
		)) as AlbResult;
		expect(result.statusCode).toBe(200);
		expect(result.headers?.["set-cookie"]).toBe("sid=s-1; Path=/; HttpOnly");
	});

	test("maxBodyBytes must be an integer greater than 0 (#332)", () => {
		const app = { fetch: () => new Response("") };
		for (const maxBodyBytes of [
			0,
			-1,
			1.5,
			Number.NaN,
			Number.POSITIVE_INFINITY,
		]) {
			expect(() => lambdaHandler(app, { maxBodyBytes })).toThrow(
				InvalidLambdaHandlerOptions,
			);
		}
		expect(() => lambdaHandler(app, { maxBodyBytes: 1_000_000 })).not.toThrow();
	});

	test("repeated Cookie headers of REST and ALB events are joined with '; ' (#332)", async () => {
		const seen: (string | null)[] = [];
		const handler = lambdaHandler({
			fetch: (request) => {
				seen.push(request.headers.get("cookie"));
				return new Response("");
			},
		});
		for (const source of ["apigw-v1", "alb"]) {
			const event = structuredClone(
				await fixture(source, source === "alb" ? "me-multi" : "me"),
			) as unknown as { multiValueHeaders: Record<string, string[]> };
			const name = "Cookie" in event.multiValueHeaders ? "Cookie" : "cookie";
			// An HTTP/2 client sends one cookie header per cookie.
			event.multiValueHeaders[name] = ["sid=abc123", "theme=dark"];
			await handler(event as unknown as LambdaEvent, contextOf());
		}
		expect(seen).toEqual(["sid=abc123; theme=dark", "sid=abc123; theme=dark"]);
	});

	test("a raw # in the query stays in the query, not a fragment (#332)", async () => {
		let seen = "";
		const handler = lambdaHandler({
			fetch: (request) => {
				seen = request.url;
				return new Response("");
			},
		});
		const event = structuredClone(await fixture("apigw-v2", "where")) as {
			rawQueryString: string;
		};
		event.rawQueryString = "a=1#b&c=2";
		await handler(event as unknown as LambdaEvent, contextOf());
		const url = new URL(seen);
		expect(url.hash).toBe("");
		expect(url.searchParams.get("a")).toBe("1#b");
		expect(url.searchParams.get("c")).toBe("2");
	});

	test("a body that is not UTF-8 is base64, whatever its type says (#332)", async () => {
		const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00]);
		const cases: (Record<string, string> | undefined)[] = [
			undefined,
			{ "content-type": "application/json" },
		];
		for (const headers of cases) {
			const handler = lambdaHandler({
				fetch: () => {
					const response = new Response(bytes, { headers });
					// A Uint8Array body gets no content-type of its own.
					expect(response.headers.get("content-type")).toBe(
						headers?.["content-type"] ?? null,
					);
					return response;
				},
			});
			const result = await handler(
				await fixture("apigw-v2", "where"),
				contextOf(),
			);
			expect(result.isBase64Encoded, JSON.stringify(headers)).toBe(true);
			expect(
				Uint8Array.from(atob(result.body), (c) => c.charCodeAt(0)),
			).toEqual(bytes);
		}
		// Text without a type stays text.
		const plain = await lambdaHandler({
			fetch: () => new Response(new TextEncoder().encode("olá")),
		})(await fixture("apigw-v2", "where"), contextOf());
		expect(plain.isBase64Encoded).toBe(false);
		expect(plain.body).toBe("olá");
	});

	test("the bindings given to the app cannot be changed (#332)", async () => {
		let bindings: unknown;
		const handler = lambdaHandler({
			fetch: (_request, given) => {
				bindings = given;
				return new Response("");
			},
		});
		await handler(await fixture("alb", "where"), contextOf());
		expect(Object.isFrozen(bindings)).toBe(true);
	});

	test("lambdaOf is undefined outside an invocation (#332)", () => {
		expect(lambdaOf(undefined)).toBeUndefined();
		expect(lambdaOf({ env: { event: {}, context: {} } })).toBeUndefined();
	});

	test("the app gets the bindings as the second argument of fetch (#332)", async () => {
		let bindings: unknown;
		const handler = lambdaHandler({
			fetch: (_request, given) => {
				bindings = given;
				return new Response("");
			},
		});
		const event = await fixture("alb", "where");
		const context = contextOf();
		await handler(event, context);
		expect(lambdaOf(bindings)).toEqual({ event, context, source: "alb" });
	});
});

describe("lambdaHandler: start (#332)", () => {
	test("app.start() runs once across invocations (#332)", async () => {
		let starts = 0;
		const handler = lambdaHandler(build().api, {
			start: {
				start: async () => {
					starts++;
				},
			},
		});
		const event = await fixture("apigw-v2", "where");
		const results = await Promise.all([
			handler(event, contextOf()),
			handler(event, contextOf()),
		]);
		await handler(event, contextOf());
		expect(results.map((r) => r.statusCode)).toEqual([200, 200]);
		expect(starts).toBe(1);
	});

	test("a failed start fails the invocation, and the next one starts again (#332)", async () => {
		let starts = 0;
		let called = 0;
		const handler = lambdaHandler(
			{
				fetch: () => {
					called++;
					return new Response("");
				},
			},
			{
				start: {
					start: async () => {
						starts++;
						if (starts === 1) throw new Error("DATABASE_URL is not set");
					},
				},
			},
		);
		const event = await fixture("function-url", "where");
		await expect(handler(event, contextOf())).rejects.toThrow("DATABASE_URL");
		expect(called).toBe(0);
		expect((await handler(event, contextOf())).statusCode).toBe(200);
		await handler(event, contextOf());
		expect(starts).toBe(2);
		expect(called).toBe(2);
	});

	test("an afora application is started once, ApplicationAlreadyStarted never raised (#332)", async () => {
		const { app, api } = build();
		const handler = lambdaHandler(api, { start: app });
		try {
			const event = await fixture("apigw-v1", "create-note");
			for (let index = 0; index < 3; index++) {
				expect((await handler(event, contextOf())).statusCode).toBe(201);
			}
			expect(app.started).toBe(true);
		} finally {
			await app.stop();
		}
	});
});
