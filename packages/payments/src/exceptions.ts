import { ExceptionLayers, exceptionOf, type Issue } from "@afora/core";

/**
 * The gateway refused the payment: a declined card, a payer without funds,
 * a charge the provider will not take. `reason` is what the gateway said,
 * when it said something a payer may read.
 */
export const PaymentDeclined = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PaymentDeclined",
	message: (_: { readonly gateway: string; readonly reason?: string }) =>
		"The payment was declined.",
});

/** The gateway has no payment, subscription or plan with this id. */
export const PaymentNotFound = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PaymentNotFound",
	message: ({ id }: { readonly gateway: string; readonly id: string }) =>
		`There is no payment "${id}".`,
});

/** The gateway has no customer with this id. */
export const PaymentCustomerNotFound = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PaymentCustomerNotFound",
	message: ({
		customer,
	}: {
		readonly gateway: string;
		readonly customer: string;
	}) => `There is no customer "${customer}".`,
});

/**
 * A call to a capability the gateway does not declare (`capture`, `refund`,
 * `subscribe`, `cancel`, `findSubscription`, `subscriptionCheckout`,
 * `customerPortal`, `verifyWebhook`), or that the method of the payment does
 * not have (a Pix payment has no capture).
 */
export const PaymentCapabilityMissing = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PaymentCapabilityMissing",
	message: ({
		gateway,
		capability,
		method,
	}: {
		readonly gateway: string;
		readonly capability: string;
		readonly method?: string;
	}) =>
		method === undefined
			? `The gateway "${gateway}" cannot ${capability}.`
			: `The gateway "${gateway}" cannot ${capability} a payment of the method "${method}".`,
});

/** A charge for a method the gateway (or the router) has no route for. */
export const PaymentMethodNotSupported = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PaymentMethodNotSupported",
	message: ({
		gateway,
		method,
	}: {
		readonly gateway: string;
		readonly method: string;
	}) => `The gateway "${gateway}" takes no payment of the method "${method}".`,
});

/**
 * A request refused before any call to the gateway: an amount that is not a
 * positive integer of minor units, a currency the method does not take, a
 * refund above what was captured or in another currency, an input the
 * method's blueprint rejects. `reason` says which; `issues` come from the
 * blueprint, when it is one.
 */
export const InvalidPaymentRequest = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidPaymentRequest",
	message: ({
		reason,
	}: {
		readonly reason: string;
		readonly issues?: readonly Issue[];
	}) => reason,
});

/**
 * The gateway answered with something the contract does not allow:
 * instructions the method's blueprint rejects, a body that is not what the
 * provider documents, a status the adapter does not know.
 */
export const InvalidPaymentResponse = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidPaymentResponse",
	message: ({
		reason,
	}: {
		readonly gateway: string;
		readonly reason: string;
		readonly issues?: readonly Issue[];
	}) => reason,
});

/**
 * The gateway could not be reached, or answered with an error the adapter
 * does not map to another exception. `status` is the HTTP status, when
 * there was one.
 */
export const PaymentGatewayFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "PaymentGatewayFailed",
	message: ({
		gateway,
	}: {
		readonly gateway: string;
		readonly status?: number;
		readonly detail?: string;
	}) => `The payment gateway "${gateway}" failed.`,
});

/**
 * A BR Code (the EMV payload of a Pix QR code) that is not well formed or
 * whose CRC16 does not match; `reason` says which.
 */
export const InvalidBrCode = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidBrCode",
	message: ({ reason }: { readonly reason: string }) =>
		`Invalid BR Code: ${reason}`,
});

/**
 * `paymentMethodOf`, `paymentGatewayOf` or `paymentRouterOf` was given what
 * it cannot use; `reason` says what.
 */
export const InvalidPaymentDeclaration = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidPaymentDeclaration",
	message: ({ reason }: { readonly reason: string }) => reason,
});
