import { InvalidWebhookSignature } from "@afora/core";
import {
	InvalidPaymentDeclaration,
	PaymentCapabilityMissing,
	PaymentCustomerNotFound,
	PaymentMethodNotSupported,
	PaymentNotFound,
} from "./exceptions";
import { PAYMENT_CAPABILITIES } from "./gateway";
import type {
	AnyPaymentMethod,
	Charge,
	PaymentCapability,
	PaymentGateway,
} from "./types";

/** The methods of the gateways of a router, by route. */
type RoutedMethod<Routes> = {
	[Key in keyof Routes]: Routes[Key] extends PaymentGateway<infer Method>
		? Extract<Method, { readonly name: Key }>
		: never;
}[keyof Routes];

/**
 * Joins gateways into one payment service, by method:
 * `paymentRouterOf({ card: a, pix: b })`. A charge, a capture and a refund
 * go to the gateway of the payment's method; a method with no route throws
 * `PaymentMethodNotSupported`. `find` asks each gateway in order until one
 * has the payment, and `findSubscription` each that declares it until one
 * has the subscription. `subscribe`, `cancel` and `subscriptionCheckout` go
 * to the first gateway that declares them, and `customerPortal` to each that
 * declares it until one knows the customer. A webhook goes to the gateway of its `route` (a method or
 * a gateway name); without one, to each gateway that verifies webhooks,
 * until one trusts it.
 *
 * Capabilities are per method: `capabilities` and `has(capability)` say
 * whether any route has one, `has(capability, method)` whether the route of
 * `method` does. A capture or a refund of a payment whose route lacks the
 * capability throws `PaymentCapabilityMissing` from that route.
 *
 * @throws {@link InvalidPaymentDeclaration} for no routes, or a route whose
 * gateway does not take its method.
 */
export function paymentRouterOf<
	const Routes extends Readonly<Record<string, PaymentGateway>>,
>(routes: Routes): PaymentGateway<RoutedMethod<Routes> & AnyPaymentMethod> {
	const entries = Object.entries(routes ?? {});
	if (entries.length === 0) {
		throw new InvalidPaymentDeclaration({
			source: "paymentRouterOf",
			details: { reason: "A router needs at least one route." },
		});
	}
	for (const [method, gateway] of entries) {
		if (typeof gateway?.supports !== "function" || !gateway.supports(method)) {
			throw new InvalidPaymentDeclaration({
				source: "paymentRouterOf",
				details: {
					reason: `The route "${method}" goes to a gateway that does not take "${method}".`,
				},
			});
		}
	}
	const byMethod = new Map(entries);
	const gateways = [...new Set(entries.map(([, gateway]) => gateway))];
	const name = "router";
	const capabilities = Object.freeze(
		PAYMENT_CAPABILITIES.filter((capability) =>
			gateways.some((gateway) => gateway.has(capability)),
		),
	);
	const routeOf = (method: unknown): PaymentGateway => {
		const gateway =
			typeof method === "string" && Object.hasOwn(routes, method)
				? byMethod.get(method)
				: undefined;
		if (gateway === undefined) {
			throw new PaymentMethodNotSupported({
				source: name,
				details: { gateway: name, method: String(method) },
			});
		}
		return gateway;
	};
	const declaring = (capability: PaymentCapability): PaymentGateway => {
		const gateway = gateways.find((each) => each.has(capability));
		if (gateway === undefined) {
			throw new PaymentCapabilityMissing({
				source: name,
				details: { gateway: name, capability },
			});
		}
		return gateway;
	};

	const router: PaymentGateway = {
		name,
		methods: Object.freeze(entries.map(([method]) => method)),
		capabilities,
		supports: (method) => byMethod.has(method),
		// Without a method: whether any route has it. With one: the route's own answer.
		has: (capability, method) =>
			method === undefined
				? capabilities.includes(capability)
				: (byMethod.get(method)?.has(capability, method) ?? false),
		methodOf: (method) => byMethod.get(method)?.methodOf(method),
		charge: async (intent) =>
			routeOf(intent?.method).charge(intent as never) as Promise<Charge<never>>,
		async find(id) {
			for (const gateway of gateways) {
				try {
					return await gateway.find(id);
				} catch (error) {
					if (!(error instanceof PaymentNotFound)) throw error;
				}
			}
			throw new PaymentNotFound({
				source: name,
				details: { gateway: name, id },
			});
		},
		capture: async (payment, request) =>
			routeOf(payment?.method).capture(payment, request),
		refund: async (payment, request) =>
			routeOf(payment?.method).refund(payment, request),
		subscribe: async (plan, customer) =>
			declaring("subscribe").subscribe(plan, customer),
		cancel: async (subscriptionId) =>
			declaring("cancel").cancel(subscriptionId),
		subscriptionCheckout: async (request) =>
			declaring("subscriptionCheckout").subscriptionCheckout(request),
		async findSubscription(subscriptionId) {
			declaring("findSubscription");
			for (const gateway of gateways) {
				if (!gateway.has("findSubscription")) continue;
				try {
					return await gateway.findSubscription(subscriptionId);
				} catch (error) {
					if (!(error instanceof PaymentNotFound)) throw error;
				}
			}
			throw new PaymentNotFound({
				source: name,
				details: { gateway: name, id: subscriptionId },
			});
		},
		async customerPortal(request) {
			declaring("customerPortal");
			for (const gateway of gateways) {
				if (!gateway.has("customerPortal")) continue;
				try {
					return await gateway.customerPortal(request);
				} catch (error) {
					if (!(error instanceof PaymentCustomerNotFound)) throw error;
				}
			}
			throw new PaymentCustomerNotFound({
				source: name,
				details: { gateway: name, customer: request.customer },
			});
		},
		async changeSubscription(subscriptionId, plan) {
			declaring("changeSubscription");
			for (const gateway of gateways) {
				if (!gateway.has("changeSubscription")) continue;
				try {
					return await gateway.changeSubscription(subscriptionId, plan);
				} catch (error) {
					if (!(error instanceof PaymentNotFound)) throw error;
				}
			}
			throw new PaymentNotFound({
				source: name,
				details: { gateway: name, id: subscriptionId },
			});
		},
		async verifyWebhook(request) {
			const route = request?.route;
			if (route !== undefined) {
				const gateway =
					byMethod.get(route) ?? gateways.find((each) => each.name === route);
				if (gateway === undefined) {
					throw new PaymentMethodNotSupported({
						source: name,
						details: { gateway: name, method: route },
					});
				}
				return gateway.verifyWebhook(request);
			}
			const verifying = gateways.filter((each) => each.has("verifyWebhook"));
			if (verifying.length === 0) declaring("verifyWebhook");
			for (const gateway of verifying) {
				try {
					return await gateway.verifyWebhook(request);
				} catch (error) {
					if (!(error instanceof InvalidWebhookSignature)) throw error;
				}
			}
			throw new InvalidWebhookSignature({
				source: name,
				details: { scheme: "router", reason: "mismatch" },
			});
		},
	};
	return Object.freeze(router) as PaymentGateway<
		RoutedMethod<Routes> & AnyPaymentMethod
	>;
}
