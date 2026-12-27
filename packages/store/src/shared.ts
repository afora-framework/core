import type { AnyRepository, UseCaseCompilation } from "@afora/core";
import {
	blueprintBuilderOf,
	blueprintOf,
	hasPlugin,
	jsonSchemaOf,
	UseCaseEntityNotFound,
} from "@afora/core";
import { propertyLineageOf } from "@afora/core/adapters";
import { useCaseTargetOf } from "@afora/core/experimental";
import { MAX_QUANTITY, refused } from "./records";

/** A blueprint of the fields given, with no context of properties. */
export const fields = blueprintBuilderOf();

/** The properties of the inputs, with their bounds. */
export const inputs = blueprintOf((ctx) => ({
	/** One the store made: 32 bytes as text. */
	key: ctx.string({ min: 43, max: 43 }),
	userId: ctx.string({ min: 1 }),
	productId: ctx.string({ min: 1, max: 200 }),
	quantity: ctx.integer({ min: 1, max: MAX_QUANTITY }),
	/** How many a cart has after the call; 0 takes the product out. */
	count: ctx.integer({ min: 0, max: MAX_QUANTITY }),
	minutes: ctx.integer({ min: 1, max: 43_200 }),
})).properties;

/** What `compile` of a use case plugin gets of its repository. */
export type Target = ReturnType<typeof useCaseTargetOf>;
export type Options = Readonly<Record<string, unknown>>;
type Step = UseCaseCompilation["steps"][number];
type Row = Readonly<Record<string, unknown>> & { readonly id: string };

/** The repository of the products, as the functions of the steps call it. */
export interface ProductsRepository {
	findMany(query: object): Promise<readonly Row[]>;
	incrementMany(write: object): Promise<{ readonly count: number }>;
}

/** What a function of a step gets after its arguments. */
export interface RunOptions {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** The name and the rest of the options a resource gives, which are settings of the use case. */
export function metaOf(
	target: Target,
	{ name, ...settings }: Options,
	verb: string,
): Omit<UseCaseCompilation, "steps" | "blueprint" | "response"> {
	return {
		...settings,
		name: (name as string | undefined) ?? `${verb}${target.entityName}`,
	} as never;
}

/** Refuses, when the use case is made, an entity whose stock could be lost or go unguarded. */
export function checkStock(target: Target): void {
	if (!target.field("stock").change) {
		target.unavailable(
			'"stock" must be in the change of the entity, for a write to add to it',
		);
	}
	const {
		minimum = 0,
		exclusiveMinimum = -1,
		maximum,
		exclusiveMaximum,
		multipleOf = 1,
	} = (
		jsonSchemaOf(target.entity as never) as unknown as {
			readonly properties: { readonly stock: Record<string, number> };
		}
	).properties.stock;
	if (
		maximum !== undefined ||
		exclusiveMaximum !== undefined ||
		minimum > 0 ||
		exclusiveMinimum >= 0 ||
		multipleOf !== 1
	) {
		target.unavailable(
			'"stock" must take any number from 0 up: with a maximum, or a minimum above 0, what an order took could not go back',
		);
	}
	if (!target.fields.some(({ key, identity }) => identity && key === "version"))
		target.unavailable(
			'the entity must be "versioned": without it, an update that read the stock before a reservation would write the old number back',
		);
}

/** The keys of a product that a cart shows, and that an order keeps as they were. */
export const PRICED = ["name", "price"] as const;

/** What a cart or an order needs to know of its products. */
export interface ProductsPlan {
	readonly repository: AnyRepository;
	readonly stocked: boolean;
	/** The currency of every price, when `price` has one alone. */
	readonly currency: string | undefined;
}

/** The factory a property was made by, and what it was given; through what refines it. */
export function factoryOf(field: unknown):
	| {
			readonly factory: string;
			readonly args: Readonly<Record<string, unknown>>;
	  }
	| undefined {
	let lineage = propertyLineageOf(field);
	while (lineage?.kind === "refined") lineage = propertyLineageOf(lineage.base);
	return lineage?.kind === "factory" ? (lineage as never) : undefined;
}

/** Refuses an option that stores the answer of a use case whose answer is for one caller. */
export function refuseIdempotent(target: Target, options: Options): void {
	if (options.idempotent !== undefined && options.idempotent !== false) {
		target.unavailable(
			"idempotent stores the answer, and this one is only for who asked: it cannot be idempotent",
		);
	}
}

/** The products behind the key `product` of a cart. */
export function productsOf(
	target: Target,
	actions: readonly string[],
): ProductsPlan {
	const repository = target.relation("product", actions);
	const products = useCaseTargetOf(repository, "store");
	if (!hasPlugin(products.entity, "sellable")) {
		target.unavailable(
			`${products.entityName}, the entity of "product", needs the formula "sellable"`,
		);
	}
	if (
		products.scope !== undefined &&
		products.scope.context !== target.scope?.context
	) {
		target.unavailable(
			`the repository of ${products.entityName} has the scope "${products.scope.context}", and its own has ${target.scope === undefined ? "none" : `"${target.scope.context}"`}: a cart would be the same in two tenants`,
		);
	}
	const stocked = hasPlugin(products.entity, "stocked");
	if (stocked) checkStock(products);
	const args = factoryOf(products.field("price").field)?.args;
	return {
		repository,
		stocked,
		currency: typeof args?.currency === "string" ? args.currency : undefined,
	};
}

/** The price of a product as an amount and its currency. */
export function priceOf(
	product: Row,
	{ currency }: ProductsPlan,
): { readonly amount: number; readonly currency: string } {
	const { price } = product;
	return currency === undefined
		? (price as { amount: number; currency: string })
		: { amount: price as number, currency };
}

/** Whether a product is for sale at `now`. */
export const isOffered = (product: Row, now: string): boolean =>
	product.offeredAt !== undefined &&
	product.offeredAt !== null &&
	Date.parse(String(product.offeredAt)) <= Date.parse(now);

/** A sum or a product of amounts, refused past the integers a number holds exactly. */
export const exact = (amount: number): number =>
	Number.isSafeInteger(amount)
		? amount
		: refused("store", "The total is more than an amount can hold.");

interface Line {
	readonly productId: string;
	readonly quantity: number;
}

/** In one order for every call, so that two never hold a row the other waits for. */
export const sorted = <Each extends Line>(lines: readonly Each[]): Each[] =>
	[...lines].sort((a, b) =>
		a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
	);

/**
 * Takes `quantity` of a product in one conditional write, and says whether it
 * did: the write reaches the row only while it has that many, so no call reads
 * the stock to decide.
 */
export const take = async (
	products: ProductsRepository,
	{ productId, quantity }: Line,
): Promise<boolean> =>
	(
		await products.incrementMany({
			where: { id: productId, stock: { gte: quantity } },
			by: { stock: -quantity },
			limit: 1,
		})
	).count === 1;

/** Gives back what `take` took; a product that is gone has nothing to get it. */
export async function giveBack(
	products: ProductsRepository,
	lines: readonly Line[],
): Promise<void> {
	for (const { productId, quantity } of sorted(lines)) {
		await products.incrementMany({
			where: { id: productId },
			by: { stock: quantity },
			limit: 1,
		});
	}
}

/** Loads the entity of `$input.id`, and refuses one that is not there. */
export const load = (lock = false): Step[] => [
	{
		find: "repository.findById",
		args: ["$input.id"],
		...(lock ? { lock: true } : {}),
		as: "item",
	},
	{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
];

/** The key of the tenant of what a use case makes, from the context its repository takes it from. */
export const tenantOf = ({ scope }: Target): Record<string, string> =>
	scope === undefined ? {} : { [scope.key]: `$context.${scope.context}` };
