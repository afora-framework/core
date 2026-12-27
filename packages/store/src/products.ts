import {
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { refused } from "./records";
import {
	checkStock,
	fields,
	giveBack,
	inputs,
	load,
	metaOf,
	type ProductsRepository,
	type RunOptions,
	take,
} from "./shared";

const moving = (
	verb: "Offer" | "Withdraw",
	method: string,
	description: string,
) =>
	({
		description,
		requires: { actions: ["findById", "update"], plugins: ["sellable"] },
		compile: (target, options) => ({
			...metaOf(target, options, verb),
			blueprint: fields(() => ({ id: target.field("id").field })),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound],
			steps: [
				...load(),
				{
					invoke: "$item",
					method,
					...(method === "offer" ? { args: ["$now"] } : {}),
				},
				{ update: "repository", value: "$item", as: "saved" },
				{ return: { item: "$saved" } },
			],
		}),
	}) satisfies Parameters<typeof useCasePluginOf>[1];

/** Puts a product on sale. */
export const offer = useCasePluginOf(
	"offer",
	moving("Offer", "offer", "Puts the product of an id on sale."),
);

/** Takes a product off sale; what was ordered stays ordered. */
export const withdraw = useCasePluginOf(
	"withdraw",
	moving("Withdraw", "withdraw", "Takes the product of an id off sale."),
);

const stocking = (verb: "Reserve" | "Release", description: string) =>
	({
		description,
		requires: {
			actions: ["findById", "incrementMany"],
			plugins: ["stocked"],
			reads: { repository: ["stock"] },
		},
		compile: (target, options) => {
			checkStock(target);
			const move = async (
				input: { readonly id: string; readonly quantity: number },
				{ dependencies }: RunOptions,
			): Promise<boolean> => {
				const products = dependencies.repository as ProductsRepository;
				const line = { productId: input.id, quantity: input.quantity };
				if (verb === "Reserve") return take(products, line);
				await giveBack(products, [line]);
				return true;
			};
			const check = (moved: boolean): void => {
				if (!moved) refused("stocked", "There is not that much in stock.");
			};
			return {
				...metaOf(target, options, verb),
				blueprint: fields(() => ({
					id: target.field("id").field,
					quantity: inputs.quantity,
				})),
				response: fields(() => ({ item: target.entity })),
				dependencies: { repository: target.repository },
				errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
				steps: [
					{ run: "move", fn: move, args: ["$input"], as: "moved" },
					// Read after the write, for what it answers and never to decide it.
					...load(),
					{ run: "check", fn: check, args: ["$moved"] },
					{ return: { item: "$item" } },
				],
			};
		},
	}) satisfies Parameters<typeof useCasePluginOf>[1];

/** Takes units of a product out of its stock, or refuses with a 409. */
export const reserve = useCasePluginOf(
	"reserve",
	stocking(
		"Reserve",
		"Takes units of a product out of its stock in one atomic write; more than there is, is a conflict.",
	),
);

/** Puts units of a product in its stock. */
export const release = useCasePluginOf(
	"release",
	stocking(
		"Release",
		"Puts units of a product in its stock, in one atomic write.",
	),
);
