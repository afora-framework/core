import type { MoneyValue } from "@afora/core";
import { isReturnUrl, RETURN_URL_RULE } from "./checks";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCapabilityMissing,
	PaymentMethodNotSupported,
} from "./exceptions";
import { card } from "./methods";
import { randomAlphanumeric } from "./pix";
import type {
	AnyPaymentMethod,
	CaptureRequest,
	Charge,
	CustomerPortal,
	Payment,
	PaymentCapabilities,
	PaymentCapability,
	PaymentGateway,
	PaymentGatewaySettings,
	PaymentIntent,
	RefundRequest,
	Subscription,
	SubscriptionCheckout,
	SubscriptionCheckoutRequest,
} from "./types";

/** The capabilities in the order a gateway lists them. */
export const PAYMENT_CAPABILITIES: readonly PaymentCapability[] = Object.freeze(
	[
		"capture",
		"refund",
		"subscribe",
		"cancel",
		"findSubscription",
		"subscriptionCheckout",
		"customerPortal",
		"changeSubscription",
		"verifyWebhook",
	],
);

const SUBSCRIPTION_STATUSES: readonly Subscription["status"][] = [
	"active",
	"past_due",
	"incomplete",
	"cancelled",
];

const GATEWAY_NAME = /^[a-zA-Z][a-zA-Z0-9-]*$/;

/** Whether `value` is an amount of money as `moneyOf` holds it. */
function isMoney(value: unknown): value is MoneyValue {
	return (
		typeof value === "object" &&
		value !== null &&
		Number.isSafeInteger((value as MoneyValue).amount) &&
		typeof (value as MoneyValue).currency === "string" &&
		/^[A-Z]{3}$/.test((value as MoneyValue).currency)
	);
}

function refuse(source: string, reason: string, issues?: unknown): never {
	throw new InvalidPaymentRequest({
		source,
		details:
			issues === undefined ? { reason } : { reason, issues: issues as never },
	});
}

/** An amount of the payment's currency, at most `limit`; refused before any call. */
function checkedAmount(
	source: string,
	what: string,
	requested: MoneyValue | undefined,
	limit: MoneyValue,
): MoneyValue {
	const amount = requested ?? limit;
	if (!isMoney(amount) || amount.amount <= 0) {
		refuse(
			source,
			`The amount to ${what} must be a positive integer of minor units with its currency.`,
		);
	}
	if (amount.currency !== limit.currency) {
		refuse(
			source,
			`The amount to ${what} is in ${amount.currency}, and the payment in ${limit.currency}.`,
		);
	}
	if (amount.amount > limit.amount) {
		refuse(
			source,
			`The amount to ${what} (${amount.amount}) is above what is left (${limit.amount} ${limit.currency}).`,
		);
	}
	return amount;
}

/**
 * Makes a payment gateway from what it implements: a `name`, the `methods`
 * it takes, `charge` and `find`, and the `capabilities` it has (`capture`,
 * `refund`, `subscribe` with `cancel`, `findSubscription`,
 * `subscriptionCheckout`, `customerPortal`, `verifyWebhook`). What every gateway must refuse is refused here, before the gateway's own code runs: an amount
 * that is not a positive integer, a method it does not take, a currency the
 * method does not take, an input its blueprint rejects, a capture or refund
 * above what is left or in another currency. The instructions the gateway
 * gives are checked by the method before the caller sees them. A capability
 * it does not declare throws `PaymentCapabilityMissing`.
 *
 * @throws {@link InvalidPaymentDeclaration} for a name that is not an
 * identifier, no methods, two methods of one name, or `subscribe` without
 * `cancel` (or the reverse).
 */
export function paymentGatewayOf<
	const Methods extends readonly AnyPaymentMethod[],
>(settings: PaymentGatewaySettings<Methods>): PaymentGateway<Methods[number]> {
	const declare = (reason: string): never => {
		throw new InvalidPaymentDeclaration({
			source: "paymentGatewayOf",
			details: { reason },
		});
	};
	const name = settings?.name;
	if (typeof name !== "string" || !GATEWAY_NAME.test(name)) {
		declare("The name of a gateway is an identifier.");
	}
	if (!Array.isArray(settings.methods) || settings.methods.length === 0) {
		declare(`The gateway "${name}" takes no method.`);
	}
	if (
		typeof settings.charge !== "function" ||
		typeof settings.find !== "function"
	) {
		declare(`The gateway "${name}" needs charge and find.`);
	}
	const methods = new Map<string, AnyPaymentMethod>();
	for (const method of settings.methods) {
		if (methods.has(method.name)) {
			declare(`The gateway "${name}" names the method "${method.name}" twice.`);
		}
		methods.set(method.name, method);
	}
	const implemented: PaymentCapabilities = { ...(settings.capabilities ?? {}) };
	if (
		(implemented.subscribe === undefined) !==
		(implemented.cancel === undefined)
	) {
		declare(
			`The gateway "${name}" declares one of subscribe and cancel without the other.`,
		);
	}
	const capabilities = Object.freeze(
		PAYMENT_CAPABILITIES.filter(
			(capability) => typeof implemented[capability] === "function",
		),
	);

	const missing = (capability: PaymentCapability, method?: string): never => {
		throw new PaymentCapabilityMissing({
			source: name,
			details:
				method === undefined
					? { gateway: name, capability }
					: { gateway: name, capability, method },
		});
	};
	const methodFor = (method: unknown): AnyPaymentMethod => {
		const found = typeof method === "string" ? methods.get(method) : undefined;
		if (found === undefined) {
			throw new PaymentMethodNotSupported({
				source: name,
				details: { gateway: name, method: String(method) },
			});
		}
		return found;
	};
	const paymentOf = (payment: unknown, what: string): Payment => {
		if (
			typeof payment !== "object" ||
			payment === null ||
			typeof (payment as Payment).id !== "string" ||
			!isMoney((payment as Payment).amount) ||
			!isMoney((payment as Payment).captured) ||
			!isMoney((payment as Payment).refunded)
		) {
			refuse(name, `To ${what}, give the payment as the gateway gave it.`);
		}
		return payment as Payment;
	};
	/** What is left to refund of a payment: captured less refunded, in its currency. */
	const leftOf = (payment: Payment): MoneyValue => {
		if (payment.captured.currency !== payment.refunded.currency) {
			refuse(name, "The payment holds amounts in two currencies.");
		}
		const left = payment.captured.amount - payment.refunded.amount;
		if (left <= 0) refuse(name, "Nothing of the payment is left to refund.");
		return { amount: left, currency: payment.captured.currency };
	};
	/**
	 * What the gateway's own `find` gave, checked: a payment of the id asked
	 * for, with its amounts; anything else is an answer the gateway should
	 * not give.
	 */
	const foundOf = (payment: unknown, id: string): Payment => {
		const found = payment as Payment;
		const reason =
			typeof payment !== "object" || payment === null
				? `find gave no payment for "${id}".`
				: found.id !== id
					? `find of "${id}" gave the payment "${String(found.id)}".`
					: typeof found.method !== "string" ||
							typeof found.status !== "string" ||
							!isMoney(found.amount) ||
							!isMoney(found.captured) ||
							!isMoney(found.refunded)
						? `find of "${id}" gave a payment without its method, status or amounts.`
						: undefined;
		if (reason !== undefined) {
			throw new InvalidPaymentResponse({
				source: name,
				details: { gateway: name, reason },
			});
		}
		return found;
	};
	/** What the gateway's own `findSubscription` gave, checked as `foundOf` checks a payment. */
	const subscriptionFoundOf = (
		subscription: unknown,
		id: string,
	): Subscription => {
		const found = subscription as Subscription;
		const reason =
			typeof subscription !== "object" || subscription === null
				? `findSubscription gave no subscription for "${id}".`
				: found.id !== id
					? `findSubscription of "${id}" gave the subscription "${String(found.id)}".`
					: typeof found.plan !== "string" ||
							typeof found.customer !== "string" ||
							!SUBSCRIPTION_STATUSES.includes(found.status)
						? `findSubscription of "${id}" gave a subscription without its plan, customer or status.`
						: found.currentPeriodEnd !== undefined &&
								!(
									found.currentPeriodEnd instanceof Date &&
									Number.isFinite(found.currentPeriodEnd.getTime())
								)
							? `findSubscription of "${id}" gave a currentPeriodEnd that is not a date.`
							: found.retriesEnded !== undefined &&
									typeof found.retriesEnded !== "boolean"
								? `findSubscription of "${id}" gave a retriesEnded that is not a boolean.`
								: undefined;
		if (reason !== undefined) {
			throw new InvalidPaymentResponse({
				source: name,
				details: { gateway: name, reason },
			});
		}
		return found;
	};
	/** A request of `subscriptionCheckout`, checked; its URLs by the rules of the input of `card`. */
	const checkoutOf = (
		request: SubscriptionCheckoutRequest,
	): SubscriptionCheckoutRequest => {
		if (typeof request !== "object" || request === null) {
			refuse(name, "subscriptionCheckout takes a request object.");
		}
		const { plan, customer, reference, returnUrl, cancelUrl, quantity } =
			request;
		for (const [key, value] of Object.entries({ plan, reference })) {
			if (typeof value !== "string" || !value) {
				refuse(name, `subscriptionCheckout needs a ${key}.`);
			}
		}
		if (customer !== undefined && (typeof customer !== "string" || !customer)) {
			refuse(
				name,
				"The customer of subscriptionCheckout is the id of one at the gateway; leave it out for a new one.",
			);
		}
		if (
			quantity !== undefined &&
			(!Number.isSafeInteger(quantity) || quantity <= 0)
		) {
			refuse(
				name,
				"The quantity of subscriptionCheckout is a positive integer.",
			);
		}
		const urls = card.input.safeParse(
			cancelUrl === undefined ? { returnUrl } : { returnUrl, cancelUrl },
		);
		if (urls.issues) {
			return refuse(
				name,
				"The URLs of subscriptionCheckout are not valid.",
				urls.issues,
			);
		}
		if (
			!isReturnUrl(returnUrl) ||
			(cancelUrl !== undefined && !isReturnUrl(cancelUrl))
		) {
			refuse(
				name,
				`The returnUrl and the cancelUrl of subscriptionCheckout are each ${RETURN_URL_RULE}.`,
			);
		}
		return {
			plan,
			reference,
			returnUrl: urls.value.returnUrl,
			...(urls.value.cancelUrl === undefined
				? {}
				: { cancelUrl: urls.value.cancelUrl }),
			...(customer === undefined ? {} : { customer }),
			...(quantity === undefined ? {} : { quantity }),
		};
	};
	/**
	 * Capture and refund of one payment run one after the other in this
	 * process, so two calls at once cannot both pass the checks against the
	 * same stored payment. The guarantee is per process: across processes,
	 * the provider must keep its own cap.
	 */
	const running = new Map<string, Promise<unknown>>();
	const oneAtATime = <T>(id: string, run: () => Promise<T>): Promise<T> => {
		const before = running.get(id) ?? Promise.resolve();
		const next = before.then(run, run);
		const settled = next.then(
			() => undefined,
			() => undefined,
		);
		running.set(id, settled);
		void settled.then(() => {
			if (running.get(id) === settled) running.delete(id);
		});
		return next;
	};
	/**
	 * The payment as the gateway holds it, read again by id; refused when the
	 * object given disagrees with it (an older copy, or one edited), so the
	 * limits never rest on what the caller passes.
	 */
	const heldAs = async (given: Payment, what: string): Promise<Payment> => {
		const stored = foundOf(await settings.find(given.id), given.id);
		const same = (a: MoneyValue, b: MoneyValue) =>
			a.amount === b.amount && a.currency === b.currency;
		if (
			stored.id !== given.id ||
			stored.method !== given.method ||
			stored.status !== given.status ||
			!same(stored.amount, given.amount) ||
			!same(stored.captured, given.captured) ||
			!same(stored.refunded, given.refunded) ||
			stored.endToEndId !== given.endToEndId
		) {
			refuse(
				name,
				`The payment given to ${what} is not the one the gateway holds now: read it again with find.`,
			);
		}
		return stored;
	};

	const gateway: PaymentGateway<Methods[number]> = {
		name,
		methods: Object.freeze([
			...methods.keys(),
		]) as readonly Methods[number]["name"][],
		capabilities,
		supports: (method) => methods.has(method),
		// With a method, the method's own rules count too: a Pix payment has no capture.
		has: (capability, method) =>
			capabilities.includes(capability) &&
			(method === undefined ||
				(methods.has(method) &&
					(capability !== "capture" || methods.get(method)?.capture === true))),
		methodOf: (method) => methods.get(method),

		async charge(intent) {
			if (typeof intent !== "object" || intent === null) {
				refuse(name, "A charge takes an intent object.");
			}
			const method = methodFor(intent.method);
			if (!isMoney(intent.amount) || intent.amount.amount <= 0) {
				refuse(
					name,
					"The amount of a charge must be a positive integer of minor units with its currency.",
				);
			}
			if (
				method.currencies !== undefined &&
				!method.currencies.includes(intent.amount.currency)
			) {
				refuse(
					name,
					`The method "${method.name}" takes ${method.currencies.join(", ")}, not ${intent.amount.currency}.`,
				);
			}
			const parsed = method.input.safeParse(intent.input ?? {});
			if (parsed.issues) {
				refuse(
					name,
					`The input of "${method.name}" is not valid.`,
					parsed.issues,
				);
			}
			const checked: PaymentIntent = {
				method: method.name,
				amount: {
					amount: intent.amount.amount,
					currency: intent.amount.currency,
				},
				...(intent.reference === undefined
					? {}
					: { reference: intent.reference }),
				...(intent.description === undefined
					? {}
					: { description: intent.description }),
				input: parsed.value,
			};
			method.check?.intent?.(checked);
			const result = await settings.charge(checked as never);
			const instructions = method.instructions.safeParse(result?.instructions);
			if (instructions.issues || typeof result?.id !== "string") {
				throw new InvalidPaymentResponse({
					source: name,
					details: {
						gateway: name,
						reason: `The gateway "${name}" gave instructions of "${method.name}" that are not valid.`,
						...(instructions.issues ? { issues: instructions.issues } : {}),
					},
				});
			}
			method.check?.instructions?.(instructions.value, checked);
			const zero = { amount: 0, currency: checked.amount.currency };
			const paid = result.status === "paid";
			const charge = {
				id: result.id,
				method: method.name,
				status: result.status,
				amount: checked.amount,
				captured: paid ? checked.amount : zero,
				refunded: zero,
				...(checked.reference === undefined
					? {}
					: { reference: checked.reference }),
				...(result.endToEndId === undefined
					? {}
					: { endToEndId: result.endToEndId }),
				instructions: instructions.value,
			};
			return charge as unknown as Charge<never>;
		},

		find: async (id) => {
			if (typeof id !== "string" || id.length === 0) {
				refuse(name, "find takes the id of a payment.");
			}
			return foundOf(await settings.find(id), id);
		},

		async capture(payment, request: CaptureRequest = {}) {
			const given = paymentOf(payment, "capture");
			const method = methodFor(given.method);
			if (!method.capture) missing("capture", method.name);
			if (implemented.capture === undefined) missing("capture");
			// First against the object given, so an obvious refusal makes no call.
			if (given.status !== "authorized") {
				refuse(
					name,
					`Only an authorized payment is captured; this one is ${given.status}.`,
				);
			}
			checkedAmount(name, "capture", request.amount, given.amount);
			// Then against the payment the gateway holds: the object is the caller's.
			return oneAtATime(given.id, async () => {
				const stored = await heldAs(given, "capture");
				const amount = checkedAmount(
					name,
					"capture",
					request.amount,
					stored.amount,
				);
				return (
					implemented.capture as NonNullable<PaymentCapabilities["capture"]>
				)(stored, amount);
			});
		},

		async refund(payment, request: RefundRequest = {}) {
			const given = paymentOf(payment, "refund");
			const method = methodFor(given.method);
			if (implemented.refund === undefined) missing("refund");
			const id = request.id ?? randomAlphanumeric(32);
			if (typeof id !== "string" || id.length === 0 || id.length > 255) {
				refuse(name, "The id of a refund is a string of 1 to 255 characters.");
			}
			// First against the object given, so an obvious refusal makes no call.
			checkedAmount(name, "refund", request.amount, leftOf(given));
			method.check?.refund?.(given, { amount: request.amount, id });
			// Then against the payment the gateway holds: the object is the caller's.
			return oneAtATime(given.id, async () => {
				const stored = await heldAs(given, "refund");
				const amount = checkedAmount(
					name,
					"refund",
					request.amount,
					leftOf(stored),
				);
				method.check?.refund?.(stored, { amount, id });
				return (
					implemented.refund as NonNullable<PaymentCapabilities["refund"]>
				)(stored, { amount, id });
			});
		},

		async subscribe(plan, customer) {
			if (implemented.subscribe === undefined) missing("subscribe");
			if (
				typeof plan !== "string" ||
				typeof customer !== "string" ||
				!plan ||
				!customer
			) {
				refuse(name, "subscribe takes the ids of a plan and a customer.");
			}
			return (
				implemented.subscribe as NonNullable<PaymentCapabilities["subscribe"]>
			)(plan, customer);
		},

		async cancel(subscriptionId) {
			if (implemented.cancel === undefined) missing("cancel");
			if (typeof subscriptionId !== "string" || !subscriptionId) {
				refuse(name, "cancel takes the id of a subscription.");
			}
			return (implemented.cancel as NonNullable<PaymentCapabilities["cancel"]>)(
				subscriptionId,
			);
		},

		async findSubscription(subscriptionId) {
			if (implemented.findSubscription === undefined) {
				missing("findSubscription");
			}
			if (typeof subscriptionId !== "string" || !subscriptionId) {
				refuse(name, "findSubscription takes the id of a subscription.");
			}
			const found = await (
				implemented.findSubscription as NonNullable<
					PaymentCapabilities["findSubscription"]
				>
			)(subscriptionId);
			return subscriptionFoundOf(found, subscriptionId);
		},

		async subscriptionCheckout(request) {
			if (implemented.subscriptionCheckout === undefined) {
				missing("subscriptionCheckout");
			}
			const checkout = await (
				implemented.subscriptionCheckout as NonNullable<
					PaymentCapabilities["subscriptionCheckout"]
				>
			)(checkoutOf(request));
			const { id, redirectUrl } = (checkout ?? {}) as SubscriptionCheckout;
			if (
				typeof id !== "string" ||
				!id ||
				card.instructions.safeParse({ redirectUrl }).issues
			) {
				throw new InvalidPaymentResponse({
					source: name,
					details: {
						gateway: name,
						reason: `The gateway "${name}" gave a subscription checkout without an id or a valid redirectUrl.`,
					},
				});
			}
			return { id, redirectUrl };
		},

		async customerPortal(request) {
			if (implemented.customerPortal === undefined) missing("customerPortal");
			const { customer, returnUrl } = request ?? {};
			if (typeof customer !== "string" || !customer) {
				refuse(name, "customerPortal takes the id of a customer.");
			}
			if (!isReturnUrl(returnUrl)) {
				refuse(name, `The returnUrl of customerPortal is ${RETURN_URL_RULE}.`);
			}
			const portal = await (
				implemented.customerPortal as NonNullable<
					PaymentCapabilities["customerPortal"]
				>
			)({ customer, returnUrl });
			const { redirectUrl, expiresAt } = (portal ?? {}) as CustomerPortal;
			if (
				card.instructions.safeParse({ redirectUrl }).issues ||
				(expiresAt !== undefined &&
					!(expiresAt instanceof Date && Number.isFinite(expiresAt.getTime())))
			) {
				// The reason says nothing of what was given: it may hold the link.
				throw new InvalidPaymentResponse({
					source: name,
					details: {
						gateway: name,
						reason: `The gateway "${name}" gave a customer portal without a valid redirectUrl or expiresAt.`,
					},
				});
			}
			return { redirectUrl, ...(expiresAt === undefined ? {} : { expiresAt }) };
		},

		async changeSubscription(subscriptionId, plan) {
			if (implemented.changeSubscription === undefined) {
				missing("changeSubscription");
			}
			if (
				typeof subscriptionId !== "string" ||
				typeof plan !== "string" ||
				!subscriptionId ||
				!plan
			) {
				refuse(
					name,
					"changeSubscription takes the ids of a subscription and a plan.",
				);
			}
			const changed = await (
				implemented.changeSubscription as NonNullable<
					PaymentCapabilities["changeSubscription"]
				>
			)(subscriptionId, plan);
			return subscriptionFoundOf(changed, subscriptionId);
		},

		async verifyWebhook(request) {
			if (implemented.verifyWebhook === undefined) missing("verifyWebhook");
			return (
				implemented.verifyWebhook as NonNullable<
					PaymentCapabilities["verifyWebhook"]
				>
			)(request);
		},
	};
	return Object.freeze(gateway);
}
