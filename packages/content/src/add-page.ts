/** A page made where it goes, in one transaction. */
import {
	optionalOf,
	StdUseCases,
	UseCaseEntityConflict,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import {
	fields,
	inputs,
	metaOf,
	narrowed,
	type RunOptions,
	standardOptionsOf,
} from "./shared";
import { checkTree, type Page } from "./tree";
import {
	fitsPath,
	isSlug,
	LAST,
	PATH_LIMIT,
	SLUG_RULE,
	TREE_KEYS,
} from "./tree-records";

interface CreateClass {
	readonly context?: { readonly properties: object };
	readonly blueprint: {
		readonly properties: Readonly<Record<string, unknown>>;
	};
	new (
		input: object,
		options: { context: object },
	): {
		execute(overrides: object): Promise<{ item: Page }>;
	};
}

export const addPage = useCasePluginOf("addPage", {
	description:
		"Creates a page under a parent, or at the root without one, with its path, all or nothing.",
	requires: { actions: ["create", "findById"], plugins: ["tree"] },
	compile: (target, options) => {
		checkTree(target);
		const meta = metaOf(target, options, "AddPage");
		const formulas = standardOptionsOf(target, "create");
		const isPlace = (key: string) =>
			(TREE_KEYS as readonly string[]).includes(key);
		/** The create of the entity itself: its input, its conversions, its rules. */
		const createOf = (omit: readonly string[] = []) =>
			StdUseCases.context.create(target.repository as never, {
				...formulas,
				omit: omit as never,
				name: `${meta.name}Page`,
			}) as unknown as CreateClass;
		// What an input gives is what the standard create takes; the place of the
		// page, which its formulas keep from it, is written here.
		const given = Object.fromEntries(
			Object.entries(createOf(formulas.omit).blueprint.properties).filter(
				([key]) => !isPlace(key),
			),
		);
		const Create = createOf(formulas.omit?.filter((key) => !isPlace(key)));
		const add = async (
			input: Readonly<Record<string, unknown>>,
			parent: Page | null,
			context: object | null,
			run: RunOptions,
		) => {
			const { parent: _, position, ...values } = input;
			const { slug } = values;
			if (!isSlug(slug)) {
				throw new UseCaseEntityConflict({
					source: "addPage",
					message: SLUG_RULE,
				});
			}
			const path = parent ? `${parent.path}/${slug}` : slug;
			if (!fitsPath(path)) {
				throw new UseCaseEntityConflict({
					source: "addPage",
					message: PATH_LIMIT,
				});
			}
			const { item } = await new Create(
				{
					...values,
					...(parent ? { parent: parent.id } : {}),
					position: (position as number | undefined) ?? LAST,
					path,
					depth: parent ? parent.depth + 1 : 0,
				},
				{ context: narrowed(Create, context) },
			).execute({ repository: run.dependencies.repository });
			return item;
		};
		return {
			...meta,
			blueprint: fields(() => ({
				...(given as Record<string, never>),
				parent: optionalOf(target.field("id").field),
				position: optionalOf(inputs.position),
			})),
			response: fields(() => ({ item: target.entity })),
			dependencies: { repository: target.repository },
			errors: [UseCaseEntityNotFound, UseCaseEntityConflict],
			steps: [
				// Held: a move of the parent waits, and a move under way is waited for.
				{
					when: { exists: "$input.parent" },
					find: "repository.findById",
					args: ["$input.parent"],
					lock: true,
					as: "found",
				},
				{
					when: { exists: "$input.parent" },
					ensure: "exists",
					value: "$found",
					error: UseCaseEntityNotFound,
				},
				{
					run: "add",
					fn: add,
					args: [
						"$input",
						"$found",
						target.scope === undefined ? null : "$context",
					],
					as: "item",
				},
				{ return: { item: "$item" } },
			],
		};
	},
});
