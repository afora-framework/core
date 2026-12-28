import type { JsonValue, UseCaseCompilation } from "@afora/core";
import {
	BooleanProperty,
	hasPlugin,
	isService,
	JsonProperty,
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import {
	formulaPlanOf,
	joinedFormulaOptions,
	useCaseTargetOf,
} from "@afora/core/experimental";
import type { Payment, PaymentGateway } from "@afora/payments";
import { Payments } from "@afora/payments";
import { type OrderableRecord, refused } from "./records";
import {
	exact,
	factoryOf,
	fields,
	giveBack,
	inputs,
	isOffered,
	load,
	metaOf,
	type Options,
	PRICED,
	type ProductsPlan,
	type ProductsRepository,
	priceOf,
	productsOf,
	type RunOptions,
	refuseIdempotent,
	sorted,
	type Target,
	take,
	tenantOf,
} from "./shared";

type Settings = Parameters<typeof useCasePluginOf>[1];
type Order = OrderableRecord & { readonly id: string };

interface OrdersRepository {
	findById(id: string): Promise<Order | undefined>;
	findMany(query: object): Promise<readonly Order[]>;
	update(order: Order): Promise<Order>;
}

const CALLER = fields(() => ({ userId: inputs.userId }));
const DAY = 24 * 60;

/** The keys of the order nobody gives: who asks for them would choose what is paid. */
export const ORDER_KEYS = [
	"customerId",
	"status",
	"lines",
	"total",
	"currency",
	"expiresAt",
	"paymentId",
	"instructions",
	"charge",
	"refunds",
	"paymentIssue",
	"paidAt",
	"cancelledAt",
	"refundedAt",
] as const;

/** Refuses an order whose keys an update could change around its methods. */
function checkOrder(target: Target): void {
	const open = ORDER_KEYS.filter((key) => target.changeKeys.includes(key));
	if (open.length > 0) {
		target.unavailable(
			`${open.map((key) => `"${key}"`).join(", ")} must not be in the change of the entity: the use cases of the order set them`,
		);
	}
}

/** The stock an order takes, and gives back. */
const STOCK = { "repository.cart.product": ["stock"] } as const;

/** The carts and the products of an order. */
function storeOf(target: Target, products: readonly string[]) {
	const carts = target.relation("cart");
	const cart = useCaseTargetOf(carts, "store");
	if (!hasPlugin(cart.entity, "cart")) {
		target.unavailable(
			`${cart.entityName}, the entity of "cart", needs the formula "cart"`,
		);
	}
	if (cart.scope?.context !== target.scope?.context) {
		target.unavailable(
			`its repository and that of ${cart.entityName} must have the same scope: an order is of the tenant of its cart`,
		);
	}
	return { carts, plan: productsOf(cart, products) };
}

/** Whether products are stocked decides if there is anything to give back. */
const returning =
	({ stocked }: ProductsPlan) =>
	async (order: Order, { dependencies }: RunOptions): Promise<void> => {
		if (!stocked) return;
		await giveBack(dependencies.products as ProductsRepository, order.lines);
	};

/** What the formulas of the order keep from its `create`, and what they fill there. */
function keptFromCreate(target: Target) {
	const parts = formulaPlanOf(target.entity)?.parts ?? [];
	const takes = parts.flatMap((part) =>
		part.kind === "operation" ? Object.keys(part.value) : [],
	);
	const { options, problem } = joinedFormulaOptions(parts, "create", {}, takes);
	if (problem !== undefined) target.unavailable(problem);
	return {
		omit: (options.omit ?? []) as readonly string[],
		values: (options.values ?? {}) as Readonly<Record<string, unknown>>,
	};
}

/** The other keys of the order, which whoever places it gives: an address, a note. */
function askedOf(
	target: Target,
	{ omit, values }: ReturnType<typeof keptFromCreate>,
) {
	return target.fields.filter((plan) => {
		if (
			plan.identity ||
			plan.plugin === "orderable" ||
			plan.key === "cart" ||
			plan.key === target.scope?.key ||
			factoryOf(plan.field)?.factory === "sequenceOf"
		) {
			return false;
		}
		if (Object.hasOwn(values, plan.key)) return false;
		if (omit.includes(plan.key)) {
			return plan.optional
				? false
				: target.unavailable(
						`its key "${plan.key}" is required, and a formula keeps it from the input: make it optional`,
					);
		}
		if (plan.plugin === undefined && plan.kind !== "entity" && !plan.convert) {
			return true;
		}
		return plan.optional
			? false
			: target.unavailable(
					`its key "${plan.key}" is required, and whoever places an order cannot give it: make it optional`,
				);
	});
}

const jobOf = (target: Target, name: "Expire" | "ReturnMoney"): string =>
	`${target.entityName.charAt(0).toLowerCase()}${target.entityName.slice(1)}${name}`;

/** The tenant of a job, which has no context of its own. */
const tenantInput = ({ scope }: Target): Record<string, string> =>
	scope === undefined ? {} : { tenant: `$context.${scope.context}` };

function minutesOf(target: Target, value: unknown = 30): number {
	return Number.isInteger(value) &&
		(value as number) >= 1 &&
		(value as number) <= 30 * DAY
		? (value as number)
		: target.unavailable("the option expiresIn is minutes, from 1 to 43200");
}

/** Takes the stock, copies the names and prices, and adds them up. */
const drafting =
	(plan: ProductsPlan, minutes: number) =>
	async (
		cart: {
			readonly lines: readonly { productId: string; quantity: number }[];
		},
		now: string,
		{ dependencies }: RunOptions,
	) => {
		const lines = sorted(cart.lines);
		if (lines.length === 0) refused("orderPlace", "The cart is empty.");
		const products = dependencies.products as ProductsRepository;
		if (plan.stocked) {
			for (const line of lines) {
				if (!(await take(products, line))) {
					refused(
						"orderPlace",
						`There is not enough of the product ${line.productId}.`,
					);
				}
			}
		}
		// Read once the stock is held, so the price is the one of the order.
		const found = new Map(
			(
				await products.findMany({
					where: { id: { in: lines.map(({ productId }) => productId) } },
					limit: lines.length,
				})
			).map((product) => [product.id, product]),
		);
		let total = 0;
		let currency: string | undefined;
		const priced = lines.map(({ productId, quantity }) => {
			const product = found.get(productId);
			if (product === undefined || !isOffered(product, now)) {
				return refused(
					"orderPlace",
					`The product ${productId} is not for sale.`,
				);
			}
			const price = priceOf(product, plan);
			currency ??= price.currency;
			if (price.currency !== currency) {
				refused("orderPlace", "An order holds products of one currency.");
			}
			if (price.amount < 0) {
				refused("orderPlace", `The product ${productId} has no valid price.`);
			}
			const amount = exact(price.amount * quantity);
			total = exact(total + amount);
			return {
				productId,
				name: String(product.name),
				unitPrice: price.amount,
				quantity,
				amount,
			};
		});
		if (total === 0) refused("orderPlace", "The order has nothing to pay.");
		return {
			lines: priced,
			total,
			currency,
			expiresAt: new Date(Date.parse(now) + minutes * 60_000).toISOString(),
		};
	};

/** Turns the cart of the caller into an order: one transaction, all of it or none. */
export const orderPlace = useCasePluginOf("orderPlace", {
	description:
		"Turns the cart of the caller into an order in one transaction: takes the stock, copies the prices, numbers the order and empties the cart.",
	requires: {
		actions: ["create"],
		plugins: ["orderable"],
		reads: STOCK,
		copies: { "repository.cart.product": PRICED },
	},
	compile: (target, { expiresIn, ...options }) => {
		checkOrder(target);
		const minutes = minutesOf(target, expiresIn);
		const { carts, plan } = storeOf(target, ["findMany"]);
		if (plan.stocked) storeOf(target, ["incrementMany"]);
		const cart = useCaseTargetOf(carts, "orderPlace");
		for (const action of ["findByHolder", "update"]) {
			if (!cart.actions.includes(action)) {
				target.unavailable(
					`the repository of "cart" lacks the action "${action}"`,
				);
			}
		}
		const kept = keptFromCreate(target);
		const asked = askedOf(target, kept);
		return {
			...metaOf(target, options, "OrderPlace"),
			context: CALLER,
			blueprint: fields(() =>
				Object.fromEntries(asked.map(({ input }) => [input.key, input.field])),
			),
			response: fields(() => ({ item: target.entity })),
			dependencies: {
				repository: target.repository,
				carts,
				products: plan.repository,
			},
			errors: [UseCaseEntityConflict],
			steps: [
				{
					run: "holder",
					fn: (userId: string) => `u:${userId}`,
					args: ["$context.userId"],
					as: "holder",
				},
				// Held until the end: a second call finds the cart empty. The lock
				// is also why the command must have a transaction.
				{
					find: "carts.findByHolder",
					args: ["$holder"],
					lock: true,
					as: "cart",
				},
				{
					run: "draft",
					fn: (cart: undefined | never, now: string, run: RunOptions) =>
						drafting(plan, minutes)(cart ?? { lines: [] }, now, run),
					args: ["$cart", "$now"],
					as: "draft",
				},
				{
					build: target.entity,
					values: {
						// As they are, though a text starts with "$".
						...Object.fromEntries(
							Object.entries(kept.values).map(([key, value]) => [
								key,
								{ literal: value },
							]),
						),
						...tenantOf(target),
						...Object.fromEntries(
							asked.map(({ key, input }) => [key, `$input.${input.key}`]),
						),
						customerId: "$context.userId",
						status: "pending",
						lines: "$draft.lines",
						total: "$draft.total",
						currency: "$draft.currency",
						expiresAt: "$draft.expiresAt",
					},
					as: "order",
				},
				{ create: "repository", value: "$order", as: "saved" },
				{ invoke: "$cart", method: "empty" },
				{ update: "carts", value: "$cart" },
				{
					enqueue: jobOf(target, "Expire"),
					input: { id: "$saved.id", ...tenantInput(target) },
					at: "$saved.expiresAt",
				},
				{ return: { item: "$saved" } },
			],
		};
	},
});

/** The order of `$input.id`, only for the caller who placed it. */
const own = (lock = false) => [
	...load(lock),
	{
		ensure: "equals",
		value: "$item.customerId",
		other: "$context.userId",
		error: UseCaseEntityNotFound,
	},
];

/** The last orders of the caller. */
export const orderMine = useCasePluginOf("orderMine", {
	description: "The last 100 orders of the caller, the newest first.",
	requires: {
		actions: ["findMany"],
		plugins: ["orderable"],
		reads: { repository: ["customerId"] },
	},
	compile: (target, options) => ({
		...metaOf(target, options, "OrderMine"),
		context: CALLER,
		blueprint: fields(() => ({})),
		response: fields(() => ({ items: listOf(target.entity) })),
		dependencies: { repository: target.repository },
		steps: [
			{
				find: "repository.findMany",
				args: [
					{
						where: { customerId: "$context.userId" },
						orderBy: [{ key: "createdAt", direction: "desc" }],
						limit: 100,
					},
				],
				as: "items",
			},
			{ return: { items: "$items" } },
		],
	}),
});

/** An order of the caller. */
export const orderMineGet = useCasePluginOf("orderMineGet", {
	description: "The order of an id, for the caller who placed it.",
	requires: { actions: ["findById"], plugins: ["orderable"] },
	compile: (target, options) => ({
		...metaOf(target, options, "OrderMineGet"),
		context: CALLER,
		blueprint: fields(() => ({ id: target.field("id").field })),
		response: fields(() => ({ item: target.entity })),
		dependencies: { repository: target.repository },
		errors: [UseCaseEntityNotFound],
		steps: [...own(), { return: { item: "$item" } }],
	}),
});

/** What cancels an order, on the row it holds: the stock goes back in the same write. */
const cancelling = (target: Target, options: Options, verb: string) => {
	const { plan } = storeOf(target, ["incrementMany"]);
	return {
		base: {
			...metaOf(target, options, verb),
			dependencies: {
				repository: target.repository,
				products: plan.repository,
			},
		},
		steps: (when?: object) =>
			[
				// Refuses an order that is not pending, so the stock goes back once.
				{ invoke: "$item", method: "cancel", args: ["$now"] },
				{ run: "giveBack", fn: returning(plan), args: ["$item"] },
				{ update: "repository", value: "$item", as: "saved" },
			].map((step) => (when === undefined ? step : { ...step, when })),
	};
};

/** Cancels an order of the caller that is not paid. */
export const orderCancel = useCasePluginOf("orderCancel", {
	description:
		"Cancels an order of the caller that is not paid, and gives its stock back.",
	requires: {
		actions: ["findById", "update"],
		plugins: ["orderable"],
		reads: STOCK,
	},
	compile: (target, options) => {
		const { base, steps } = cancelling(target, options, "OrderCancel");
		return {
			...base,
			context: CALLER,
			blueprint: fields(() => ({ id: target.field("id").field })),
			response: fields(() => ({ item: target.entity })),
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [...own(true), ...steps(), { return: { item: "$saved" } }],
		} as UseCaseCompilation;
	},
});

/** What a job of an order is given. */
const jobFields = (target: Target) => ({
	id: target.field("id").field,
	...(target.scope === undefined
		? {}
		: { tenant: target.field(target.scope.key).input.field }),
});

/** Lets only a job in: called otherwise, there is nothing. */
const onlyJob = {
	ensure: "exists",
	value: "$delivery.id",
	error: UseCaseEntityNotFound,
} as const;

/** Cancels an order whose time to pay is over: the run of its job. */
export const orderExpire = useCasePluginOf("orderExpire", {
	description:
		"Cancels an order whose time to pay is over and gives its stock back: the run of its job, refused when called otherwise.",
	requires: {
		actions: ["findById", "update"],
		plugins: ["orderable"],
		reads: STOCK,
	},
	compile: (target, options) => {
		const { base, steps } = cancelling(target, options, "OrderExpire");
		return {
			...base,
			blueprint: fields(() => jobFields(target)),
			response: fields(() => ({ expired: BooleanProperty })),
			errors: [UseCaseEntityNotFound],
			steps: [
				onlyJob,
				...load(true),
				{
					run: "isDue",
					// Paid, cancelled or not yet due: the job has nothing to do.
					fn: (order: Order, now: string) =>
						order.status === "pending" &&
						Date.parse(order.expiresAt) <= Date.parse(now),
					args: ["$item", "$now"],
					as: "due",
				},
				...steps({ eq: ["$due", true] }),
				{ return: { expired: "$due" } },
			],
		} as UseCaseCompilation;
	},
});

const paymentsOf = ({ dependencies }: RunOptions): PaymentGateway =>
	dependencies.payments as PaymentGateway;

/** The payments that can no longer be the one of an order: it is charged again. */
const OVER: ReadonlySet<Payment["status"]> = new Set([
	"failed",
	"cancelled",
	"refunded",
]);

/** What a charge of an order is told apart by: one that is made again is another. */
const referenceOf = (id: string, attempt: number): string =>
	attempt === 1 ? id : `${id}_${attempt}`;

/** Asks the gateway to charge an order of the caller. */
export const orderPay = useCasePluginOf("orderPay", {
	description:
		"Charges the total of an order of the caller at the gateway, and gives what the payer does next; again, it gives the same while that charge can be paid.",
	requires: { actions: ["findById", "update"], plugins: ["orderable"] },
	compile: (target, { method = "card", returnUrl, payments, ...options }) => {
		checkOrder(target);
		refuseIdempotent(target, options);
		if (method !== "card" && method !== "pix") {
			target.unavailable('the option method is "card" or "pix"');
		}
		if (method === "card" && typeof returnUrl !== "string") {
			target.unavailable(
				"the option returnUrl must say where the payer returns to: a card is paid on a page of the gateway",
			);
		}
		const charge = async (
			order: Order,
			now: string,
			run: RunOptions,
		): Promise<JsonValue> => {
			if (order.status !== "pending") {
				refused("orderPay", `The order is ${order.status}.`);
			}
			const left = Date.parse(order.expiresAt) - Date.parse(now);
			if (left <= 0) refused("orderPay", "The time to pay the order is over.");
			if (order.instructions !== undefined && order.paymentId !== undefined) {
				const known = await paymentsOf(run).find(order.paymentId);
				if (!OVER.has(known.status)) return order.instructions as JsonValue;
			}
			// A payer may still pay the one before: the webhook gives one of the two back.
			const attempt = (order.charge ?? 0) + 1;
			const charged = await paymentsOf(run).charge({
				method,
				amount: { amount: order.total, currency: order.currency },
				reference: referenceOf(order.id, attempt),
				input:
					method === "card"
						? { returnUrl }
						: { expiresIn: Math.max(1, Math.floor(left / 1000)) },
			} as never);
			const instructions = JSON.parse(
				JSON.stringify(charged.instructions),
			) as JsonValue;
			order.charged(charged.id, instructions, attempt);
			await (run.dependencies.repository as OrdersRepository).update(order);
			return instructions;
		};
		return {
			...metaOf(target, options, "OrderPay"),
			context: CALLER,
			blueprint: fields(() => ({ id: target.field("id").field })),
			response: fields(() => ({ instructions: JsonProperty })),
			dependencies: {
				repository: target.repository,
				payments: isService(payments) ? payments : Payments,
			},
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				...own(true),
				{
					run: "charge",
					fn: charge,
					args: ["$item", "$now"],
					as: "instructions",
				},
				{ return: { instructions: "$instructions" } },
			],
		} as UseCaseCompilation;
	},
});

/** The texts at a path of a body, where `*` is each item of a list. */
function textsAt(body: unknown, path: string): string[] {
	let values: unknown[] = [body];
	for (const segment of path.split(".")) {
		values = values.flatMap((value) => {
			if (typeof value !== "object" || value === null) return [];
			if (segment === "*") return Array.isArray(value) ? value : [];
			return Object.hasOwn(value, segment)
				? [(value as Record<string, unknown>)[segment]]
				: [];
		});
	}
	return values.filter(
		(value): value is string => typeof value === "string" && value !== "",
	);
}

/** Where a webhook of `@afora/payments` says the payment: Stripe, then Pix, then the one in memory. */
const PATHS = [
	"data.object.metadata.payment",
	"data.object.id",
	"pix.*.txid",
	"events.*.paymentId",
];
/** The most payments one webhook settles. */
const MAX_PAYMENTS = 100;

/**
 * The id of the refund `attempt` of a payment: the same however many times it
 * is asked for, so the gateway makes one, and another after one it failed.
 */
async function refundIdOf(paymentId: string, attempt: number): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify([paymentId, attempt])),
	);
	return [...new Uint8Array(digest)]
		.slice(0, 16)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

const named = (error: unknown, ...names: readonly string[]): boolean =>
	error instanceof Error && names.includes(error.name);
const isNotFound = (error: unknown): boolean => named(error, "PaymentNotFound");

/** Says on the order that `paymentId` was given back, with its products when that was asked for. */
async function returned(
	order: Order,
	paymentId: string,
	plan: ProductsPlan,
	now: string,
	run: RunOptions,
): Promise<boolean> {
	const refund = order.refundOf(paymentId);
	const isOwn = order.status === "paid" && order.paymentId === paymentId;
	if (refund?.status === "refunded" || (refund === undefined && !isOwn)) {
		return false;
	}
	order.keepRefund(paymentId, { status: "refunded" });
	if (isOwn) {
		order.refund(now);
		if (refund?.restock) await returning(plan)(order, run);
	} else order.flag(`The payment ${paymentId} was refunded.`);
	return true;
}

/** What a payment did to an order. */
type Outcome = "paid" | "refunded" | "mismatch" | "late" | "none";

/** What came of a payment, and whether its money is to be given back. */
interface Settled {
	readonly outcome: Outcome;
	readonly refund: boolean;
}

/**
 * Applies a payment to its order, whose row is held. It is read here, so of
 * two webhooks at once the second one to hold the row decides on what the
 * gateway says by then. Money to give back is only written down: a job asks
 * the gateway for it, once this is stored.
 */
async function settle(
	plan: ProductsPlan,
	order: Order | undefined,
	paymentId: string,
	now: string,
	run: RunOptions,
): Promise<Settled> {
	const none: Settled = { outcome: "none", refund: false };
	if (order === undefined) return none;
	const orders = run.dependencies.repository as OrdersRepository;
	const payments = paymentsOf(run);
	const payment = await payments.find(paymentId);
	if (payment.status === "refunded") {
		if (!(await returned(order, payment.id, plan, now, run))) {
			if (order.status !== "cancelled" || order.refundOf(payment.id)) {
				return none;
			}
			// Paid after it was cancelled, and given back at the gateway.
			order.keepRefund(payment.id, { status: "refunded" });
			order.flag(`The payment ${payment.id} was refunded.`);
		}
		await orders.update(order);
		return { outcome: "refunded", refund: false };
	}
	if (payment.status !== "paid" || order.refundOf(payment.id)) return none;
	if (order.status === "pending") {
		const fits =
			payment.amount.currency === order.currency &&
			payment.amount.amount === order.total &&
			payment.captured.currency === order.currency &&
			payment.captured.amount === order.total;
		if (fits) order.pay(payment.id, now);
		else {
			order.keepRefund(payment.id, { status: "unrefunded" });
			order.flag(
				`The payment ${payment.id} is of another amount or currency than the order, and must be refunded by hand or with orderRefund.`,
			);
		}
		await orders.update(order);
		return { outcome: fits ? "paid" : "mismatch", refund: false };
	}
	if (order.paymentId === payment.id && order.status !== "cancelled") {
		return none;
	}
	// Cancelled first, or paid by another payment: the money goes back.
	const refund = payments.has("refund", payment.method);
	order.keepRefund(payment.id, {
		status: refund ? "requested" : "unrefunded",
	});
	order.flag(
		`The payment ${payment.id} came when the order was ${order.status}, and ${refund ? "is to be refunded" : "must be refunded by hand"}.`,
	);
	await orders.update(order);
	return { outcome: "late", refund };
}

/** Enqueues the job that gives back the money an order says. */
const returnMoney = (target: Target, id: string, paymentId: string) => ({
	enqueue: jobOf(target, "ReturnMoney"),
	input: { id, paymentId, ...tenantInput(target) },
});

/**
 * Gives back the money of a payment an order says is to be: the run of its
 * job. The order said so before, in a transaction that ended, so whatever
 * interrupts this is done again with the same id.
 */
export const orderReturnMoney = useCasePluginOf("orderReturnMoney", {
	description:
		"Asks the gateway for a refund an order was told to make: the run of its job, refused when called otherwise.",
	requires: {
		actions: ["findById", "update"],
		plugins: ["orderable"],
		reads: STOCK,
	},
	compile: (target, { payments, ...options }) => {
		checkOrder(target);
		const { plan } = storeOf(target, ["incrementMany"]);
		const give = async (
			order: Order,
			paymentId: string,
			now: string,
			run: RunOptions,
		): Promise<boolean> => {
			const asked = order.refundOf(paymentId);
			// The webhook came first, or it was asked for twice.
			if (asked?.status !== "requested") return false;
			const gateway = paymentsOf(run);
			const orders = run.dependencies.repository as OrdersRepository;
			let made: boolean;
			let attempt = asked.attempt;
			try {
				const payment = await gateway.find(paymentId);
				made = payment.status === "refunded";
				if (!made) {
					const refund = await gateway.refund(payment, {
						id: await refundIdOf(paymentId, attempt),
					});
					made = refund.status !== "failed";
					// Only then: with another id, the gateway could give it back twice.
					if (!made) attempt += 1;
				}
			} catch (error) {
				// Refused for good. Anything else is tried again by the job.
				if (
					!named(
						error,
						"PaymentDeclined",
						"InvalidPaymentRequest",
						"PaymentCapabilityMissing",
						"PaymentMethodNotSupported",
						"PaymentNotFound",
					)
				) {
					throw error;
				}
				made = false;
			}
			if (made) await returned(order, paymentId, plan, now, run);
			else {
				order.keepRefund(paymentId, { status: "unrefunded", attempt });
				order.flag(
					`The gateway did not refund the payment ${paymentId}: refund it by hand, or ask again with orderRefund.`,
				);
			}
			await orders.update(order);
			return made;
		};
		return {
			...metaOf(target, options, "OrderReturnMoney"),
			blueprint: fields(() => ({
				...jobFields(target),
				paymentId: StringProperty,
			})),
			response: fields(() => ({ refunded: BooleanProperty })),
			dependencies: {
				repository: target.repository,
				products: plan.repository,
				payments: isService(payments) ? payments : Payments,
			},
			errors: [UseCaseEntityNotFound],
			steps: [
				onlyJob,
				...load(true),
				{
					run: "give",
					fn: give,
					args: ["$item", "$input.paymentId", "$now"],
					as: "refunded",
				},
				{ return: { refunded: "$refunded" } },
			],
		} as UseCaseCompilation;
	},
});

/** Marks orders paid from the webhook of the gateway. */
export const orderPaid = useCasePluginOf("orderPaid", {
	description:
		"The webhook of the gateway: reads which payments it is about, asks the gateway for each, and marks its order paid once.",
	requires: {
		actions: ["findById", "findMany", "update"],
		plugins: ["orderable"],
		reads: { ...STOCK, repository: ["paymentId"] },
	},
	compile: (target, { webhook = PATHS, payments, ...options }) => {
		checkOrder(target);
		if (
			!Array.isArray(webhook) ||
			webhook.length === 0 ||
			webhook.some((path) => typeof path !== "string" || path === "")
		) {
			target.unavailable(
				'the option webhook is a list of the paths of the payment id in the body, as "data.object.id"',
			);
		}
		const { plan } = storeOf(target, ["incrementMany"]);
		const paths = webhook as readonly string[];
		const keys = [...new Set(paths.map((path) => path.split(".")[0] ?? ""))];
		const Id = fields(() => ({ id: target.field("id").field }));

		/** The order a reference names, for its first charge or for a later one. */
		const referredBy = async (
			reference: string | undefined,
			orders: OrdersRepository,
		): Promise<string | undefined> => {
			const later = /^(.+)_\d+$/.exec(reference ?? "")?.[1];
			for (const id of [reference, later]) {
				if (id === undefined || Id.safeParse({ id }).issues) continue;
				const order = await orders.findById(id);
				if (order !== undefined) return order.id;
			}
			return undefined;
		};

		/** The payments the body names that the gateway knows, each with the order it is of. */
		const read = async (body: unknown, run: RunOptions) => {
			// The first path that finds something: a refund names its payment, and itself.
			const ids = paths
				.map((path) => textsAt(body, path))
				.find((texts) => texts.length > 0);
			const orders = run.dependencies.repository as OrdersRepository;
			const found: { paymentId: string; orderId: string }[] = [];
			const unique = [...new Set(ids)];
			if (unique.length > MAX_PAYMENTS) {
				refused("orderPaid", `A webhook settles ${MAX_PAYMENTS} payments.`);
			}
			for (const id of unique) {
				let payment: Payment;
				try {
					payment = await paymentsOf(run).find(id);
				} catch (error) {
					// Of another application, or no payment: nothing to do here.
					if (isNotFound(error)) continue;
					throw error;
				}
				const [order] = await orders.findMany({
					where: { paymentId: payment.id },
					limit: 1,
				});
				const orderId =
					order?.id ?? (await referredBy(payment.reference, orders));
				if (orderId !== undefined) {
					found.push({ paymentId: payment.id, orderId });
				}
			}
			return found.sort((a, b) =>
				a.orderId < b.orderId ? -1 : a.orderId > b.orderId ? 1 : 0,
			);
		};
		return {
			...metaOf(target, options, "OrderPaid"),
			blueprint: fields(() =>
				Object.fromEntries(keys.map((key) => [key, optionalOf(JsonProperty)])),
			),
			response: fields(() => ({ outcomes: listOf(StringProperty) })),
			dependencies: {
				repository: target.repository,
				products: plan.repository,
				payments: isService(payments) ? payments : Payments,
			},
			errors: [UseCaseEntityConflict],
			steps: [
				{ run: "read", fn: read, args: ["$input"], as: "found" },
				{
					each: "$found",
					item: "one",
					limit: MAX_PAYMENTS,
					steps: [
						{
							find: "repository.findById",
							args: ["$one.orderId"],
							lock: true,
							as: "order",
						},
						{
							run: "settle",
							fn: (
								order: Order | undefined,
								paymentId: string,
								now: string,
								run: RunOptions,
							) => settle(plan, order, paymentId, now, run),
							args: ["$order", "$one.paymentId", "$now"],
							as: "settled",
						},
						{
							...returnMoney(target, "$one.orderId", "$one.paymentId"),
							when: { eq: ["$settled.refund", true] },
						},
					],
					collect: "$settled.outcome",
					as: "outcomes",
				},
				{ return: { outcomes: "$outcomes" } },
			],
		} as UseCaseCompilation;
	},
});

/** Asks for the money of an order to go back, whole. */
export const orderRefund = useCasePluginOf("orderRefund", {
	description:
		"Asks for the refund of a paid order, whole: a job makes it at the gateway, and the order is then refunded; with restock, its products go back to the stock.",
	requires: { actions: ["findById", "update"], plugins: ["orderable"] },
	compile: (target, { payments, ...options }) => {
		checkOrder(target);
		const ask = (
			order: Order,
			{
				restock = false,
				paymentId = order.paymentId,
			}: { readonly restock?: boolean; readonly paymentId?: string },
			run: RunOptions,
		): string => {
			const known =
				paymentId === undefined ? undefined : order.refundOf(paymentId);
			const isOwn = order.status === "paid" && paymentId === order.paymentId;
			if (
				paymentId === undefined ||
				known?.status === "refunded" ||
				(known === undefined && !isOwn)
			) {
				return refused(
					"orderRefund",
					`The order is ${order.status}, and has no such payment to refund.`,
				);
			}
			if (!paymentsOf(run).has("refund")) {
				refused("orderRefund", "The gateway makes no refunds.");
			}
			if (restock && !isOwn) {
				refused("orderRefund", "Only the payment of the order has products.");
			}
			order.keepRefund(paymentId, {
				status: "requested",
				restock: restock || known?.restock === true,
			});
			return paymentId;
		};
		return {
			...metaOf(target, options, "OrderRefund"),
			blueprint: fields(() => ({
				id: target.field("id").field,
				restock: optionalOf(BooleanProperty),
				/** Another payment than that of the order, which `paymentIssue` names. */
				paymentId: optionalOf(StringProperty),
			})),
			response: fields(() => ({ item: target.entity })),
			dependencies: {
				repository: target.repository,
				payments: isService(payments) ? payments : Payments,
			},
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				...load(true),
				{ run: "ask", fn: ask, args: ["$item", "$input"], as: "asked" },
				{ update: "repository", value: "$item", as: "saved" },
				returnMoney(target, "$saved.id", "$asked"),
				{ return: { item: "$saved" } },
			],
		} as UseCaseCompilation;
	},
} satisfies Settings);
