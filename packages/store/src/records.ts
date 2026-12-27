import {
	blueprintOf,
	enumOf,
	optionalOf,
	recordOf,
	recordPluginOf,
	UseCaseEntityConflict,
} from "@afora/core";

/** The most lines of a cart, and so of an order. */
export const MAX_LINES = 100;
/** The most units of one product in a cart. */
export const MAX_QUANTITY = 9999;

/**
 * Refuses what the state of the store does not allow: a
 * `UseCaseEntityConflict`, which every output answers with a 409.
 */
export function refused(source: string, message: string): never {
	throw new UseCaseEntityConflict({ source, message });
}

const now = (): string => new Date().toISOString();

/** What `sellable` adds: since when it is for sale, and an earlier price to show. */
export class SellableRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The price before, in the minor unit of the currency of `price`: shown, never charged. */
		compareAtPrice: optionalOf(ctx.integer({ min: 0 })),
		/** Since when it is for sale; absent for one that is not. */
		offeredAt: ctx.optional.dateTime,
	})),
	{ change: ["compareAtPrice"] },
) {
	/** Puts it on sale now; one that already is keeps its date. */
	offer(at: string = now()): this {
		return this.offeredAt === undefined ? this.set("offeredAt", at) : this;
	}

	/** Takes it off sale. */
	withdraw(): this {
		return this.set("offeredAt", undefined);
	}
}

/** A date of offer and an earlier price, with `offer` and `withdraw`. */
export const Sellable = recordPluginOf("sellable", SellableRecord, {
	description: "Since when it is for sale, and an earlier price to show.",
});

/** What `stocked` adds: no key, only that its `stock` is taken and given back by atomic writes. */
export class StockedRecord extends recordOf(blueprintOf(() => ({}))) {}

/** Tells an entity whose stock an order reserves. */
export const Stocked = recordPluginOf("stocked", StockedRecord, {
	description: "Its stock is taken and given back by atomic writes.",
});

/** One product of a cart, and how many. */
export const CartLine = blueprintOf((ctx) => ({
	productId: ctx.string,
	quantity: ctx.integer({ min: 1, max: MAX_QUANTITY }),
}));

/** What `cart` adds: who holds it, and its lines, with no price in them. */
export class CartRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** `u:` and the id of a caller, or `g:` and the hash of an anonymous key. */
		holder: ctx.string,
		lines: ctx.listOf(CartLine, { maxItems: MAX_LINES }),
	})),
	{ unique: ["holder"], sensitive: ["holder"] },
) {
	/** Sets how many of a product it has; 0 takes the product out. */
	put(productId: string, quantity: number): this {
		const lines = this.lines.map((line) => ({ ...line }));
		const known = lines.find((line) => line.productId === productId);
		if (quantity === 0) {
			return this.set(
				"lines",
				lines.filter((line) => line !== known),
			);
		}
		if (known) known.quantity = quantity;
		else if (lines.length >= MAX_LINES) {
			refused("cart", `A cart holds at most ${MAX_LINES} products.`);
		} else lines.push({ productId, quantity });
		return this.set("lines", lines);
	}

	/** Adds the lines of another cart to its own, up to the most a cart holds. */
	merge(from: readonly { productId: string; quantity: number }[]): this {
		for (const { productId, quantity } of from) {
			const held =
				this.lines.find((line) => line.productId === productId)?.quantity ?? 0;
			this.put(productId, Math.min(held + quantity, MAX_QUANTITY));
		}
		return this;
	}

	/** Takes every line out. */
	empty(): this {
		return this.set("lines", []);
	}
}

/** The holder and the lines of a cart. */
export const Cart = recordPluginOf("cart", CartRecord, {
	description: "Who holds the cart, and its products with how many of each.",
});

/** The states of an order. */
export const OrderStatus = enumOf([
	"pending",
	"paid",
	"cancelled",
	"refunded",
] as const);

/** One product of an order, with its name and price as they were. */
export const OrderLine = blueprintOf((ctx) => ({
	productId: ctx.string,
	name: ctx.string,
	/** In the minor unit of the currency of the order. */
	unitPrice: ctx.integer({ min: 0 }),
	quantity: ctx.integer({ min: 1, max: MAX_QUANTITY }),
	/** `unitPrice` times `quantity`. */
	amount: ctx.integer({ min: 0 }),
}));

/** Money of an order to give back: asked for here first, and then of the gateway. */
export const OrderRefund = blueprintOf((ctx) => ({
	paymentId: ctx.string,
	/** `unrefunded` is one the gateway did not make, or that nobody asked for yet. */
	status: enumOf(["requested", "refunded", "unrefunded"] as const),
	/** Whether the products go back to the stock with it. */
	restock: ctx.boolean,
	/** Which refund this is of the payment: the next one after each the gateway failed. */
	attempt: ctx.integer({ min: 1 }),
}));

/**
 * What `orderable` adds. None of its keys is one an input changes: the methods
 * move the status, `pending` to `paid` or `cancelled` and `paid` to
 * `refunded`, and refuse any other move.
 */
export class OrderableRecord extends recordOf(
	blueprintOf((ctx) => ({
		/** The id of the caller who placed it. */
		customerId: ctx.string,
		status: OrderStatus,
		lines: ctx.listOf(OrderLine, { minItems: 1, maxItems: MAX_LINES }),
		/** The sum of the lines, in the minor unit of `currency`. */
		total: ctx.integer({ min: 0 }),
		currency: ctx.string,
		/** When it is cancelled if it is still not paid. */
		expiresAt: ctx.dateTime,
		/** The payment at the gateway. */
		paymentId: ctx.optional.string,
		/** What the gateway asks the payer to do. */
		instructions: ctx.optional.json,
		/** Which charge `paymentId` is: another is made when one can no longer be paid. */
		charge: optionalOf(ctx.integer({ min: 1 })),
		refunds: optionalOf(ctx.listOf(OrderRefund)),
		/** What became of each payment that did not pay it, a line each. */
		paymentIssue: ctx.optional.string,
		paidAt: ctx.optional.dateTime,
		cancelledAt: ctx.optional.dateTime,
		refundedAt: ctx.optional.dateTime,
	})),
	{ sensitive: ["instructions"] },
) {
	/** Keeps the charge the payer is asked to pay. */
	charged(paymentId: string, instructions: unknown, charge = 1): this {
		return this.from("pending")
			.set("paymentId", paymentId)
			.set("charge", charge)
			.set("instructions", instructions as never);
	}

	/** Marks it paid by `paymentId`. */
	pay(paymentId: string, at: string = now()): this {
		return this.from("pending")
			.set("paymentId", paymentId)
			.set("instructions", undefined)
			.set("status", "paid")
			.set("paidAt", at);
	}

	/** Cancels it before it is paid. */
	cancel(at: string = now()): this {
		return this.from("pending")
			.set("instructions", undefined)
			.set("status", "cancelled")
			.set("cancelledAt", at);
	}

	/** Marks a paid one refunded. */
	refund(at: string = now()): this {
		return this.from("paid").set("status", "refunded").set("refundedAt", at);
	}

	/** Adds what became of a payment that did not pay it; the status stays. */
	flag(issue: string): this {
		const known = this.paymentIssue?.split("\n") ?? [];
		return known.includes(issue)
			? this
			: this.set("paymentIssue", [...known, issue].join("\n"));
	}

	/** What is known of giving `paymentId` back. */
	refundOf(paymentId: string) {
		return this.refunds?.find((refund) => refund.paymentId === paymentId);
	}

	/** Keeps what became of giving `paymentId` back, or that it was asked for. */
	keepRefund(
		paymentId: string,
		change: {
			readonly status: "requested" | "refunded" | "unrefunded";
			readonly restock?: boolean;
			readonly attempt?: number;
		},
	): this {
		const known = this.refundOf(paymentId);
		const others = (this.refunds ?? []).filter(
			(refund) => refund.paymentId !== paymentId,
		);
		return this.set("refunds", [
			...others,
			{ paymentId, restock: false, attempt: 1, ...known, ...change },
		] as never);
	}

	private from(status: "pending" | "paid"): this {
		return this.status === status
			? this
			: refused(
					"orderable",
					`The order is ${this.status}, and this needs one that is ${status}.`,
				);
	}
}

/** The lines, the total and the status of an order. */
export const Orderable = recordPluginOf("orderable", OrderableRecord, {
	description:
		"The lines with their prices as they were, the total and the status of an order.",
});
