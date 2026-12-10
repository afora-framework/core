import { describe, expect, expectTypeOf, test } from "bun:test";
import {
	compileRoutes,
	type HttpOptions,
	problemOf,
	statusOf,
} from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	ContractCallFailed,
	commandOf,
	contractOf,
	Exception,
	ExceptionLayers,
	environmentOf,
	exceptionOf,
	handlerTransport,
	type ILogger,
	InvalidClientDeclaration,
	InvalidUseCaseDeclaration,
	implementationOf,
	isService,
	Logger,
	memoryLogProvider,
	outputOf,
	type RemoteService,
	remoteServiceOf,
	ServiceNotBound,
	type Transport,
	UnregisteredUseCaseDependency,
	useCaseOf,
} from "../../index";

// The callee: a payments application, its contract shared with the caller.
const PaymentDeclined = exceptionOf({
	layer: ExceptionLayers.UseCase,
	name: "PaymentDeclined",
	message: "The card was declined.",
});
const CardBlocked = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "CardBlocked",
	message: "The card is blocked.",
});

const Charge = contractOf({
	name: "Charge",
	route: { method: "post", path: "/charges", status: 201 },
	blueprint: blueprintOf((ctx) => ({ amount: ctx.integer, card: ctx.string })),
	response: blueprintOf((ctx) => ({ id: ctx.string, amount: ctx.integer })),
	errors: [PaymentDeclined],
});
const Refund = contractOf({
	name: "Refund",
	route: { method: "post", path: "/refunds" },
	blueprint: blueprintOf((ctx) => ({ charge: ctx.string })),
	response: blueprintOf((ctx) => ({ refunded: ctx.boolean })),
});

class ChargeCard extends implementationOf(Charge, {
	dependencies: { logger: Logger },
	context: blueprintOf((ctx) => ({ requestId: ctx.optional.string })),
}) {
	override async execute() {
		this.dependencies.logger.info("charge", {
			requestId: this.context.requestId,
		});
		if (this.input.card === "declined") {
			// Raised below the use case, so the callee's trace has two frames.
			throw new PaymentDeclined({
				source: "gateway",
				cause: new CardBlocked({ source: "acquirer" }),
			});
		}
		if (this.input.card === "boom") throw new Error("gateway down");
		return { id: `ch_${this.input.amount}`, amount: this.input.amount };
	}
}
class RefundCharge extends implementationOf(Refund) {
	override async execute() {
		return { refunded: true };
	}
}

/** The payments application, served in process by the routes of its output. */
function paymentsServer(options: HttpOptions = {}) {
	const log = memoryLogProvider();
	const App = applicationOf({
		name: "payments",
		useCases: { Charge: ChargeCard, Refund: RefundCharge },
		commands: {
			Payments: commandOf({
				name: "Payments",
				useCases: { charge: ChargeCard, refund: RefundCharge },
			}),
		},
		log: { level: "debug", providers: [log] },
	});
	const output = outputOf({ name: "Api", commands: [App.commands.Payments] });
	const table = compileRoutes(
		output.operations,
		{
			requestId: true,
			context: { headers: { requestId: "x-request-id" } },
			...options,
		},
		{ output: { name: "Api", statuses: output.statuses } },
		{ source: "test" },
	);
	const requests: Request[] = [];
	const handler = {
		async fetch(request: Request): Promise<Response> {
			requests.push(request);
			const url = new URL(request.url);
			const route = table.routes.find(
				(each) =>
					each.method === request.method.toLowerCase() &&
					each.path === url.pathname,
			);
			const text = await request.text();
			const result = route
				? await route.handle({
						param: () => undefined,
						query: () => Object.fromEntries(url.searchParams),
						header: (name) => request.headers.get(name) ?? undefined,
						text: () => text,
					})
				: table.notFound();
			return new Response(result.body, {
				status: result.status,
				headers: result.headers,
			});
		},
	};
	return { handler, log, requests };
}

const Payments = remoteServiceOf(
	"payments",
	{ Charge, Refund },
	{
		transport: handlerTransport({
			fetch: () => {
				throw new Error("replaced in each test");
			},
		}),
	},
);

/** The caller: a shop whose checkout charges through the payments service. */
function shopOf(
	transport: Transport,
	options: Parameters<typeof remoteServiceOf>[2] = { transport },
) {
	const Remote = remoteServiceOf("payments", { Charge, Refund }, options);
	class Checkout extends useCaseOf({
		name: "Checkout",
		blueprint: blueprintOf((ctx) => ({
			amount: ctx.integer,
			card: ctx.string,
		})),
		response: blueprintOf((ctx) => ({ charge: ctx.string })),
		context: blueprintOf((ctx) => ({ requestId: ctx.optional.string })),
		dependencies: { payments: Remote },
	}) {
		override async execute({ payments = this.dependencies.payments } = {}) {
			const charge = await payments.Charge(this.input);
			return { charge: charge.id };
		}
	}
	const log = memoryLogProvider();
	const Shop = applicationOf({
		name: "shop",
		useCases: { Checkout },
		services: { payments: Remote.factory },
		log: { level: "debug", providers: [log] },
	});
	return { Remote, Checkout, Shop, log };
}

describe("remoteServiceOf", () => {
	test("is a service declaration of the typed client of the contracts (#314)", () => {
		expect(isService(Payments)).toBe(true);
		expect(Payments.name).toBe("payments");
		expect(Object.isFrozen(Payments)).toBe(true);
		expect(Payments.contracts).toEqual({ Charge, Refund });
		expect(typeof Payments.factory).toBe("function");
		expectTypeOf(Payments).toExtend<
			RemoteService<{ Charge: typeof Charge; Refund: typeof Refund }>
		>();
	});

	test("two applications: the caller's use case calls the callee through handlerTransport and gets a typed response (#314)", async () => {
		const server = paymentsServer();
		const { Shop } = shopOf(handlerTransport(server.handler));

		const result = await new Shop.useCases.Checkout(
			{ amount: 120, card: "4242" },
			{ context: {} },
		).execute();

		expect(result).toEqual({ charge: "ch_120" });
		expect(server.requests).toHaveLength(1);
		expect(new URL(server.requests[0]?.url as string).pathname).toBe(
			"/charges",
		);

		class Typed extends useCaseOf({
			name: "Typed",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			dependencies: { payments: Payments },
		}) {
			override async execute() {
				const charge = await this.dependencies.payments.Charge({
					amount: 1,
					card: "x",
				});
				expectTypeOf(charge).toEqualTypeOf<{ id: string; amount: number }>();
				// @ts-expect-error: the input of Charge has an amount
				await this.dependencies.payments.Charge({ card: "x" });
				// @ts-expect-error: the callee has no such contract
				this.dependencies.payments.Capture;
				return {};
			}
		}
		expect(Typed.dependencies.payments).toBe(Payments);
	});

	test("a declared error of the callee arrives as the same class, through layer Service, with a frame naming the remote call after the local ones (#314)", async () => {
		const server = paymentsServer();
		const { Shop } = shopOf(handlerTransport(server.handler));

		const error = await new Shop.useCases.Checkout(
			{ amount: 5, card: "declined" },
			{ context: {} },
		)
			.execute()
			.catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(PaymentDeclined);
		const exception = error as Exception;
		expect(exception.message).toBe("The card was declined.");
		expect(exception.passedThrough(ExceptionLayers.Service)).toBe(true);
		// From the outside in: the local frames, then the remote call.
		const frames = [...exception.trace].reverse();
		expect(frames.map(({ layer, source }) => `${layer} @ ${source}`)).toEqual([
			"use-case @ Checkout",
			"service @ payments.Charge",
		]);
		expect(frames.every(({ name }) => name === "PaymentDeclined")).toBe(true);
	});

	test("with the callee in debug, its trace text follows the remote frame, in order (#314)", async () => {
		const server = paymentsServer({ debug: true });
		const { Shop } = shopOf(handlerTransport(server.handler));

		const exception = (await new Shop.useCases.Checkout(
			{ amount: 5, card: "declined" },
			{ context: {} },
		)
			.execute()
			.catch((caught: unknown) => caught)) as Exception;

		expect(exception).toBeInstanceOf(PaymentDeclined);
		expect(exception.passedThrough(ExceptionLayers.Service)).toBe(true);
		const frames = [...exception.trace].reverse();
		expect(
			frames.map(({ name, layer, source }) => `${name} ${layer} @ ${source}`),
		).toEqual([
			"PaymentDeclined use-case @ Checkout",
			"PaymentDeclined service @ payments.Charge",
			// The callee's own trace, as its problem gave it.
			"PaymentDeclined command @ Payments.charge",
			"PaymentDeclined use-case @ Charge",
			"PaymentDeclined use-case @ gateway",
			"CardBlocked service @ acquirer",
		]);
		expect(exception.toString().split("\n")).toEqual([
			"PaymentDeclined [use-case @ Checkout]: The card was declined.",
			"  <- PaymentDeclined [service @ payments.Charge]: The card was declined.",
			"  <- (remote) PaymentDeclined [command @ Payments.charge]: The card was declined.",
			"  <- (remote) PaymentDeclined [use-case @ Charge]: The card was declined.",
			"  <- (remote) PaymentDeclined [use-case @ gateway]: The card was declined.",
			"  <- (remote) CardBlocked [service @ acquirer]: The card is blocked.",
		]);
	});

	test("an undeclared failure is one ContractCallFailed of layer Service, with its status (#314)", async () => {
		const server = paymentsServer();
		const { Shop } = shopOf(handlerTransport(server.handler));

		const exception = (await new Shop.useCases.Checkout(
			{ amount: 5, card: "boom" },
			{ context: {} },
		)
			.execute()
			.catch((caught: unknown) => caught)) as Exception<{ status?: number }>;

		expect(exception).toBeInstanceOf(ContractCallFailed);
		expect(exception.details.status).toBe(500);
		expect(exception.passedThrough(ExceptionLayers.Service)).toBe(true);
		expect(exception.passedThrough(ExceptionLayers.Interface)).toBe(false);
		expect(exception.trace.map(({ source }) => source)).toEqual([
			"payments.Charge",
			"Checkout",
		]);
	});

	test("a transport that fails is a ContractCallFailed of layer Service, with the error as its cause (#314)", async () => {
		const down = new TypeError("connection refused");
		const { Shop } = shopOf({
			send: async () => {
				throw down;
			},
		});

		const exception = (await new Shop.useCases.Checkout(
			{ amount: 5, card: "4242" },
			{ context: {} },
		)
			.execute()
			.catch((caught: unknown) => caught)) as Exception<{ status?: number }>;

		expect(exception).toBeInstanceOf(ContractCallFailed);
		expect(exception.details.status).toBeUndefined();
		const remote = exception.find(ContractCallFailed) as Exception;
		expect(remote.cause).toBe(exception.cause);
		const frame = exception.cause as Exception;
		expect(frame.layer).toBe(ExceptionLayers.Service);
		expect(frame.source).toBe("payments.Charge");
		expect(frame.cause).toBe(down);
	});

	test("the request id sent by the caller appears in the callee's log, and in the caller's (#314)", async () => {
		const server = paymentsServer();
		const { Shop, log } = shopOf(handlerTransport(server.handler));

		await new Shop.useCases.Checkout(
			{ amount: 7, card: "4242" },
			{ context: { requestId: "req-42" } },
		).execute();

		expect(server.requests[0]?.headers.get("x-request-id")).toBe("req-42");
		const charged = server.log.entries.find(
			(entry) => entry.event === "charge",
		);
		expect(charged?.fields).toEqual({ requestId: "req-42" });
		const called = log.entries.find(
			(entry) => entry.event === "remote-service",
		);
		expect(called?.fields).toMatchObject({
			service: "payments",
			call: "Charge",
			requestId: "req-42",
			outcome: "ok",
		});
	});

	test("without a request id in the context, one is made per call and shared by its remote calls (#314)", async () => {
		const server = paymentsServer();
		const { Remote } = shopOf(handlerTransport(server.handler));
		class Twice extends useCaseOf({
			name: "Twice",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			dependencies: { payments: Remote },
		}) {
			override async execute() {
				await this.dependencies.payments.Charge({ amount: 1, card: "a" });
				await this.dependencies.payments.Refund({ charge: "ch_1" });
				return {};
			}
		}
		const App = applicationOf({
			name: "twice",
			useCases: { Twice },
			services: { payments: Remote.factory },
		});
		await new App.useCases.Twice({}).execute();
		await new App.useCases.Twice({}).execute();

		const ids = server.requests.map((request) =>
			request.headers.get("x-request-id"),
		);
		expect(ids[0]).toMatch(/^[\x21-\x7e]{1,200}$/);
		expect(ids[1]).toBe(ids[0] as string);
		expect(ids[2]).not.toBe(ids[0] as string);
		expect(ids[3]).toBe(ids[2] as string);
	});

	test("requestId names the header, and false sends none (#314)", async () => {
		const server = paymentsServer({ requestId: "x-trace" });
		const named = shopOf(handlerTransport(server.handler), {
			transport: handlerTransport(server.handler),
			requestId: "x-trace",
		});
		await new named.Shop.useCases.Checkout(
			{ amount: 1, card: "a" },
			{ context: { requestId: "r-1" } },
		).execute();
		const none = shopOf(handlerTransport(server.handler), {
			transport: handlerTransport(server.handler),
			requestId: false,
		});
		await new none.Shop.useCases.Checkout(
			{ amount: 1, card: "a" },
			{ context: { requestId: "r-2" } },
		).execute();

		expect(server.requests[0]?.headers.get("x-trace")).toBe("r-1");
		expect(server.requests[1]?.headers.get("x-trace")).toBeNull();
		expect(server.requests[1]?.headers.get("x-request-id")).toBeNull();
	});

	test("describe() reports it as a service, and an application without it throws UnregisteredUseCaseDependency (#314)", () => {
		const { Checkout, Shop } = shopOf({ send: async () => new Response() });

		expect(Shop.describe().useCases.Checkout?.dependencies).toEqual({
			payments: { kind: "service", ref: "payments" },
		});
		expect(() =>
			applicationOf({ name: "bare", useCases: { Checkout } }),
		).toThrow(UnregisteredUseCaseDependency);
	});

	test("execute({ payments }) replaces it; without an application it is not bound (#314)", async () => {
		const { Checkout } = shopOf({
			send: async () => {
				throw new Error("not called");
			},
		});
		const fake = {
			Charge: async (input: { amount: number }) => ({
				id: `fake_${input.amount}`,
				amount: input.amount,
			}),
			Refund: async () => ({ refunded: true }),
		};

		expect(
			await new Checkout({ amount: 3, card: "x" }, { context: {} }).execute({
				payments: fake,
			}),
		).toEqual({ charge: "fake_3" });
		expect(
			await new Checkout({ amount: 3, card: "x" }, { context: {} })
				.execute()
				.catch((caught: unknown) => caught),
		).toBeInstanceOf(ServiceNotBound);
	});

	test("a transport given as a function of the scope is made per call, and when it throws the call fails (#314)", async () => {
		const server = paymentsServer();
		const Env = environmentOf(
			blueprintOf((ctx) => ({ PAYMENTS_URL: ctx.url })),
			{ source: () => ({ PAYMENTS_URL: "http://payments.local" }) },
		);
		const seen: string[] = [];
		const Remote = remoteServiceOf(
			"payments",
			{ Charge },
			{
				transport: (scope) => {
					const base = scope.environment(Env).PAYMENTS_URL;
					seen.push(base);
					return handlerTransport(server.handler, { baseUrl: base });
				},
			},
		);
		class Pay extends useCaseOf({
			name: "Pay",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf((ctx) => ({ id: ctx.string })),
			dependencies: { payments: Remote },
		}) {
			override async execute() {
				const { id } = await this.dependencies.payments.Charge({
					amount: 9,
					card: "a",
				});
				return { id };
			}
		}
		const App = applicationOf({
			name: "pay",
			environments: { Env },
			useCases: { Pay },
			services: { payments: Remote.factory },
		});
		expect(await new App.useCases.Pay({}).execute()).toEqual({ id: "ch_9" });
		expect(seen).toEqual(["http://payments.local"]);
		expect(server.requests[0]?.url).toBe("http://payments.local/charges");

		// A service factory that throws fails the call (docs/use-cases.md#services).
		const failing = new Error("no transport");
		const Broken = remoteServiceOf(
			"payments",
			{ Charge },
			{
				transport: () => {
					throw failing;
				},
			},
		);
		class Fails extends useCaseOf({
			name: "Fails",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			dependencies: { payments: Broken },
		}) {
			override async execute() {
				await this.dependencies.payments.Charge({ amount: 1, card: "a" });
				return {};
			}
		}
		const BrokenApp = applicationOf({
			name: "broken",
			useCases: { Fails },
			services: { payments: Broken.factory },
		});
		const error = (await new BrokenApp.useCases.Fails({})
			.execute()
			.catch((caught: unknown) => caught)) as Exception;
		expect(error).toBeInstanceOf(Exception);
		expect(error.cause).toBe(failing);
		expect(error.source).toBe("Fails");
	});

	test("an input the contract refuses fails before any request, as a ContractCallFailed of layer Service (#314)", async () => {
		const server = paymentsServer();
		const { Remote } = shopOf(handlerTransport(server.handler));
		const client = await Remote.factory({
			name: "payments",
			context: undefined,
			principal: undefined,
			native: undefined,
			logger: silent,
			environment: () => {
				throw new Error("no environment");
			},
		});

		const error = (await client
			.Charge({ amount: "many" as never, card: "a" })
			.catch((caught: unknown) => caught)) as Exception;

		expect(error).toBeInstanceOf(ContractCallFailed);
		expect(error.layer).toBe(ExceptionLayers.Service);
		expect(error.source).toBe("payments.Charge");
		expect((error.cause as Exception).name).toBe("InvalidBlueprintValue");
		expect(server.requests).toHaveLength(0);
	});

	test("the callee in debug changes neither the status, the problem nor the origin of the caller's error (#314)", async () => {
		const issues = [
			{ path: ["card"], code: "declined", message: "Declined by the bank." },
		];
		/** A callee answering Charge with a declared 400 that has issues. */
		const callee = (debug: boolean): Transport => ({
			send: async () =>
				new Response(
					JSON.stringify({
						type: "urn:afora:exception:PaymentDeclined",
						title: "PaymentDeclined",
						status: 400,
						detail: "The card was declined.",
						layer: "use-case",
						issues,
						...(debug
							? {
									trace:
										"PaymentDeclined [command @ Payments.charge]: The card was declined.\n  <- PaymentDeclined [use-case @ Charge]: The card was declined.",
								}
							: {}),
					}),
					{
						status: 400,
						headers: { "content-type": "application/problem+json" },
					},
				),
		});
		const operation = { errors: [PaymentDeclined] };
		const seen = await Promise.all(
			[false, true].map(async (debug) => {
				const { Shop } = shopOf(callee(debug));
				const error = (await new Shop.useCases.Checkout(
					{ amount: 5, card: "declined" },
					{ context: {} },
				)
					.execute()
					.catch((caught: unknown) => caught)) as Exception;
				const status = statusOf(error, operation);
				return {
					error,
					status,
					problem: problemOf(error, { status, operation }),
				};
			}),
		);
		const [plain, debugged] = seen as [
			(typeof seen)[number],
			(typeof seen)[number],
		];

		expect(plain.status).toBe(400);
		expect(debugged.status).toBe(400);
		expect(debugged.problem).toEqual(plain.problem);
		expect(plain.problem).toMatchObject({ layer: "service", issues });
		for (const { error } of seen) {
			expect(error.origin).toBeInstanceOf(PaymentDeclined);
			expect(error.origin.source).toBe("payments.Charge");
			expect(error.origin.layer).toBe(ExceptionLayers.Service);
		}
		// The callee's frames still follow the remote frame, in order.
		expect(
			[...debugged.error.trace].reverse().map(({ source }) => source),
		).toEqual(["Checkout", "payments.Charge", "Payments.charge", "Charge"]);
		expect(debugged.error.toString().split("\n")).toHaveLength(4);
		expect(
			[...plain.error.trace].reverse().map(({ source }) => source),
		).toEqual(["Checkout", "payments.Charge"]);
	});

	test("a response the contract refuses is a masked ContractCallFailed of layer Service, its cause the InvalidBlueprintValue (#314)", async () => {
		const { Shop } = shopOf({
			send: async () =>
				new Response(JSON.stringify({ id: 5, amount: "many" }), {
					status: 201,
					headers: { "content-type": "application/json" },
				}),
		});

		const error = (await new Shop.useCases.Checkout(
			{ amount: 5, card: "4242" },
			{ context: {} },
		)
			.execute()
			.catch((caught: unknown) => caught)) as Exception<{ status?: number }>;

		expect(error).toBeInstanceOf(ContractCallFailed);
		// Below the frame of Checkout, the frame of the remote call.
		const remote = error.cause as Exception<{ status?: number }>;
		expect(remote).toBeInstanceOf(ContractCallFailed);
		expect(remote.layer).toBe(ExceptionLayers.Service);
		expect(remote.details.status).toBe(201);
		expect((remote.cause as Exception).name).toBe("InvalidBlueprintValue");
		const status = statusOf(error, { errors: [] });
		expect(status).toBe(500);
		const problem = problemOf(error, { status, operation: { errors: [] } });
		expect(problem).toMatchObject({
			title: "ContractCallFailed",
			status: 500,
			detail: "Internal error.",
			layer: "service",
		});
		expect(problem).not.toHaveProperty("issues");
		expect(JSON.stringify(problem)).not.toContain("amount");
	});

	test("every remote call of one use case call shares one request id, across services (#314)", async () => {
		const server = paymentsServer();
		const transport = handlerTransport(server.handler);
		const Charges = remoteServiceOf("charges", { Charge }, { transport });
		const Refunds = remoteServiceOf("refunds", { Refund }, { transport });
		class Both extends useCaseOf({
			name: "Both",
			blueprint: blueprintOf(() => ({})),
			response: blueprintOf(() => ({})),
			dependencies: { charges: Charges, refunds: Refunds },
		}) {
			override async execute() {
				await this.dependencies.charges.Charge({ amount: 1, card: "a" });
				await this.dependencies.refunds.Refund({ charge: "ch_1" });
				return {};
			}
		}
		const App = applicationOf({
			name: "both",
			useCases: { Both },
			services: { charges: Charges.factory, refunds: Refunds.factory },
		});
		await new App.useCases.Both({}).execute();
		await new App.useCases.Both({}).execute();

		const ids = server.requests.map((request) =>
			request.headers.get("x-request-id"),
		);
		expect(ids).toHaveLength(4);
		expect(ids[1]).toBe(ids[0] as string);
		expect(ids[3]).toBe(ids[2] as string);
		expect(ids[2]).not.toBe(ids[0] as string);

		// A scope given by hand: its requestId is the one sent.
		const client = await Charges.factory({
			name: "charges",
			context: undefined,
			principal: undefined,
			native: undefined,
			requestId: "given-1",
			logger: silent,
			environment: () => {
				throw new Error("no environment");
			},
		});
		await client.Charge({ amount: 1, card: "a" });
		expect(server.requests[4]?.headers.get("x-request-id")).toBe("given-1");
	});

	test("a transport function that gives something other than a transport fails the call with InvalidClientDeclaration (#314)", async () => {
		const Odd = remoteServiceOf(
			"payments",
			{ Charge },
			{ transport: () => ({}) as never },
		);
		const error = (await Promise.resolve()
			.then(() =>
				Odd.factory({
					name: "payments",
					context: undefined,
					principal: undefined,
					native: undefined,
					logger: silent,
					environment: () => {
						throw new Error("no environment");
					},
				}),
			)
			.catch((caught: unknown) => caught)) as Exception<{ reason: string }>;

		expect(error).toBeInstanceOf(InvalidClientDeclaration);
		expect(error.details.reason).toContain('remoteServiceOf("payments")');
		expect(error.details.reason).toContain("it gave object");
	});

	test("a callee's trace is bounded, cleaned of line breaks and marked remote (#314)", async () => {
		/** A callee answering Charge with a declared problem and `trace`. */
		const tracing = (trace: string): Transport => ({
			send: async () =>
				new Response(
					JSON.stringify({
						type: "urn:afora:exception:PaymentDeclined",
						title: "PaymentDeclined",
						status: 422,
						detail: "The card was declined.",
						trace,
					}),
					{
						status: 422,
						headers: { "content-type": "application/problem+json" },
					},
				),
		});
		const raised = async (trace: string) => {
			const { Shop } = shopOf(tracing(trace));
			return (await new Shop.useCases.Checkout(
				{ amount: 5, card: "declined" },
				{ context: {} },
			)
				.execute()
				.catch((caught: unknown) => caught)) as Exception;
		};

		// 200,000 frames: at most 32 kept, then one that says the rest was cut.
		const many = Array.from(
			{ length: 200_000 },
			(_, index) => `Deep [use-case @ f${index}]: frame ${index}`,
		).join("\n  <- ");
		const flooded = await raised(many);
		const remote = flooded.trace.filter((frame) => frame.remote === true);
		expect(remote.length).toBeLessThanOrEqual(33);
		expect(remote[0]?.name).toBe("RemoteTrace");
		expect(remote[0]?.message).toContain("was cut");
		expect(flooded.toString().length).toBeLessThan(20_000);

		// One long message: cut to 1,000 characters.
		const long = await raised(`Deep [use-case @ f]: ${"x".repeat(50_000)}`);
		const message =
			long.trace.find((frame) => frame.remote && frame.name === "Deep")
				?.message ?? "";
		expect(message.length).toBeLessThanOrEqual(1_010);
		expect(message.endsWith("… (cut)")).toBe(true);

		// A message that prints what looks like a local error of its own.
		const spoofed = await raised(
			"Deep [use-case @ f]: oops\nAdminDeleted [use-case @ Admin]: fake\r\nmore\u2028end",
		);
		const lines = spoofed.toString().split("\n");
		expect(lines).toHaveLength(3);
		expect(lines[2]).toStartWith("  <- (remote) Deep [use-case @ f]: oops ");
		expect(spoofed.toString()).not.toMatch(/\nAdminDeleted/);

		// Remote frames are marked in trace and toJSON; local ones are not.
		const json = spoofed.toJSON();
		expect(json.trace.map((frame) => frame.remote ?? false)).toEqual([
			true,
			false,
			false,
		]);
		expect(Object.hasOwn(json.trace[1] as object, "remote")).toBe(false);
	});

	test("an exception without a remote cause prints and serializes as before (#314)", () => {
		const inner = new PaymentDeclined({ source: "gateway" });
		const outer = inner.propagate({
			layer: ExceptionLayers.UseCase,
			source: "Checkout",
		});
		expect(outer.toString()).toBe(
			"PaymentDeclined [use-case @ Checkout]: The card was declined.\n  <- PaymentDeclined [use-case @ gateway]: The card was declined.",
		);
		expect(outer.trace).toEqual([
			{
				layer: ExceptionLayers.UseCase,
				name: "PaymentDeclined",
				source: "gateway",
				message: "The card was declined.",
				details: undefined,
			},
			{
				layer: ExceptionLayers.UseCase,
				name: "PaymentDeclined",
				source: "Checkout",
				message: "The card was declined.",
				details: undefined,
			},
		]);
		expect(outer.trace.every((frame) => !Object.hasOwn(frame, "remote"))).toBe(
			true,
		);
	});

	test("an invalid requestId in a scope made by hand is replaced by a fresh one (#314)", async () => {
		const server = paymentsServer();
		const seen: (string | undefined)[] = [];
		const Remote = remoteServiceOf(
			"payments",
			{ Charge },
			{
				transport: {
					send: (request) => {
						seen.push(request.headers["x-request-id"]);
						return handlerTransport(server.handler).send(request);
					},
				},
			},
		);
		const client = await Remote.factory({
			name: "payments",
			context: undefined,
			principal: undefined,
			native: undefined,
			requestId: "evil\r\nx-admin: 1",
			logger: silent,
			environment: () => {
				throw new Error("no environment");
			},
		});
		await client.Charge({ amount: 1, card: "a" });

		expect(seen[0]).not.toContain("evil");
		expect(seen[0]).toMatch(/^[\x21-\x7e]{1,200}$/);
	});

	test("refuses what it cannot call (#314)", () => {
		const transport: Transport = { send: async () => new Response() };
		expect(() =>
			remoteServiceOf("not a name", { Charge }, { transport }),
		).toThrow(InvalidUseCaseDeclaration);
		expect(() =>
			remoteServiceOf("payments", { Charge: {} as never }, { transport }),
		).toThrow(InvalidClientDeclaration);
		expect(() =>
			remoteServiceOf("payments", { Charge }, { transport: {} as never }),
		).toThrow(InvalidClientDeclaration);
		expect(() =>
			remoteServiceOf(
				"payments",
				{ Charge },
				{
					transport,
					requestId: "not a header" as never,
				},
			),
		).toThrow(InvalidClientDeclaration);
	});
});

const silent: ILogger = {
	debug: () => {},
	info: () => {},
	warn: () => {},
	error: () => {},
};
