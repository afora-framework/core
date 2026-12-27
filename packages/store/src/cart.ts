import {
	BooleanProperty,
	Integer,
	listOf,
	optionalOf,
	StringProperty,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { refused } from "./records";
import {
	exact,
	fields,
	inputs,
	isOffered,
	metaOf,
	type Options,
	PRICED,
	type ProductsPlan,
	type ProductsRepository,
	priceOf,
	productsOf,
	type RunOptions,
	refuseIdempotent,
	type Target,
	tenantOf,
} from "./shared";

/** What a call is given of a cart: its lines with the prices of now. */
export const CartView = fields(() => ({
	items: listOf(
		fields(() => ({
			productId: StringProperty,
			quantity: Integer,
			/** Whether it can be ordered now; what cannot has no amount, and is not in the total. */
			available: BooleanProperty,
			name: optionalOf(StringProperty),
			price: optionalOf(Integer),
			amount: optionalOf(Integer),
		})),
	),
	total: Integer,
	/** Absent for a cart with nothing for sale. */
	currency: optionalOf(StringProperty),
}));

const ACTIONS = ["findByHolder", "create", "update"] as const;
/** What an answer has of each product. */
const SHOWN = { "repository.product": PRICED } as const;
const PRODUCTS = ["findMany"] as const;

/** 32 random bytes, as text a header takes. */
function newKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(32));
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

/** The holder of a key: its hash, so what is stored opens no cart. */
async function guestOf(key: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(key),
	);
	return `g:${[...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

const callerOf = (userId: string): string => `u:${userId}`;

interface CartLike {
	readonly lines: readonly { productId: string; quantity: number }[];
}

/** Shows a cart with the prices the products have now. */
const viewing =
	(plan: ProductsPlan) =>
	async (
		cart: CartLike | undefined,
		now: string,
		{ dependencies }: RunOptions,
	) => {
		const lines = cart?.lines ?? [];
		const products = dependencies.products as ProductsRepository;
		const found =
			lines.length === 0
				? []
				: await products.findMany({
						where: { id: { in: lines.map(({ productId }) => productId) } },
						limit: lines.length,
					});
		const byId = new Map(found.map((product) => [product.id, product]));
		let total = 0;
		let currency: string | undefined;
		const items = lines.map(({ productId, quantity }) => {
			const product = byId.get(productId);
			if (product === undefined || !isOffered(product, now)) {
				return { productId, quantity, available: false };
			}
			const price = priceOf(product, plan);
			currency ??= price.currency;
			// An order has one currency, that of the first product in it.
			if (price.currency !== currency) {
				return { productId, quantity, available: false };
			}
			const shown = {
				productId,
				quantity,
				name: String(product.name),
				price: price.amount,
			};
			if (plan.stocked && Number(product.stock) < quantity) {
				return { ...shown, available: false };
			}
			const amount = exact(price.amount * quantity);
			total = exact(total + amount);
			return { ...shown, available: true, amount };
		});
		return { items, total, ...(currency === undefined ? {} : { currency }) };
	};

/** Refuses a product that is not for sale, or not in the currency of the others. */
const checking =
	(plan: ProductsPlan) =>
	async (
		cart: CartLike,
		{ productId, quantity }: { productId: string; quantity: number },
		now: string,
		{ dependencies }: RunOptions,
	): Promise<void> => {
		if (quantity === 0) return;
		const ids = [productId, ...cart.lines.map((line) => line.productId)];
		const found = await (dependencies.products as ProductsRepository).findMany({
			where: { id: { in: [...new Set(ids)] } },
			limit: ids.length,
		});
		const product = found.find(({ id }) => id === productId);
		if (product === undefined || !isOffered(product, now)) {
			throw new UseCaseEntityNotFound({ source: "cartPut" });
		}
		const { currency } = priceOf(product, plan);
		if (found.some((other) => priceOf(other, plan).currency !== currency)) {
			refused("cartPut", "A cart holds products of one currency.");
		}
	};

/** The keys of the cart that its plugin does not fill: a cart is made with none of them. */
function checkOwnKeys(target: Target): void {
	const asked = target.fields.find(
		({ identity, plugin, optional, key }) =>
			!identity && plugin !== "cart" && !optional && key !== target.scope?.key,
	);
	if (asked) {
		target.unavailable(
			`its key "${asked.key}" is required, and a cart is made with no input: make it optional`,
		);
	}
}

/** Who the cart is of: the caller of the context, or whoever has the key. */
const holding = (guest: boolean) =>
	guest
		? { run: "holder", fn: guestOf, args: ["$input.key"], as: "holder" }
		: {
				run: "holder",
				fn: callerOf,
				args: ["$context.userId"],
				as: "holder",
			};

const caller = (guest: boolean) =>
	guest ? {} : { context: fields(() => ({ userId: inputs.userId })) };

function partsOf(target: Target, options: Options, verb: string) {
	const plan = productsOf(target, PRODUCTS);
	checkOwnKeys(target);
	return {
		plan,
		base: {
			...metaOf(target, options, verb),
			response: CartView,
			dependencies: {
				repository: target.repository,
				products: plan.repository,
			},
		},
		show: [
			{ run: "view", fn: viewing(plan), args: ["$cart", "$now"], as: "view" },
			{ return: "$view" },
		],
	};
}

const find = (as: string, lock = false) => ({
	find: "repository.findByHolder",
	args: ["$holder"],
	...(lock ? { lock: true } : {}),
	as,
});

/** Finds the cart of `$holder` and holds its row, making it when there is none. */
const findOrMake = (target: Target) => [
	find("known", true),
	{
		build: target.entity,
		values: { ...tenantOf(target), holder: "$holder", lines: [] },
		as: "made",
		when: { not: { exists: "$known" } },
	},
	{
		// Two first calls at once: the holder is unique, so one of them makes it.
		try: [
			{
				create: "repository",
				value: "$made",
				when: { not: { exists: "$known" } },
			},
		],
		catch: [{ on: ["RepositoryUniqueViolation"], steps: [] }],
	},
	find("cart", true),
];

const reading = (guest: boolean, description: string) =>
	({
		description,
		requires: { actions: ["findByHolder"], plugins: ["cart"], copies: SHOWN },
		compile: (target, options) => {
			const { base, show } = partsOf(
				target,
				options,
				guest ? "CartGuestGet" : "CartGet",
			);
			return {
				...base,
				...caller(guest),
				blueprint: fields(() => ({ ...(guest ? { key: inputs.key } : {}) })),
				errors: guest ? [UseCaseEntityNotFound] : [],
				steps: [
					holding(guest),
					find("cart"),
					...(guest
						? [
								{
									ensure: "exists",
									value: "$cart",
									error: UseCaseEntityNotFound,
								},
							]
						: []),
					...show,
				],
			};
		},
	}) satisfies Parameters<typeof useCasePluginOf>[1];

/** The cart of the caller, with the prices of now. */
export const cartGet = useCasePluginOf(
	"cartGet",
	reading(false, "The cart of the caller, with the prices of now."),
);

/** The cart of an anonymous key, with the prices of now. */
export const cartGuestGet = useCasePluginOf(
	"cartGuestGet",
	reading(true, "The cart of an anonymous key, with the prices of now."),
);

const putting = (guest: boolean, description: string) =>
	({
		description,
		requires: { actions: ACTIONS, plugins: ["cart"], copies: SHOWN },
		compile: (target, options) => {
			const { plan, base, show } = partsOf(
				target,
				options,
				guest ? "CartGuestPut" : "CartPut",
			);
			return {
				...base,
				...caller(guest),
				blueprint: fields(() => ({
					...(guest ? { key: inputs.key } : {}),
					productId: inputs.productId,
					quantity: inputs.count,
				})),
				errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
				steps: [
					holding(guest),
					...(guest
						? [
								find("cart", true),
								{
									ensure: "exists",
									value: "$cart",
									error: UseCaseEntityNotFound,
								},
							]
						: findOrMake(target)),
					{
						run: "check",
						fn: checking(plan),
						args: ["$cart", "$input", "$now"],
					},
					{
						invoke: "$cart",
						method: "put",
						args: ["$input.productId", "$input.quantity"],
					},
					{ update: "repository", value: "$cart", as: "saved" },
					...show,
				],
			};
		},
	}) satisfies Parameters<typeof useCasePluginOf>[1];

/** Sets how many of a product the cart of the caller has. */
export const cartPut = useCasePluginOf(
	"cartPut",
	putting(
		false,
		"Sets how many of a product the cart of the caller has; 0 takes it out.",
	),
);

/** Sets how many of a product the cart of an anonymous key has. */
export const cartGuestPut = useCasePluginOf(
	"cartGuestPut",
	putting(
		true,
		"Sets how many of a product the cart of an anonymous key has; 0 takes it out.",
	),
);

/** Opens an anonymous cart: the store makes its key, and tells it once. */
export const cartOpen = useCasePluginOf("cartOpen", {
	description:
		"Opens an anonymous cart and gives its key, 32 random bytes the store keeps only the hash of.",
	requires: { actions: ["create"], plugins: ["cart"] },
	compile: (target, options) => {
		refuseIdempotent(target, options);
		checkOwnKeys(target);
		return {
			...metaOf(target, options, "CartOpen"),
			blueprint: fields(() => ({})),
			response: fields(() => ({ key: StringProperty })),
			dependencies: { repository: target.repository },
			steps: [
				{ run: "key", fn: newKey, as: "key" },
				{ run: "holder", fn: guestOf, args: ["$key"], as: "holder" },
				{
					build: target.entity,
					values: { ...tenantOf(target), holder: "$holder", lines: [] },
					as: "cart",
				},
				{ create: "repository", value: "$cart" },
				{ return: { key: "$key" } },
			],
		};
	},
});

/** Moves the anonymous cart of a key to the caller, and ends the key. */
export const cartClaim = useCasePluginOf("cartClaim", {
	description:
		"Adds the anonymous cart of a key to the one of the caller and removes it, so the key opens nothing after.",
	requires: {
		actions: [...ACTIONS, "delete"],
		plugins: ["cart"],
		copies: SHOWN,
	},
	compile: (target, options) => {
		const { base, show } = partsOf(target, options, "CartClaim");
		return {
			...base,
			...caller(false),
			blueprint: fields(() => ({ key: inputs.key })),
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				// Only the hash of a key is looked up, which is never the holder of a caller.
				{ run: "guest", fn: guestOf, args: ["$input.key"], as: "guest" },
				{
					find: "repository.findByHolder",
					args: ["$guest"],
					lock: true,
					as: "open",
				},
				{ ensure: "exists", value: "$open", error: UseCaseEntityNotFound },
				holding(false),
				...findOrMake(target),
				{ invoke: "$cart", method: "merge", args: ["$open.lines"] },
				{ update: "repository", value: "$cart" },
				{ delete: "repository", value: "$open" },
				...show,
			],
		};
	},
});
