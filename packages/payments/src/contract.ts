import {
	Exception,
	InvalidWebhookSignature,
	type ServiceFactory,
	type ServiceScope,
} from "@afora/core";
import { type ContractRunner, serviceContract } from "@afora/core/testing";
import {
	InvalidPaymentRequest,
	PaymentCapabilityMissing,
	PaymentCustomerNotFound,
	PaymentMethodNotSupported,
	PaymentNotFound,
} from "./exceptions";
import type {
	Payment,
	PaymentCapability,
	PaymentEvent,
	PaymentGateway,
	PaymentIntent,
	PaymentWebhookRequest,
	SubscriptionCheckout,
} from "./types";

/** What the kit asks the webhook settings to sign. */
export interface PaymentWebhookInput {
	/** The event to carry, in the gateway's own wire format. */
	readonly event: PaymentEvent;
	/** Seconds since the epoch the request is signed at. */
	readonly timestamp: number;
	/** `false`: signed with a secret the gateway does not hold. */
	readonly valid: boolean;
}

/** The issue each capability after the first five came with, for the names of the cases. */
const ISSUES: Readonly<Partial<Record<PaymentCapability, number>>> = {
	findSubscription: 559,
	subscriptionCheckout: 557,
	customerPortal: 558,
	changeSubscription: 658,
};

/** What {@link paymentGatewayContract} takes besides the runner. */
export interface PaymentGatewayContractSettings<
	Gateway extends PaymentGateway = PaymentGateway,
> {
	/** Names the suite: `payment gateway contract (<name>)`. */
	readonly name?: string;
	/** The name of the service catalog entry, when `create` is made by `serviceFactoryOf`. */
	readonly use?: string;
	/** Makes a new gateway, as an application would bind it. */
	readonly create: ServiceFactory<Gateway>;
	/**
	 * Makes a payment paid in the test environment, as its payer would (or
	 * authorized, for a card charged with `capture: "manual"`). Without it,
	 * the cases that need a settled payment are not run.
	 */
	settle?(gateway: Gateway, payment: Payment): unknown;
	/** Required when the gateway declares `verifyWebhook`: signs a request as the provider would. */
	readonly webhook?: {
		request(
			gateway: Gateway,
			input: PaymentWebhookInput,
		): PaymentWebhookRequest | Promise<PaymentWebhookRequest>;
		/** Whether the signature covers a timestamp, so a stale one is refused; `true` by default. */
		readonly timestamped?: boolean;
	};
	/** The intent of each method that is not built in (the kit knows `card` and `pix`). */
	readonly intents?: Readonly<Record<string, PaymentIntent>>;
	/**
	 * For a method with a capture step that is not built in: the intent
	 * whose payment `settle` makes `authorized` (the kit knows `card`, with
	 * `capture: "manual"`). The intent of `intents` by default.
	 */
	readonly authorize?: Readonly<Record<string, PaymentIntent>>;
	/**
	 * The plan and customer of the subscription cases (ids at the gateway).
	 * Without them, `subscribe` and `cancel` are not exercised.
	 */
	readonly subscription?: {
		readonly plan: string;
		readonly customer: string;
		/** Another plan, for `changeSubscription`; `plan` with `_changed` after it unless given. */
		readonly changedPlan?: string;
	};
	/**
	 * Completes a `subscriptionCheckout` in the test environment, as someone
	 * who subscribes would, and gives the id of the subscription. With it, the
	 * kit checks that the subscription keeps the plan and the `reference`.
	 */
	completeCheckout?(
		gateway: Gateway,
		checkout: SubscriptionCheckout,
	): string | Promise<string>;
	/**
	 * Declared capabilities the kit does not exercise, for a test account
	 * where no payer settles a payment (a live sandbox). Without this, a
	 * gateway that declares `capture` or `refund` needs `settle`, and one
	 * that declares `subscribe`, `subscriptionCheckout` or `customerPortal`
	 * needs `subscription`.
	 */
	readonly unexercised?: readonly PaymentCapability[];
	/** An id the gateway has no payment for; 30 letters and digits by default. */
	readonly unknownId?: string;
}

const BRL = (amount: number) => ({ amount, currency: "BRL" });

const BUILT_IN: Readonly<Record<string, PaymentIntent>> = {
	card: {
		method: "card",
		amount: BRL(1990),
		reference: "kit-order-card",
		description: "Contract kit",
		input: { returnUrl: "https://shop.example/return" },
	},
	pix: {
		method: "pix",
		amount: BRL(1990),
		reference: "kit-order-pix",
		description: "Contract kit",
		input: {},
	},
};

/** A failure of the kit, with a message that says what to do. */
class PaymentContractFailure extends Error {
	override readonly name = "PaymentContractFailure";
}

const fail = (where: string, message: string): never => {
	throw new PaymentContractFailure(`"${where}": ${message}`);
};

const nameOf = (error: unknown) =>
	error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/** Awaits `run` and checks it throws an instance of `type`. */
async function throwsOf(
	expect: ContractRunner["expect"],
	where: string,
	type: abstract new (...args: never[]) => unknown,
	run: () => unknown,
): Promise<void> {
	try {
		await run();
	} catch (error) {
		// Told to the runner, so that a case of refusals alone counts as one that asserted.
		if (error instanceof type) return void expect(true).toBe(true);
		fail(where, `threw ${nameOf(error)}, not ${type.name}.`);
	}
	fail(where, `did not throw ${type.name}.`);
}

/** A scope for the cases the kit runs outside `serviceContract`. */
const scopeOf = (): ServiceScope => ({
	name: "payments",
	context: undefined,
	principal: undefined,
	native: undefined,
	logger: {
		debug() {},
		info() {},
		warn() {},
		error() {},
		child() {
			return this;
		},
	} as unknown as ServiceScope["logger"],
	environment: () => {
		throw new PaymentContractFailure("The kit gives no environment.");
	},
});

/**
 * The contract test kit of a payment gateway, built on `serviceContract` of
 * `@afora/core/testing`, so the shared service checks run too (a new value
 * per call, nothing leaks, errors of the layer `service`). It tests only
 * what the gateway declares: each method it takes is charged and found, and
 * each capability it declares is exercised, its effect read back through
 * `find`; each it does not declare must throw `PaymentCapabilityMissing`.
 * A gateway that declares `findSubscription`, `subscribe` and
 * `verifyWebhook` must also give the events of a subscription, and end in the
 * right state when they arrive twice or out of order.
 * `capture` and `refund` are checked per method (`has(capability, method)`),
 * so a router is held to the gateway of each route. The refusals every gateway shares (a
 * refund above what was captured or in another currency, Pix in a currency
 * other than BRL, a method it does not take) are checked for each. Webhook
 * signatures (bad, stale, a changed body) are checked in a group of their
 * own, since `InvalidWebhookSignature` is of the layer `output`.
 *
 * `factory` is the factory alone, or the settings with `settle`, `webhook`
 * and the rest.
 */
export function paymentGatewayContract<Gateway extends PaymentGateway>(
	runner: ContractRunner,
	factory: ServiceFactory<Gateway> | PaymentGatewayContractSettings<Gateway>,
): void {
	const settings: PaymentGatewayContractSettings<Gateway> =
		typeof factory === "function" ? { create: factory } : factory;
	const { describe, it, expect } = runner;
	const unknownId = settings.unknownId ?? "kitunknownpayment0000000000000";

	const intentOf = (where: string, method: string): PaymentIntent =>
		settings.intents?.[method] ??
		BUILT_IN[method] ??
		fail(
			where,
			`give settings.intents["${method}"]: the kit knows card and pix only.`,
		);

	/** A payment as if settled, for the cases that only need the shape. */
	const settledCopy = (payment: Payment): Payment => ({
		...payment,
		status: "paid",
		captured: payment.amount,
		...(payment.method === "pix"
			? { endToEndId: "E00000000202612101200abcdefghijk" }
			: {}),
	});

	const probe = async (): Promise<Gateway> => settings.create(scopeOf());
	const skipped = new Set(settings.unexercised ?? []);

	type Case = {
		readonly name: string;
		run(gateway: Gateway, expect: ContractRunner["expect"]): unknown;
	};

	/** The cases, from a gateway made once to read what it declares. */
	const casesOf = (gateway: Gateway): Case[] => {
		const cases: Case[] = [];
		const { settle } = settings;
		/** Charges `method` and settles it, as its payer would; gives it as found. */
		const settled = async (
			service: Gateway,
			where: string,
			intent: PaymentIntent,
			status: Payment["status"],
		): Promise<Payment> => {
			const charge = await service.charge(intent as never);
			await (settle as NonNullable<typeof settle>)(service, charge);
			const found = await service.find(charge.id);
			if (found.status !== status) {
				fail(where, `a settled payment is ${found.status}, not ${status}.`);
			}
			return found;
		};
		/** A declared capability the kit cannot exercise without `settle` fails the suite, unless named in `unexercised`. */
		const exercised = (capability: string, method: string): boolean => {
			if (skipped.has(capability as never)) return false;
			if (settle === undefined) {
				fail(
					`${capability} (${method})`,
					`the gateway declares ${capability}: give settings.settle, so the kit exercises it, or name it in settings.unexercised.`,
				);
			}
			return true;
		};

		for (const method of gateway.methods) {
			cases.push({
				name: `charge (${method}) gives the payment and the instructions of ${method} (#316)`,
				async run(service, expect) {
					const where = `charge (${method})`;
					const intent = intentOf(where, method);
					const charge = await service.charge(intent as never);
					expect(charge.method).toBe(method);
					expect(charge.amount).toEqual(intent.amount);
					const own = service.methodOf(method);
					if (own === undefined)
						fail(where, "methodOf gives nothing for a declared method.");
					const parsed = own?.instructions.safeParse(charge.instructions);
					if (parsed?.issues)
						fail(
							where,
							"the instructions do not parse with the method's blueprint.",
						);
					if (!["pending", "authorized", "paid"].includes(charge.status)) {
						fail(where, `a new charge is ${charge.status}.`);
					}
				},
			});
			cases.push({
				name: `find (${method}) gives the payment charged (#316)`,
				async run(service, expect) {
					const intent = intentOf("find", method);
					const charge = await service.charge(intent as never);
					const found = await service.find(charge.id);
					expect(found.id).toBe(charge.id);
					expect(found.method).toBe(method);
					expect(found.amount).toEqual(intent.amount);
					expect(found.status).toBe(charge.status);
				},
			});
			cases.push({
				name: `find (${method}) gives the payment of the id asked for, not another (#316)`,
				async run(service, expect) {
					const intent = intentOf("find by id", method);
					const first = await service.charge(intent as never);
					const second = await service.charge(intent as never);
					if (first.id === second.id) {
						fail("find by id", "two charges gave the same id.");
					}
					expect((await service.find(first.id)).id).toBe(first.id);
					expect((await service.find(second.id)).id).toBe(second.id);
				},
			});

			// refund, per method: a router answers for the route of the method.
			if (!gateway.has("refund", method)) {
				cases.push({
					name: `refund (${method}), which it does not declare, throws PaymentCapabilityMissing (#316)`,
					async run(service, expect) {
						const charge = await service.charge(
							intentOf("refund", method) as never,
						);
						await throwsOf(
							expect,
							`refund (${method}) without the capability`,
							PaymentCapabilityMissing,
							() => service.refund(settledCopy(charge)),
						);
					},
				});
			} else if (exercised("refund", method)) {
				cases.push({
					name: `a refund above what was captured is refused (${method}) (#316)`,
					async run(service, expect) {
						const where = `a refund above what was captured (${method})`;
						const paid = await settled(
							service,
							where,
							intentOf(where, method),
							"paid",
						);
						await throwsOf(expect, where, InvalidPaymentRequest, () =>
							service.refund(paid, {
								amount: { ...paid.captured, amount: paid.captured.amount + 1 },
							}),
						);
						const after = await service.find(paid.id);
						expect(after.refunded.amount).toBe(0);
					},
				});
				cases.push({
					name: `a refund in another currency is refused (${method}) (#316)`,
					async run(service, expect) {
						const where = `a refund in another currency (${method})`;
						const paid = await settled(
							service,
							where,
							intentOf(where, method),
							"paid",
						);
						await throwsOf(expect, where, InvalidPaymentRequest, () =>
							service.refund(paid, {
								amount: {
									amount: 1,
									currency: paid.captured.currency === "USD" ? "EUR" : "USD",
								},
							}),
						);
						const after = await service.find(paid.id);
						expect(after.refunded.amount).toBe(0);
					},
				});
				cases.push({
					name: `a partial refund of a paid payment is kept (${method}) (#316)`,
					async run(service, expect) {
						const where = `a partial refund (${method})`;
						const paid = await settled(
							service,
							where,
							intentOf(where, method),
							"paid",
						);
						const amount = { ...paid.captured, amount: 100 };
						const refund = await service.refund(paid, { amount });
						expect(refund.amount).toEqual(amount);
						expect(refund.paymentId).toBe(paid.id);
						expect(refund.method).toBe(method);
						const after = await service.find(paid.id);
						expect(after.refunded).toEqual(amount);
						expect(after.captured).toEqual(paid.captured);
						expect(after.status).toBe("paid");
					},
				});
				cases.push({
					name: `two whole refunds at once refund the captured amount once (${method}) (#316)`,
					async run(service, expect) {
						const where = `two refunds at once (${method})`;
						const paid = await settled(
							service,
							where,
							intentOf(where, method),
							"paid",
						);
						const results = await Promise.allSettled([
							service.refund(paid),
							service.refund(paid),
						]);
						const done = results.filter((each) => each.status === "fulfilled");
						if (done.length !== 1) {
							fail(where, `${done.length} of the two refunds were made.`);
						}
						const after = await service.find(paid.id);
						expect(after.refunded).toEqual(paid.captured);
					},
				});
				cases.push({
					name: `a whole refund makes the payment refunded, and a stale copy refunds nothing more (${method}) (#316)`,
					async run(service, expect) {
						const where = `a whole refund (${method})`;
						const paid = await settled(
							service,
							where,
							intentOf(where, method),
							"paid",
						);
						const refund = await service.refund(paid);
						expect(refund.amount).toEqual(paid.captured);
						const after = await service.find(paid.id);
						expect(after.refunded).toEqual(paid.captured);
						expect(after.status).toBe("refunded");
						// The same object again: it is stale, and the payment holds nothing to refund.
						await throwsOf(
							expect,
							`a second refund of a stale copy (${method})`,
							InvalidPaymentRequest,
							() => service.refund(paid),
						);
						const last = await service.find(paid.id);
						expect(last.refunded).toEqual(paid.captured);
					},
				});
			}

			// capture, per method: `has` follows the method's own rules (Pix has no capture).
			if (!gateway.has("capture", method)) {
				cases.push({
					name: `capture (${method}) throws PaymentCapabilityMissing (#316)`,
					async run(service, expect) {
						const charge = await service.charge(
							intentOf("capture", method) as never,
						);
						await throwsOf(
							expect,
							`capture (${method}) without the capability`,
							PaymentCapabilityMissing,
							() => service.capture({ ...charge, status: "authorized" }),
						);
					},
				});
			} else if (exercised("capture", method)) {
				/** A payment of `method` settled as authorized, not captured yet. */
				const authorizedOf = (service: Gateway, where: string) => {
					const base = settings.authorize?.[method] ?? intentOf(where, method);
					return settled(
						service,
						where,
						method === "card" && settings.authorize?.[method] === undefined
							? {
									...base,
									input: { ...(base.input as object), capture: "manual" },
								}
							: base,
						"authorized",
					);
				};
				cases.push({
					name: `part of an authorized payment is captured (${method}) (#316)`,
					async run(service, expect) {
						const where = `a partial capture (${method})`;
						const authorized = await authorizedOf(service, where);
						const part = {
							...authorized.amount,
							amount: Math.max(1, Math.floor(authorized.amount.amount / 2)),
						};
						const captured = await service.capture(authorized, {
							amount: part,
						});
						expect(captured.captured).toEqual(part);
						const after = await service.find(authorized.id);
						expect(after.status).toBe("paid");
						expect(after.captured).toEqual(part);
					},
				});
				cases.push({
					name: `an authorized payment is captured once, and not above what was authorized (${method}) (#316)`,
					async run(service, expect) {
						const where = `capture (${method})`;
						const authorized = await authorizedOf(service, where);
						await throwsOf(
							expect,
							"a capture above what was authorized",
							InvalidPaymentRequest,
							() =>
								service.capture(authorized, {
									amount: {
										...authorized.amount,
										amount: authorized.amount.amount + 1,
									},
								}),
						);
						const captured = await service.capture(authorized);
						expect(captured.status).toBe("paid");
						expect(captured.captured).toEqual(authorized.amount);
						const after = await service.find(authorized.id);
						expect(after.status).toBe("paid");
						expect(after.captured).toEqual(authorized.amount);
						// The same object again: it is stale, the payment is no longer authorized.
						await throwsOf(
							expect,
							"a second capture of a stale copy",
							InvalidPaymentRequest,
							() => service.capture(authorized),
						);
					},
				});
			}
		}
		cases.push({
			name: "find of an unknown payment throws PaymentNotFound (#316)",
			run: (service, expect) =>
				throwsOf(expect, "find of an unknown payment", PaymentNotFound, () =>
					service.find(unknownId),
				),
		});
		cases.push({
			name: "a charge of a method it does not take throws PaymentMethodNotSupported (#316)",
			run: (service, expect) =>
				throwsOf(
					expect,
					"a method it does not take",
					PaymentMethodNotSupported,
					() =>
						service.charge({
							method: "kit-unknown",
							amount: BRL(100),
						} as never),
				),
		});
		cases.push({
			name: "an amount that is not a positive integer is refused (#316)",
			async run(service, expect) {
				const method = service.methods[0] as string;
				const intent = intentOf("amount", method);
				for (const amount of [0, -1, 1.5]) {
					await throwsOf(
						expect,
						`an amount of ${amount}`,
						InvalidPaymentRequest,
						() =>
							service.charge({
								...intent,
								amount: { ...intent.amount, amount },
							} as never),
					);
				}
			},
		});
		if (gateway.supports("pix")) {
			cases.push({
				name: "Pix in a currency other than BRL is refused (#316)",
				run: (service, expect) =>
					throwsOf(expect, "Pix in USD", InvalidPaymentRequest, () =>
						service.charge({
							...intentOf("pix", "pix"),
							amount: { amount: 1990, currency: "USD" },
						} as never),
					),
			});
		}
		// The capabilities of the whole gateway.
		for (const capability of [
			"subscribe",
			"cancel",
			"findSubscription",
			"subscriptionCheckout",
			"customerPortal",
			"changeSubscription",
			"verifyWebhook",
		] as const) {
			if (gateway.has(capability)) continue;
			cases.push({
				name: `${capability}, which it does not declare, throws PaymentCapabilityMissing (#${ISSUES[capability] ?? 316})`,
				run: (service, expect) =>
					throwsOf(
						expect,
						`${capability} without the capability`,
						PaymentCapabilityMissing,
						{
							subscribe: () => service.subscribe("plan", "customer"),
							cancel: () => service.cancel("subscription"),
							findSubscription: () => service.findSubscription("subscription"),
							subscriptionCheckout: () =>
								service.subscriptionCheckout({
									plan: "plan",
									reference: "account",
									returnUrl: "https://shop.example/return",
								}),
							customerPortal: () =>
								service.customerPortal({
									customer: "customer",
									returnUrl: "https://shop.example/account",
								}),
							changeSubscription: () =>
								service.changeSubscription("subscription", "plan"),
							verifyWebhook: () =>
								service.verifyWebhook({
									header: () => undefined,
									body: new Uint8Array(),
								}),
						}[capability],
					),
			});
		}
		const { subscription: plan } = settings;
		if (gateway.has("subscribe") && !skipped.has("subscribe")) {
			if (plan === undefined) {
				fail(
					"subscribe",
					"the gateway declares subscribe: give settings.subscription, or name subscribe in settings.unexercised.",
				);
			}
			cases.push({
				name: "subscribe, then cancel (#316)",
				async run(service, expect) {
					const { plan: id, customer } = plan as NonNullable<typeof plan>;
					const subscription = await service.subscribe(id, customer);
					expect(subscription.plan).toBe(id);
					expect(subscription.customer).toBe(customer);
					expect(["active", "incomplete"].includes(subscription.status)).toBe(
						true,
					);
					const cancelled = await service.cancel(subscription.id);
					expect(cancelled.id).toBe(subscription.id);
					expect(cancelled.plan).toBe(id);
					expect(cancelled.status).toBe("cancelled");
				},
			});
		}
		if (
			gateway.has("subscriptionCheckout") &&
			!skipped.has("subscriptionCheckout")
		) {
			if (plan === undefined) {
				fail(
					"subscriptionCheckout",
					"the gateway declares subscriptionCheckout: give settings.subscription, or name subscriptionCheckout in settings.unexercised.",
				);
			}
			const { plan: planId, customer } = plan as NonNullable<typeof plan>;
			const request = {
				plan: planId,
				reference: "kit-account",
				returnUrl: "https://shop.example/return",
			};
			cases.push({
				name: "subscriptionCheckout gives a page of its own, for a new customer and for a known one (#557)",
				async run(service, expect) {
					const where = "subscriptionCheckout";
					const first = await service.subscriptionCheckout(request);
					const second = await service.subscriptionCheckout({
						...request,
						customer,
						cancelUrl: "https://shop.example/plans",
						quantity: 2,
					});
					for (const { id, redirectUrl } of [first, second]) {
						expect(typeof id).toBe("string");
						if (!/^https?:/.test(redirectUrl)) {
							fail(where, "the redirectUrl is not a page.");
						}
					}
					if (first.id === second.id) {
						fail(where, "two checkouts gave the same id.");
					}
				},
			});
			cases.push({
				name: "a subscriptionCheckout with a field that is not valid is refused (#557)",
				async run(service, expect) {
					for (const wrong of [
						{ plan: "" },
						{ reference: "" },
						{ customer: "" },
						{ returnUrl: "/return" },
						{ cancelUrl: "javascript:void(0)" },
						{ quantity: 0 },
						{ quantity: 1.5 },
					]) {
						await throwsOf(
							expect,
							`subscriptionCheckout with ${JSON.stringify(wrong)}`,
							InvalidPaymentRequest,
							() => service.subscriptionCheckout({ ...request, ...wrong }),
						);
					}
				},
			});
			const { completeCheckout } = settings;
			if (completeCheckout !== undefined && gateway.has("findSubscription")) {
				cases.push({
					name: "a completed subscriptionCheckout gives a subscription with its plan and reference (#557)",
					async run(service, expect) {
						const checkout = await service.subscriptionCheckout({
							...request,
							customer,
						});
						const found = await service.findSubscription(
							await completeCheckout(service, checkout),
						);
						expect(found.plan).toBe(planId);
						expect(found.customer).toBe(customer);
						expect(found.reference).toBe(request.reference);
						expect(found.status).toBe("active");
					},
				});
			}
		}
		if (gateway.has("customerPortal") && !skipped.has("customerPortal")) {
			if (plan === undefined) {
				fail(
					"customerPortal",
					"the gateway declares customerPortal: give settings.subscription, or name customerPortal in settings.unexercised.",
				);
			}
			const { plan: planId, customer } = plan as NonNullable<typeof plan>;
			const returnUrl = "https://shop.example/account";
			cases.push({
				name: "customerPortal gives a link for a customer the gateway knows (#558)",
				async run(service, expect) {
					const where = "customerPortal";
					// A customer with a subscription is one the gateway knows.
					if (service.has("subscribe") && !skipped.has("subscribe")) {
						await service.subscribe(planId, customer);
					}
					const portal = await service.customerPortal({ customer, returnUrl });
					if (!/^https?:/.test(portal.redirectUrl)) {
						fail(where, "the redirectUrl is not a page.");
					}
					expect(/^https?:/.test(portal.redirectUrl)).toBe(true);
					if (
						portal.expiresAt !== undefined &&
						portal.expiresAt.getTime() <= Date.now()
					) {
						fail(where, "the link has already expired.");
					}
				},
			});
			cases.push({
				name: "customerPortal of an unknown customer throws PaymentCustomerNotFound (#558)",
				run: (service, expect) =>
					throwsOf(
						expect,
						"customerPortal of an unknown customer",
						PaymentCustomerNotFound,
						() => service.customerPortal({ customer: unknownId, returnUrl }),
					),
			});
			cases.push({
				name: "a customerPortal whose returnUrl is not an absolute https: URL is refused (#558)",
				async run(service, expect) {
					for (const wrong of [
						"",
						"/account",
						"//shop.example/account",
						"http://shop.example/account",
						"javascript:void(0)",
					]) {
						await throwsOf(
							expect,
							`customerPortal with the returnUrl "${wrong}"`,
							InvalidPaymentRequest,
							() => service.customerPortal({ customer, returnUrl: wrong }),
						);
					}
				},
			});
		}
		if (
			gateway.has("changeSubscription") &&
			!skipped.has("changeSubscription")
		) {
			cases.push({
				name: "changeSubscription of an unknown subscription throws PaymentNotFound (#658)",
				run: (service, expect) =>
					throwsOf(
						expect,
						"changeSubscription of an unknown subscription",
						PaymentNotFound,
						() => service.changeSubscription(unknownId, "plan"),
					),
			});
			if (plan !== undefined && gateway.has("subscribe")) {
				cases.push({
					name: "changeSubscription moves the subscription to the plan, and keeps the rest (#658)",
					async run(service, expect) {
						const { plan: id, customer } = plan;
						const { changedPlan = `${id}_changed` } = plan;
						const subscription = await service.subscribe(id, customer);
						const changed = await service.changeSubscription(
							subscription.id,
							changedPlan,
						);
						expect(changed.id).toBe(subscription.id);
						expect(changed.plan).toBe(changedPlan);
						expect(changed.customer).toBe(customer);
						if (gateway.has("findSubscription")) {
							const found = await service.findSubscription(subscription.id);
							expect(found.plan).toBe(changedPlan);
						}
					},
				});
			}
		}
		if (gateway.has("findSubscription") && !skipped.has("findSubscription")) {
			cases.push({
				name: "findSubscription of an unknown subscription throws PaymentNotFound (#559)",
				run: (service, expect) =>
					throwsOf(
						expect,
						"findSubscription of an unknown subscription",
						PaymentNotFound,
						() => service.findSubscription(unknownId),
					),
			});
		}
		if (
			gateway.has("findSubscription") &&
			!skipped.has("findSubscription") &&
			gateway.has("subscribe") &&
			!skipped.has("subscribe")
		) {
			const { plan: planId, customer } = plan as NonNullable<typeof plan>;
			cases.push({
				name: "findSubscription gives the subscription of the id asked for, and its cancellation (#559)",
				async run(service, expect) {
					const first = await service.subscribe(planId, customer);
					const second = await service.subscribe(planId, customer);
					await service.cancel(second.id);
					const found = await service.findSubscription(first.id);
					expect(found.id).toBe(first.id);
					expect(found.plan).toBe(planId);
					expect(found.customer).toBe(customer);
					expect(found.status).toBe(first.status);
					const cancelled = await service.findSubscription(second.id);
					expect(cancelled.id).toBe(second.id);
					expect(cancelled.status).toBe("cancelled");
				},
			});
			if (gateway.has("verifyWebhook") && !skipped.has("verifyWebhook")) {
				/** Signs `event` as the provider would, and gives what `verifyWebhook` reads of it. */
				const delivered = async (
					service: Gateway,
					where: string,
					event: PaymentEvent,
				): Promise<PaymentEvent> => {
					const webhook =
						settings.webhook ??
						fail(
							where,
							"the gateway declares verifyWebhook: give settings.webhook.",
						);
					const events = await service.verifyWebhook(
						await webhook.request(service, {
							event,
							timestamp: Math.floor(Date.now() / 1000),
							valid: true,
						}),
					);
					return (
						events.find((each) => each.type === event.type) ??
						fail(where, `no ${event.type} event.`)
					);
				};
				/** The id of the subscription an event tells of. */
				const subscriptionIdOf = (
					where: string,
					event: PaymentEvent,
				): string =>
					"subscription" in event
						? event.subscription.id
						: "subscriptionId" in event
							? event.subscriptionId
							: fail(where, `${event.type} names no subscription.`);
				for (const type of [
					"subscription.started",
					"subscription.updated",
					"subscription.payment_failed",
				] as const) {
					cases.push({
						name: `a webhook of ${type} gives the subscription (#559)`,
						async run(service, expect) {
							const where = `a webhook of ${type}`;
							const subscription = await service.subscribe(planId, customer);
							const event = await delivered(service, where, {
								type,
								id: "evtkit0000000000000000000000003",
								method: service.methods[0] as string,
								subscription,
							});
							expect(subscriptionIdOf(where, event)).toBe(subscription.id);
							expect(service.methods.includes(event.method)).toBe(true);
							if ("subscription" in event) {
								expect(event.subscription.plan).toBe(planId);
								expect(event.subscription.customer).toBe(customer);
							}
						},
					});
				}
				cases.push({
					name: "an event delivered twice, and two delivered out of order, end in the right state through findSubscription (#559)",
					async run(service, expect) {
						const where = "events twice and out of order";
						const method = service.methods[0] as string;
						const subscription = await service.subscribe(planId, customer);
						const updated: PaymentEvent = {
							type: "subscription.updated",
							id: "evtkit0000000000000000000000004",
							method,
							subscription,
						};
						const cancelled: PaymentEvent = {
							type: "subscription.cancelled",
							id: "evtkit0000000000000000000000005",
							method,
							subscriptionId: subscription.id,
						};
						const copies = new Map<string, string>();
						const receive = async (event: PaymentEvent) => {
							const given = await delivered(service, where, event);
							const id = subscriptionIdOf(where, given);
							copies.set(id, (await service.findSubscription(id)).status);
							return given.id;
						};
						const first = await receive(updated);
						expect(await receive(updated)).toBe(first);
						expect([...copies]).toEqual([
							[subscription.id, subscription.status],
						]);
						// Cancelled, and the older event arrives after the newer one.
						await service.cancel(subscription.id);
						await receive(cancelled);
						await receive(updated);
						expect([...copies]).toEqual([[subscription.id, "cancelled"]]);
					},
				});
			}
		}
		if (gateway.has("verifyWebhook")) {
			cases.push({
				name: "a webhook with a good signature gives its event, with the method (#316)",
				async run(service, expect) {
					const where = "a webhook with a good signature";
					const webhook =
						settings.webhook ??
						fail(
							where,
							"the gateway declares verifyWebhook: give settings.webhook.",
						);
					const method = service.methods[0] as string;
					const charge = await service.charge(intentOf(where, method) as never);
					const event: PaymentEvent = {
						type: "paid",
						id: "evtkit0000000000000000000000001",
						method,
						paymentId: charge.id,
						amount: charge.amount,
						...(method === "pix"
							? { endToEndId: "E00000000202612101200abcdefghijk" }
							: {}),
					};
					const request = await webhook.request(service, {
						event,
						timestamp: Math.floor(Date.now() / 1000),
						valid: true,
					});
					const events = await service.verifyWebhook(request);
					const paid = events.find(
						(each) => each.type === "paid" && each.paymentId === charge.id,
					);
					if (paid === undefined) fail(where, "no paid event for the payment.");
					expect(paid?.method).toBe(method);
					expect(paid?.type === "paid" ? paid.amount : undefined).toEqual(
						charge.amount,
					);
				},
			});
		}
		return cases;
	};

	const title =
		settings.name === undefined
			? "payment gateway contract"
			: `payment gateway contract (${settings.name})`;

	// The cases depend on what the gateway declares: one is made to read it.
	// Runners collect suites synchronously, so the declaration is read
	// through a gateway made at once when `create` is synchronous.
	const made = settings.create(scopeOf());
	if (made instanceof Promise) {
		throw new PaymentContractFailure(
			"paymentGatewayContract reads what the gateway declares when the suite is collected: give a create that returns the gateway, not a promise.",
		);
	}
	const declared = made as Gateway;

	serviceContract(runner, {
		name: title,
		key: "payments",
		...(settings.use === undefined ? {} : { use: settings.use }),
		create: settings.create,
		cases: casesOf(declared),
		failure: (service) => service.find(unknownId),
	});

	if (declared.has("verifyWebhook")) {
		describe(`${title}: webhook signatures`, () => {
			const signed = async (
				where: string,
				input: Partial<PaymentWebhookInput>,
			): Promise<{ gateway: Gateway; request: PaymentWebhookRequest }> => {
				const webhook =
					settings.webhook ??
					fail(
						where,
						"the gateway declares verifyWebhook: give settings.webhook.",
					);
				const gateway = await probe();
				const method = gateway.methods[0] as string;
				const charge = await gateway.charge(intentOf(where, method) as never);
				const request = await webhook.request(gateway, {
					event: {
						type: "paid",
						id: "evtkit0000000000000000000000002",
						method,
						paymentId: charge.id,
						amount: charge.amount,
					},
					timestamp: Math.floor(Date.now() / 1000),
					valid: true,
					...input,
				});
				return { gateway, request };
			};
			it("a bad signature throws InvalidWebhookSignature (#316)", async () => {
				const where = "a bad signature";
				const { gateway, request } = await signed(where, { valid: false });
				await throwsOf(expect, where, InvalidWebhookSignature, () =>
					gateway.verifyWebhook(request),
				);
			});
			it("a modified body throws InvalidWebhookSignature (#316)", async () => {
				const where = "a modified body";
				const { gateway, request } = await signed(where, {});
				const body = new Uint8Array(request.body.length + 1);
				body.set(request.body);
				body[request.body.length] = 0x20;
				await throwsOf(expect, where, InvalidWebhookSignature, () =>
					gateway.verifyWebhook({ header: request.header, body }),
				);
			});
			if (settings.webhook?.timestamped !== false) {
				it("a stale timestamp throws InvalidWebhookSignature (#316)", async () => {
					const where = "a stale timestamp";
					const { gateway, request } = await signed(where, {
						timestamp: Math.floor(Date.now() / 1000) - 3600,
					});
					await throwsOf(expect, where, InvalidWebhookSignature, () =>
						gateway.verifyWebhook(request),
					);
				});
			}
			it("InvalidWebhookSignature is the exception of @afora/core (#316)", () => {
				expect(
					new InvalidWebhookSignature({
						source: "kit",
						details: { scheme: "x", reason: "y" },
					}) instanceof Exception,
				).toBe(true);
			});
		});
	}
}
