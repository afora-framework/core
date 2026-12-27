import type { AnyParsable, MoneyValue, StandardSchemaV1 } from "@afora/core";

/**
 * A way to pay, as a plugin: what it asks of the payer (`input`), what the
 * payer receives to pay (`instructions`), and the rules every gateway of it
 * follows. Made by `paymentMethodOf`; `card` and `pix` are built in.
 */
export interface PaymentMethod<
	Name extends string = string,
	Input extends AnyParsable = AnyParsable,
	Instructions extends AnyParsable = AnyParsable,
> {
	readonly name: Name;
	/** The blueprint of what a charge of the method takes in `intent.input`. */
	readonly input: Input;
	/** The blueprint of what the payer receives (a redirect, a BR Code). */
	readonly instructions: Instructions;
	/** The currencies the method takes; any by default. */
	readonly currencies?: readonly string[];
	/** Whether a payment of the method can be authorized now and captured later. */
	readonly capture: boolean;
	/** Checks beyond the blueprints; each throws to refuse. */
	readonly check?: PaymentMethodChecks;
}

/** The checks of a method, each run by `paymentGatewayOf` around the gateway's own code. */
export interface PaymentMethodChecks {
	/** Before a charge, with the parsed input. */
	intent?(intent: PaymentIntent): void;
	/** After a charge, on the instructions the gateway gave, before the caller sees them. */
	instructions?(instructions: unknown, intent: PaymentIntent): void;
	/** Before a refund, on the payment refunded. */
	refund?(payment: Payment, refund: RefundRequest): void;
}

// biome-ignore lint/suspicious/noExplicitAny: any method, whatever its blueprints
export type AnyPaymentMethod = PaymentMethod<string, any, any>;

/** What a charge of `Method` takes in `input`. */
export type PaymentInputOf<Method extends AnyPaymentMethod> =
	StandardSchemaV1.InferInput<Method["input"]>;

/** What a charge of `Method` gives the payer. */
export type PaymentInstructionsOf<Method extends AnyPaymentMethod> =
	StandardSchemaV1.InferOutput<Method["instructions"]>;

/** What `charge` takes. */
export interface PaymentIntent<Name extends string = string, Input = unknown> {
	/** The name of the method, a key of the gateway's `methods`. */
	readonly method: Name;
	/** A positive amount, as `moneyOf` holds it: an integer of minor units and its currency. */
	readonly amount: MoneyValue;
	/** The application's own reference (an order id); sent along and given back in events. */
	readonly reference?: string;
	/** A line the payer may see. */
	readonly description?: string;
	/** What the method asks for, checked by its `input` blueprint. */
	readonly input?: Input;
}

/**
 * The intent of a charge as `charge` takes it: `input` is required when the
 * method's input blueprint has a required field, optional otherwise.
 */
export type ChargeIntent<Name extends string = string, Input = unknown> = Omit<
	PaymentIntent<Name, Input>,
	"input"
> &
	(Record<string, never> extends Input
		? { readonly input?: Input }
		: { readonly input: Input });

/** The intent of a charge of `Method`. */
export type PaymentIntentOf<Method extends AnyPaymentMethod> = ChargeIntent<
	Method["name"],
	PaymentInputOf<Method>
>;

/** Where a payment is. `"paid"` stays until the whole captured amount is refunded. */
export type PaymentStatus =
	| "pending"
	| "authorized"
	| "paid"
	| "failed"
	| "cancelled"
	| "refunded";

/** A payment as every gateway gives it. */
export interface Payment<Name extends string = string> {
	/** The id of the payment at the gateway (a txid for Pix). */
	readonly id: string;
	readonly method: Name;
	readonly status: PaymentStatus;
	/** The amount charged. */
	readonly amount: MoneyValue;
	/** What was captured or received so far, in the same currency. */
	readonly captured: MoneyValue;
	/** What was refunded so far, in the same currency. */
	readonly refunded: MoneyValue;
	readonly reference?: string;
	/** The end-to-end id of the transaction that paid it, for Pix. */
	readonly endToEndId?: string;
}

/** What `charge` gives: the payment, and the instructions of its method. */
export type Charge<Method extends AnyPaymentMethod = AnyPaymentMethod> =
	Payment<Method["name"]> & {
		readonly instructions: PaymentInstructionsOf<Method>;
	};

/** What `capture` takes besides the payment. */
export interface CaptureRequest {
	/** At most what was authorized; all of it by default. */
	readonly amount?: MoneyValue;
}

/** What `refund` takes besides the payment. */
export interface RefundRequest {
	/** At most what was captured and not refunded yet; all of it by default. */
	readonly amount?: MoneyValue;
	/** The id of the refund (1 to 35 letters and digits); a new one by default. */
	readonly id?: string;
}

/** A refund as every gateway gives it. */
export interface Refund {
	readonly id: string;
	readonly paymentId: string;
	readonly method: string;
	readonly amount: MoneyValue;
	readonly status: "pending" | "succeeded" | "failed";
}

/** A subscription of a customer to a plan, both ids at the gateway. */
export interface Subscription {
	readonly id: string;
	readonly plan: string;
	readonly customer: string;
	/**
	 * `"past_due"` was active and a renewal of it was not paid;
	 * `"incomplete"` is not in force: its first payment has not gone through,
	 * or the gateway holds it paused; `"cancelled"` is over for good, also when
	 * that first payment never came.
	 */
	readonly status: "active" | "past_due" | "incomplete" | "cancelled";
	/**
	 * With `"past_due"`: the gateway tries the payment no more, and it comes
	 * only if the customer makes it. Absent when the gateway does not say it.
	 */
	readonly retriesEnded?: boolean;
	/** When the current period ends, which is when it renews. */
	readonly currentPeriodEnd?: Date;
	/** Whether it is to be cancelled when the current period ends. */
	readonly cancelAtPeriodEnd?: boolean;
	/** The application's own reference (an account id), when the gateway holds one. */
	readonly reference?: string;
}

/** What `subscriptionCheckout` takes. */
export interface SubscriptionCheckoutRequest {
	/** The id of the plan at the gateway. */
	readonly plan: string;
	/**
	 * The id of the customer at the gateway, when the application has one; the
	 * gateway makes one otherwise. Read it from the caller's own record, never
	 * from the input: the page may show what that customer saved.
	 */
	readonly customer?: string;
	/** The application's own reference (an account id), given back in the events of the subscription. */
	readonly reference: string;
	/** Where the payer returns, as in the input of `card`. The return proves nothing: the webhook does. */
	readonly returnUrl: string;
	readonly cancelUrl?: string;
	/** How many of the plan, a positive integer; one by default. */
	readonly quantity?: number;
}

/** What `subscriptionCheckout` gives: the page to send the payer to. */
export interface SubscriptionCheckout {
	/** The id of the checkout at the gateway, not of the subscription it may start. */
	readonly id: string;
	readonly redirectUrl: string;
}

/** What `customerPortal` takes. */
export interface CustomerPortalRequest {
	/**
	 * The id of the customer at the gateway. It decides whose billing opens:
	 * read it from the caller's own record, never from the input.
	 */
	readonly customer: string;
	/** Where the page leads back to: an absolute `https:` URL (`http:` too for `localhost`, `127.0.0.1` and `[::1]`). */
	readonly returnUrl: string;
}

/** What `customerPortal` gives: a link to someone's billing, which asks for no other sign-in. */
export interface CustomerPortal {
	/** Send the customer there at once; never store it nor log it. */
	readonly redirectUrl: string;
	/** When the link stops working, when the gateway says it. */
	readonly expiresAt?: Date;
}

/** A webhook request, as `verifyWebhook` reads it: the shape of `@afora/core/adapters`. */
export interface PaymentWebhookRequest {
	/** A header by name, case-insensitive. */
	header(name: string): string | undefined;
	/** The body, byte for byte as it was received. */
	readonly body: Uint8Array;
	/** Seconds since the epoch; the clock of the core by default. */
	readonly now?: number;
	/**
	 * For a router: the route the request came in on, a method name or the
	 * name of a gateway. Without it the router tries each gateway.
	 */
	readonly route?: string;
}

/** A verified webhook, normalized. Every event carries its method. */
export type PaymentEvent =
	| {
			readonly type: "paid";
			/** The id of the event at the gateway: the key to process it once. */
			readonly id: string;
			readonly method: string;
			readonly paymentId: string;
			readonly amount: MoneyValue;
			readonly reference?: string;
			readonly endToEndId?: string;
			/**
			 * The connected account the event is of, at a gateway that has them;
			 * absent for one of the application's own account. What such an event
			 * holds, `reference` included, was chosen by that account.
			 */
			readonly account?: string;
	  }
	| {
			readonly type: "failed";
			readonly id: string;
			readonly method: string;
			readonly paymentId: string;
			readonly amount?: MoneyValue;
			readonly reference?: string;
			readonly account?: string;
	  }
	| {
			readonly type: "refunded";
			readonly id: string;
			readonly method: string;
			readonly paymentId: string;
			/** The amount of this refund. */
			readonly amount: MoneyValue;
			readonly refundId?: string;
			readonly reference?: string;
			readonly account?: string;
	  }
	| {
			/**
			 * `subscription.started`: it is active for the first time.
			 * `subscription.updated`: a renewal, a change of plan or of status,
			 * a cancellation scheduled or withdrawn.
			 * `subscription.payment_failed`: a payment of it failed, the first
			 * (its status is `"incomplete"`) or a renewal (`"past_due"`).
			 */
			readonly type:
				| "subscription.started"
				| "subscription.updated"
				| "subscription.payment_failed";
			readonly id: string;
			readonly method: string;
			/**
			 * The subscription as the event tells it. Events may arrive twice and
			 * out of order: `findSubscription` gives the current state.
			 */
			readonly subscription: Subscription;
			readonly account?: string;
	  }
	| {
			readonly type: "subscription.cancelled";
			readonly id: string;
			readonly method: string;
			readonly subscriptionId: string;
			readonly account?: string;
	  };

/** The type of a {@link PaymentEvent}. */
export type PaymentEventType = PaymentEvent["type"];

/** A capability a gateway may declare. */
export type PaymentCapability =
	| "capture"
	| "refund"
	| "subscribe"
	| "cancel"
	| "findSubscription"
	| "subscriptionCheckout"
	| "customerPortal"
	| "changeSubscription"
	| "verifyWebhook";

/** The optional capabilities a gateway implements, given to `paymentGatewayOf`. */
export interface PaymentCapabilities {
	/** Receives a checked payment and an amount at most the one authorized. */
	capture?(payment: Payment, amount: MoneyValue): Promise<Payment>;
	/** Receives a checked payment and a refund within what was captured, with its id. */
	refund?(
		payment: Payment,
		refund: { readonly amount: MoneyValue; readonly id: string },
	): Promise<Refund>;
	subscribe?(plan: string, customer: string): Promise<Subscription>;
	cancel?(subscriptionId: string): Promise<Subscription>;
	/** The subscription with this id as it is now, cancelled or not; throws `PaymentNotFound` when there is none. */
	findSubscription?(subscriptionId: string): Promise<Subscription>;
	/** Receives a checked request; keeps its `reference` where later events of the subscription find it. */
	subscriptionCheckout?(
		request: SubscriptionCheckoutRequest,
	): Promise<SubscriptionCheckout>;
	/** Receives a checked request; throws `PaymentCustomerNotFound` for a customer it does not know. */
	customerPortal?(request: CustomerPortalRequest): Promise<CustomerPortal>;
	/** Moves a subscription in force to another plan; throws `PaymentNotFound` when there is no such subscription or plan. */
	changeSubscription?(
		subscriptionId: string,
		plan: string,
	): Promise<Subscription>;
	/** Throws `InvalidWebhookSignature` of `@afora/core` for a request it does not trust. */
	verifyWebhook?(
		request: PaymentWebhookRequest,
	): Promise<readonly PaymentEvent[]>;
}

/** What the gateway's own `charge` gives back; `paymentGatewayOf` checks it. */
export interface ChargeResult {
	readonly id: string;
	readonly status: PaymentStatus;
	readonly instructions: unknown;
	readonly endToEndId?: string;
}

/** What `paymentGatewayOf` takes. */
export interface PaymentGatewaySettings<
	Methods extends readonly AnyPaymentMethod[],
> {
	/** An identifier: the name errors and the router report. */
	readonly name: string;
	/** The methods it takes, at least one. */
	readonly methods: Methods;
	/**
	 * Makes the charge, once the intent is checked: the amount, the currency
	 * against the method, the input against its blueprint (given parsed).
	 */
	charge(intent: PaymentIntent<Methods[number]["name"]>): Promise<ChargeResult>;
	/** The payment with this id; throws `PaymentNotFound` when there is none. */
	find(id: string): Promise<Payment>;
	/** The optional capabilities; one that is absent throws `PaymentCapabilityMissing`. */
	readonly capabilities?: PaymentCapabilities;
}

/**
 * The contract of a payment service: what an application binds as
 * `serviceOf<PaymentGateway>("payments")`. Made by `paymentGatewayOf` or
 * `paymentRouterOf`; every member exists, and a capability the gateway does
 * not declare throws `PaymentCapabilityMissing`.
 */
export interface PaymentGateway<
	Method extends AnyPaymentMethod = AnyPaymentMethod,
> {
	readonly name: string;
	/** The names of the methods it takes. */
	readonly methods: readonly Method["name"][];
	/** The capabilities it declares. */
	readonly capabilities: readonly PaymentCapability[];
	/** Whether it takes payments of `method`. */
	supports(method: string): boolean;
	/**
	 * Whether it declares `capability`; with `method`, whether a payment of
	 * that method has it (a router answers for the gateway of the method's
	 * route, a gateway for itself when it takes the method).
	 */
	has(capability: PaymentCapability, method?: string): boolean;
	/** The method declaration of `name`, or `undefined`. */
	methodOf(name: string): AnyPaymentMethod | undefined;
	/** Charges `intent.amount` by `intent.method`, and gives the instructions of that method. */
	charge<Name extends Method["name"]>(
		intent: ChargeIntent<
			Name,
			PaymentInputOf<Extract<Method, { readonly name: Name }>>
		>,
	): Promise<Charge<Extract<Method, { readonly name: Name }>>>;
	/** The payment with this id; throws `PaymentNotFound` when there is none. */
	find(id: string): Promise<Payment>;
	/** Captures an authorized payment, all of it or `amount`. */
	capture(payment: Payment, request?: CaptureRequest): Promise<Payment>;
	/** Refunds a payment, all that is left of it or `amount`. */
	refund(payment: Payment, request?: RefundRequest): Promise<Refund>;
	subscribe(plan: string, customer: string): Promise<Subscription>;
	cancel(subscriptionId: string): Promise<Subscription>;
	/**
	 * The subscription with this id as the gateway holds it now, cancelled or
	 * not; throws `PaymentNotFound` when there is none. On any event of a
	 * subscription, read it and store what it says: the order of the events
	 * no longer matters.
	 */
	findSubscription(subscriptionId: string): Promise<Subscription>;
	/**
	 * Opens a page of the gateway where someone subscribes to a plan and gives
	 * a way to pay. Nothing is subscribed yet, and the return to `returnUrl`
	 * proves nothing: the subscription counts when `subscription.started`
	 * arrives, with the `reference` given here.
	 */
	subscriptionCheckout(
		request: SubscriptionCheckoutRequest,
	): Promise<SubscriptionCheckout>;
	/**
	 * Makes a link to the page of the gateway where a customer changes the
	 * card or the plan, reads invoices and cancels. The link opens that
	 * billing with no other sign-in: take `customer` from the caller's own
	 * record, make the link when it is asked for, and do not store or log it.
	 * Throws `PaymentCustomerNotFound` for a customer the gateway does not know.
	 */
	customerPortal(request: CustomerPortalRequest): Promise<CustomerPortal>;
	/**
	 * Moves a subscription in force to another plan of the gateway, and gives
	 * it as it is then. How the rest of the period is charged is the gateway's.
	 * Take the subscription from the caller's own record, never from the input.
	 */
	changeSubscription(
		subscriptionId: string,
		plan: string,
	): Promise<Subscription>;
	/**
	 * Checks the signature of a webhook and gives its events, normalized; an
	 * event the gateway sends that the contract has no type for gives none.
	 *
	 * @throws `InvalidWebhookSignature` of `@afora/core` for a request it does not trust.
	 */
	verifyWebhook(
		request: PaymentWebhookRequest,
	): Promise<readonly PaymentEvent[]>;
}
