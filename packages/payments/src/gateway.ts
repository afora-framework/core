import type { MoneyValue } from "@afora/core";
import {
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCapabilityMissing,
	PaymentMethodNotSupported,
} from "./exceptions";
import { REFUND_ID, randomAlphanumeric } from "./pix";
import type {
	AnyPaymentMethod,
	CaptureRequest,
	Charge,
	Payment,
	PaymentCapabilities,
	PaymentCapability,
	PaymentGateway,
	PaymentGatewaySettings,
	PaymentIntent,
	RefundRequest,
} from "./types";

/** The capabilities in the order a gateway lists them. */
export const PAYMENT_CAPABILITIES: readonly PaymentCapability[] = Object.freeze(
	["capture", "refund", "subscribe", "cancel", "verifyWebhook"],
);

const GATEWAY_NAME = /^[a-zA-Z][a-zA-Z0-9-]*$/;

/** Whether `value` is an amount of money as `moneyOf` holds it. @internal */
export function isMoney(value: unknown): value is MoneyValue {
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
 * `refund`, `subscribe` with `cancel`, `verifyWebhook`). What every gateway
 * must refuse is refused here, before the gateway's own code runs: an amount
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

	const gateway: PaymentGateway<Methods[number]> = {
		name,
		methods: Object.freeze([
			...methods.keys(),
		]) as readonly Methods[number]["name"][],
		capabilities,
		supports: (method) => methods.has(method),
		has: (capability) => capabilities.includes(capability),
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
			return settings.find(id);
		},

		async capture(payment, request: CaptureRequest = {}) {
			const checked = paymentOf(payment, "capture");
			const method = methodFor(checked.method);
			if (!method.capture) missing("capture", method.name);
			if (implemented.capture === undefined) missing("capture");
			if (checked.status !== "authorized") {
				refuse(
					name,
					`Only an authorized payment is captured; this one is ${checked.status}.`,
				);
			}
			const amount = checkedAmount(
				name,
				"capture",
				request.amount,
				checked.amount,
			);
			return (
				implemented.capture as NonNullable<PaymentCapabilities["capture"]>
			)(checked, amount);
		},

		async refund(payment, request: RefundRequest = {}) {
			const checked = paymentOf(payment, "refund");
			const method = methodFor(checked.method);
			if (implemented.refund === undefined) missing("refund");
			if (checked.captured.currency !== checked.refunded.currency) {
				refuse(name, "The payment holds amounts in two currencies.");
			}
			const left = {
				amount: checked.captured.amount - checked.refunded.amount,
				currency: checked.captured.currency,
			};
			if (left.amount <= 0) {
				refuse(name, "Nothing of the payment is left to refund.");
			}
			const amount = checkedAmount(name, "refund", request.amount, left);
			const id = request.id ?? randomAlphanumeric(32);
			if (!REFUND_ID.test(id)) {
				refuse(name, "The id of a refund has 1 to 35 letters and digits.");
			}
			method.check?.refund?.(checked, { amount, id });
			return (implemented.refund as NonNullable<PaymentCapabilities["refund"]>)(
				checked,
				{ amount, id },
			);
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
