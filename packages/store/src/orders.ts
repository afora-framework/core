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
import { useCaseTargetOf } from "@afora/core/experimental";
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
	type ProductsPlan,
	type ProductsRepository,
	priceOf,
	productsOf,
	type RunOptions,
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

/** The carts and the products of an order. */
function storeOf(target: Target, products: readonly string[]) {
	const carts = target.relation("cart");
	const cart = useCaseTargetOf(carts, "store");
	if (!hasPlugin(cart.entity, "cart")) {
		target.unavailable(
			`${cart.entityName}, the entity of "cart", needs the formula "cart"`,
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

/** The other keys of the order, which whoever places it gives: an address, a note. */
function askedOf(target: Target) {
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

const jobOf = (target: Target): string =>
	`${target.entityName.charAt(0).toLowerCase()}${target.entityName.slice(1)}Expire`;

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
	requires: { actions: ["create"], plugins: ["orderable"] },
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
		const asked = askedOf(target);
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
					enqueue: jobOf(target),
					input: {
						id: "$saved.id",
						...(target.scope === undefined
							? {}
							: { tenant: `$context.${target.scope.context}` }),
					},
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
	requires: { actions: ["findMany"], plugins: ["orderable"] },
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
	requires: { actions: ["findById", "update"], plugins: ["orderable"] },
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

/** Cancels an order whose time to pay is over: the run of its job. */
export const orderExpire = useCasePluginOf("orderExpire", {
	description:
		"Cancels an order whose time to pay is over and gives its stock back: the run of its job, refused when called otherwise.",
	requires: { actions: ["findById", "update"], plugins: ["orderable"] },
	compile: (target, options) => {
		const { base, steps } = cancelling(target, options, "OrderExpire");
		return {
			...base,
			blueprint: fields(() => ({
				id: target.field("id").field,
				...(target.scope === undefined
					? {}
					: { tenant: target.field(target.scope.key).input.field }),
			})),
			response: fields(() => ({ expired: BooleanProperty })),
			errors: [UseCaseEntityNotFound],
			steps: [
				{
					ensure: "exists",
					value: "$delivery.id",
					error: UseCaseEntityNotFound,
				},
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

/** Asks the gateway to charge an order of the caller. */
export const orderPay = useCasePluginOf("orderPay", {
	description:
		"Charges the total of an order of the caller at the gateway, and gives what the payer does next; again, it gives the same.",
	requires: { actions: ["findById", "update"], plugins: ["orderable"] },
	compile: (target, { method = "card", returnUrl, payments, ...options }) => {
		checkOrder(target);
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
			if (order.instructions !== undefined) {
				return order.instructions as JsonValue;
			}
			const charged = await paymentsOf(run).charge({
				method,
				amount: { amount: order.total, currency: order.currency },
				reference: order.id,
				input:
					method === "card"
						? { returnUrl }
						: { expiresIn: Math.max(1, Math.floor(left / 1000)) },
			} as never);
			const instructions = JSON.parse(
				JSON.stringify(charged.instructions),
			) as JsonValue;
			order.charged(charged.id, instructions);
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

/** The id of a refund made for `of`: the same each time, so the gateway makes one. */
async function refundIdOf(of: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(of),
	);
	return [...new Uint8Array(digest)]
		.slice(0, 16)
		.map((byte) => byte.toString(16).padStart(2, "0"))
		.join("");
}

const isNotFound = (error: unknown): boolean =>
	error instanceof Error && error.name === "PaymentNotFound";

/**
 * Gives a payment back unless the gateway says it was: read again here, on
 * the held row of the order, so of two calls at once the second sees it.
 */
async function refundOnce(
	payments: PaymentGateway,
	paymentId: string,
): Promise<boolean> {
	const payment = await payments.find(paymentId);
	if (payment.status === "refunded") return true;
	if (payment.status !== "paid") return false;
	const refund = await payments.refund(payment, {
		id: await refundIdOf(paymentId),
	});
	return refund.status !== "failed";
}

/** What a payment did to an order. */
type Outcome = "paid" | "refunded" | "mismatch" | "late" | "none";

/**
 * Applies a payment, as the gateway tells it, to its order, whose row is
 * held. The status decides, so the same payment told twice pays once.
 */
async function settle(
	order: Order | undefined,
	payment: Payment,
	now: string,
	run: RunOptions,
): Promise<Outcome> {
	if (order === undefined) return "none";
	const orders = run.dependencies.repository as OrdersRepository;
	if (payment.status === "refunded") {
		if (order.status !== "paid" || order.paymentId !== payment.id) {
			return "none";
		}
		order.refund(now);
		await orders.update(order);
		return "refunded";
	}
	if (payment.status !== "paid") return "none";
	if (order.status === "pending") {
		const fits =
			payment.amount.currency === order.currency &&
			payment.amount.amount === order.total &&
			payment.captured.currency === order.currency &&
			payment.captured.amount === order.total;
		if (fits) order.pay(payment.id, now);
		else {
			order.flag(
				`The payment ${payment.id} is of another amount or currency than the order.`,
			);
		}
		await orders.update(order);
		return fits ? "paid" : "mismatch";
	}
	if (order.status !== "cancelled" && order.paymentId === payment.id) {
		return "none";
	}
	// Cancelled first, or paid by another payment: the money goes back.
	const payments = paymentsOf(run);
	const returned =
		payments.has("refund", payment.method) &&
		(await refundOnce(payments, payment.id));
	order.flag(
		returned
			? `The payment ${payment.id} came when the order was ${order.status}, and was refunded.`
			: `The payment ${payment.id} came when the order was ${order.status}, and must be refunded by hand.`,
	);
	await orders.update(order);
	return "late";
}

/** Marks orders paid from the webhook of the gateway. */
export const orderPaid = useCasePluginOf("orderPaid", {
	description:
		"The webhook of the gateway: reads which payments it is about, asks the gateway for each, and marks its order paid once.",
	requires: {
		actions: ["findById", "findMany", "update"],
		plugins: ["orderable"],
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
		const paths = webhook as readonly string[];
		const keys = [...new Set(paths.map((path) => path.split(".")[0] ?? ""))];
		const Id = fields(() => ({ id: target.field("id").field }));

		/** Each payment the body names, as the gateway tells it, with the order it is of. */
		const read = async (body: unknown, run: RunOptions) => {
			// The first path that finds something: a refund names its payment, and itself.
			const ids = paths
				.map((path) => textsAt(body, path))
				.find((texts) => texts.length > 0);
			const orders = run.dependencies.repository as OrdersRepository;
			const found: { payment: Payment; orderId: string }[] = [];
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
				const reference = Id.safeParse({ id: payment.reference });
				const orderId =
					order?.id ??
					("value" in reference && reference.value !== undefined
						? String((reference.value as { id: unknown }).id)
						: undefined);
				if (orderId !== undefined) found.push({ payment, orderId });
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
							fn: settle,
							args: ["$order", "$one.payment", "$now"],
							as: "outcome",
						},
					],
					collect: "$outcome",
					as: "outcomes",
				},
				{ return: { outcomes: "$outcomes" } },
			],
		} as UseCaseCompilation;
	},
});

/** Refunds a paid order, whole. */
export const orderRefund = useCasePluginOf("orderRefund", {
	description:
		"Refunds a paid order at the gateway, whole; with restock, its products go back to the stock.",
	requires: { actions: ["findById", "update"], plugins: ["orderable"] },
	compile: (target, { payments, ...options }) => {
		checkOrder(target);
		const { plan } = storeOf(target, ["incrementMany"]);
		const giveMoney = async (order: Order, run: RunOptions): Promise<void> => {
			if (order.status !== "paid") {
				refused("orderRefund", `The order is ${order.status}.`);
			}
			if (!(await refundOnce(paymentsOf(run), String(order.paymentId)))) {
				refused("orderRefund", "The gateway did not refund the payment.");
			}
		};
		return {
			...metaOf(target, options, "OrderRefund"),
			blueprint: fields(() => ({
				id: target.field("id").field,
				restock: optionalOf(BooleanProperty),
			})),
			response: fields(() => ({ item: target.entity })),
			dependencies: {
				repository: target.repository,
				products: plan.repository,
				payments: isService(payments) ? payments : Payments,
			},
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				...load(true),
				{ run: "giveMoney", fn: giveMoney, args: ["$item"] },
				{ invoke: "$item", method: "refund", args: ["$now"] },
				{
					run: "giveBack",
					fn: returning(plan),
					args: ["$item"],
					when: { eq: ["$input.restock", true] },
				},
				{ update: "repository", value: "$item", as: "saved" },
				{ return: { item: "$saved" } },
			],
		} as UseCaseCompilation;
	},
} satisfies Settings);
