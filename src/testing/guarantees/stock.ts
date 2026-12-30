import { ExceptionLayers } from "../../core/exception/enums/exception-layers";
import { exceptionOf } from "../../core/exception/exception";
import { repositoryOf } from "../../core/repository/repository";
import type { IRepositoryProvider } from "../../core/repository/types/repository.interface";
import { useCaseOf } from "../../core/use-case/use-case";
import { blueprintOf } from "../../std/blueprint";
import { commandOf } from "../../std/command";
import { entityOf } from "../../std/entity";
import { Effect, Product } from "./entities";
import {
	at,
	holds,
	interrupted,
	meeting,
	refusedOnlyBy,
	same,
	succeeded,
	together,
} from "./support";
import type { Guarantee, GuaranteeWorld } from "./types";

const Nothing = blueprintOf(() => ({}));

/** `Product` with no `min` on its stock, over the same rows. */
class Unbounded extends entityOf(
	blueprintOf((ctx) => ({ stock: ctx.integer })),
	{ name: "GuaranteeProduct", change: ["stock"] },
) {}

const unboundedOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Unbounded,
		provider,
		actions: ["incrementMany"],
	});

const productsOf = (provider: IRepositoryProvider) =>
	repositoryOf({
		entity: Product,
		provider,
		actions: ["create", "findById", "update", "incrementMany"],
	});
/** One row for each unit sold. */
const salesOf = (provider: IRepositoryProvider) =>
	repositoryOf({ entity: Effect, provider, actions: ["create", "count"] });

type Products = ReturnType<typeof productsOf>;

/** Takes one of `id` if there is one: how many rows it wrote. */
const take = (products: Products, id: Product["id"]) =>
	products.incrementMany({
		where: { id, stock: { gte: 1 } },
		by: { stock: -1 },
		limit: 1,
	});

const stockOf = async (provider: IRepositoryProvider, id: Product["id"]) =>
	(await productsOf(provider).findById(id))?.stock;

/**
 * Callers that each buy one, with fewer units than callers: with `sell`, or,
 * careless, by writing one less than what was read.
 */
async function sellOut(
	{ provider, crowd, callers, careless }: GuaranteeWorld,
	sell: (products: Products, id: Product["id"]) => Promise<boolean>,
	refusals: readonly string[] = [],
	/** Another careless variant than reading and then writing. */
	unsafe?: (
		provider: IRepositoryProvider,
		id: Product["id"],
	) => Promise<boolean>,
): Promise<void> {
	const units = Math.ceil(callers / 3);
	const { id } = await productsOf(provider).create({ stock: units });
	const Over = productsOf(crowd(at("GuaranteeProduct", "writeMany")));
	const meet = meeting(callers);
	const readThenWrite = async () => {
		const product = await Over.findById(id);
		await meet();
		if (!product || product.stock < 1) return false;
		product.change.stock(product.stock - 1);
		await Over.update(product);
		return true;
	};
	refusedOnlyBy(
		await together(callers, async () => {
			const sold = careless
				? await (unsafe
						? unsafe(crowd(at("GuaranteeProduct", "writeMany")), id)
						: readThenWrite())
				: await sell(Over, id);
			if (sold) await salesOf(provider).create({ of: String(id) });
		}),
		...refusals,
	);
	same("sales", await salesOf(provider).count(), units);
	same("stock", await stockOf(provider, id), 0);
}

const SoldOut = exceptionOf({
	layer: ExceptionLayers.Application,
	name: "GuaranteeSoldOut",
	message: "Sold out.",
});

/** A process that takes one of each of two products. */
function counterOf(provider: IRepositoryProvider, transaction: boolean) {
	const Products = productsOf(provider);
	class Buy extends useCaseOf({
		name: "GuaranteeBuyTwo",
		blueprint: blueprintOf((ctx) => ({
			first: ctx.string,
			second: ctx.string,
		})),
		response: Nothing,
		dependencies: { products: Products },
	}) {
		override async execute({ products } = this.dependencies) {
			for (const id of [this.input.first, this.input.second]) {
				const { count } = await take(products, id as Product["id"]);
				if (count === 0) throw new SoldOut({ source: "GuaranteeBuyTwo" });
			}
			return {};
		}
	}
	const Counter = commandOf({
		name: "GuaranteeCounter",
		useCases: { buy: Buy },
		transaction,
	});
	return (first: Product["id"], second: Product["id"]) =>
		Counter.run("buy", { first: String(first), second: String(second) });
}

export const stockGuarantees: readonly Guarantee[] = [
	{
		id: "stock",
		states:
			"A stock with a `min` never goes below it when many take from it with `incrementMany` at once, and an order of two in a command with `transaction: true`, stopped halfway, takes neither.",
		docs: "repositories.md#writes-over-many-rows",
		needs: ["many"],
		limits: "repositories.md#writes-over-many-rows",
		checks: [
			{
				id: "last-unit",
				kind: "concurrency",
				holds:
					"Callers that buy at once, more than there are units, sell each unit once.",
				careless: "reads the stock, then writes one less",
				operators: ["gte"],
				run: (world) =>
					sellOut(
						world,
						async (products, id) => (await take(products, id)).count === 1,
					),
			},
			{
				id: "floor",
				kind: "concurrency",
				holds:
					"With a `where` that does not look at the stock, the `min` of the key refuses what would take more than there is.",
				careless: "writes the same over a stock with no `min`",
				run: (world) =>
					sellOut(
						world,
						async (products, id) => {
							await products.incrementMany({
								where: { id },
								by: { stock: -1 },
								limit: 1,
							});
							return true;
						},
						["InvalidRepositoryIncrement"],
						async (provider, id) => {
							await unboundedOf(provider).incrementMany({
								where: { id },
								by: { stock: -1 },
								limit: 1,
							});
							return true;
						},
					),
			},
			{
				id: "stopped-halfway",
				kind: "failure",
				needs: ["transactions"],
				operators: ["gte"],
				holds:
					"An order of two stopped after the first takes neither, and succeeds when called again. One whose second is sold out takes neither.",
				careless: "takes the two without a transaction",
				async run({ provider, careless }) {
					const Products = productsOf(provider);
					const { id: first } = await Products.create({ stock: 2 });
					const second = await Products.create({ stock: 2 });
					const stored = async () => [
						await stockOf(provider, first),
						await stockOf(provider, second.id),
					];
					await interrupted(provider, { at: "mid-batch" }, (over) =>
						counterOf(over, !careless)(first, second.id),
					);
					same("stock after the stop", await stored(), [2, 2]);
					const buy = counterOf(provider, !careless);
					succeeded(await together(1, () => buy(first, second.id)));
					same("stock after the second call", await stored(), [1, 1]);
					second.change.stock(0);
					await Products.update(second);
					const results = await together(1, () => buy(first, second.id));
					refusedOnlyBy(results, "GuaranteeSoldOut");
					holds(results[0]?.status === "rejected", "a sold out order passed.");
					same("stock after a sold out order", await stored(), [1, 0]);
				},
			},
		],
	},
];
