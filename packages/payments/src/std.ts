/**
 * `@afora/payments/std`: ready adapters, experimental until the contract
 * kit also passes against each provider's test mode or sandbox in a
 * scheduled CI job (see `docs/payments.md`).
 */
import type { ServiceFactory } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";
import { InvalidPaymentDeclaration } from "./exceptions";
import type { card } from "./methods";
import { variableOf } from "./std/http";
import { stripe } from "./std/stripe";
import type { PaymentGateway } from "./types";

export { type ApiPixOAuth, type ApiPixOptions, apiPix } from "./std/api-pix";
export type { Fetch } from "./std/http";
export { type StripeOptions, stripe } from "./std/stripe";

/** The JSON options of {@link stripePayments}: where the secrets are, never the secrets. */
export interface StripePaymentsOptions {
	/** The process variable with the secret key. */
	readonly secretKey: { readonly env: string };
	/** The process variable (or several, for rotation) with the webhook signing secrets. */
	readonly webhookSecret?: { readonly env: string | readonly string[] };
	readonly tolerance?: number;
	/** Whether webhooks give the events of connected accounts, each with its `account`; `false` by default. */
	readonly connectedAccounts?: boolean;
	readonly apiBase?: string;
}

/**
 * The catalog builder of the Stripe gateway: the factory of a service,
 * made by `serviceFactoryOf` under the name `"stripe"`, so an `afora.json`
 * names it as `{ "use": "stripe", "options": { "secretKey": { "env":
 * "STRIPE_SECRET_KEY" } } }`. The secrets are read from the process
 * variables the options name when the service is made.
 */
export function stripePayments(
	options: StripePaymentsOptions,
): ServiceFactory<PaymentGateway<typeof card>> {
	return serviceFactoryOf({
		name: "stripe",
		options,
		create: (
			_scope,
			{ secretKey, webhookSecret, tolerance, connectedAccounts, apiBase },
		) => {
			const key = variableOf(secretKey.env);
			if (key === undefined) {
				throw new InvalidPaymentDeclaration({
					source: "stripePayments",
					details: { reason: `The variable ${secretKey.env} is not set.` },
				});
			}
			const secrets = [webhookSecret?.env ?? []]
				.flat()
				.map(variableOf)
				.filter((value): value is string => value !== undefined);
			return stripe({
				secretKey: key,
				...(secrets.length === 0 ? {} : { webhookSecrets: secrets }),
				...(tolerance === undefined ? {} : { tolerance }),
				...(connectedAccounts === undefined ? {} : { connectedAccounts }),
				...(apiBase === undefined ? {} : { apiBase }),
			});
		},
	});
}

/**
 * The service catalog of the package, the `"afora".services` field of its
 * package.json (`--services @afora/payments/std`).
 */
export const services = [
	{
		name: "stripe",
		module: "@afora/payments/std",
		export: "stripePayments",
		methods: {
			supports: 1,
			has: [1, 2],
			methodOf: 1,
			charge: 1,
			find: 1,
			capture: [1, 2],
			refund: [1, 2],
			subscribe: 2,
			cancel: 1,
			findSubscription: 1,
			subscriptionCheckout: 1,
			customerPortal: 1,
			changeSubscription: 2,
			verifyWebhook: 1,
		},
		description:
			"A payment gateway for the card method over the Stripe HTTP API (experimental). The secret key and the webhook secrets are read from the process variables the options name.",
		options: {
			type: "object",
			additionalProperties: false,
			required: ["secretKey"],
			properties: {
				secretKey: {
					type: "object",
					additionalProperties: false,
					required: ["env"],
					properties: { env: { type: "string" } },
				},
				webhookSecret: {
					type: "object",
					additionalProperties: false,
					required: ["env"],
					properties: {
						env: {
							anyOf: [
								{ type: "string" },
								{ type: "array", items: { type: "string" } },
							],
						},
					},
				},
				tolerance: { type: "integer", minimum: 0 },
				connectedAccounts: { type: "boolean" },
				apiBase: { type: "string" },
			},
		},
	},
] as const;
