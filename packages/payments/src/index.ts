/**
 * `@afora/payments`: the contract of a payment service, independent of any
 * gateway. Payment methods are plugins (`paymentMethodOf`; `card` and `pix`
 * are built in), a gateway declares its methods and capabilities
 * (`paymentGatewayOf`), and a router joins gateways by method
 * (`paymentRouterOf`). The in-memory gateway and the contract test kit are
 * in `@afora/payments/testing`; ready adapters in `@afora/payments/std`.
 */
import { serviceOf } from "@afora/core";
import { card, pix } from "./methods";
import type {
	AnyPaymentMethod,
	PaymentGateway,
	PaymentWebhookRequest,
} from "./types";

export {
	InvalidBrCode,
	InvalidPaymentDeclaration,
	InvalidPaymentRequest,
	InvalidPaymentResponse,
	PaymentCapabilityMissing,
	PaymentCustomerNotFound,
	PaymentDeclined,
	PaymentGatewayFailed,
	PaymentMethodNotSupported,
	PaymentNotFound,
} from "./exceptions";
export { PAYMENT_CAPABILITIES, paymentGatewayOf } from "./gateway";
export {
	card,
	EndToEndId,
	type PaymentMethodSettings,
	paymentMethodOf,
	pix,
	Txid,
} from "./methods";
export {
	type BrCode,
	type BrCodeOptions,
	brCodeOf,
	crc16,
	isBrCode,
	isEndToEndId,
	isTxid,
	readBrCode,
	txidOf,
} from "./pix";
export { paymentRouterOf } from "./router";
export type {
	AnyPaymentMethod,
	CaptureRequest,
	Charge,
	ChargeIntent,
	ChargeResult,
	CustomerPortal,
	CustomerPortalRequest,
	Payment,
	PaymentCapabilities,
	PaymentCapability,
	PaymentEvent,
	PaymentEventType,
	PaymentGateway,
	PaymentGatewaySettings,
	PaymentInputOf,
	PaymentInstructionsOf,
	PaymentIntent,
	PaymentIntentOf,
	PaymentMethod,
	PaymentMethodChecks,
	PaymentStatus,
	PaymentWebhookRequest,
	Refund,
	RefundRequest,
	Subscription,
	SubscriptionCheckout,
	SubscriptionCheckoutRequest,
} from "./types";

/** The built-in methods, `card` and `pix`. */
export type BuiltInPaymentMethod = typeof card | typeof pix;

/**
 * The payment service of an application, under the name `"payments"`: a
 * use case declares it in `dependencies`, and the application gives a
 * gateway (or a router) in `services.payments`.
 */
export const Payments = paymentsOf(card, pix);

/**
 * The payment service typed for `methods`, under the name `"payments"`:
 * `paymentsOf(card, pix, boleto)` for an application that takes a method
 * of a third-party package besides the built-in ones. A gateway or a router
 * binds to it when it takes those methods (and may take more).
 */
export function paymentsOf<const Methods extends readonly AnyPaymentMethod[]>(
	..._methods: Methods
) {
	return serviceOf<PaymentGateway<Methods[number]>>("payments");
}

/**
 * A webhook request for `verifyWebhook` from a web `Request`: its headers
 * and its body read as bytes, as they were signed. `route` names the
 * gateway or method for a router.
 */
export async function paymentWebhookRequestOf(
	request: Request,
	route?: string,
): Promise<PaymentWebhookRequest> {
	const body = new Uint8Array(await request.arrayBuffer());
	return {
		header: (name) => request.headers.get(name) ?? undefined,
		body,
		...(route === undefined ? {} : { route }),
	};
}
