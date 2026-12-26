import {
	blueprintBuilderOf,
	blueprintOf,
	recordOf,
	recordPluginOf,
	UseCaseEntityNotFound,
	useCasePluginOf,
} from "@afora/core";
import { formulaCatalogOf, formulaOf } from "@afora/core/experimental";

/**
 * What the formula adds to an entity: its keys, and the methods that change
 * them. It is exported, as the plugins are, so that the declarations of the
 * package can name it.
 */
export class AforaTemplateRecord extends recordOf(
	blueprintOf((ctx) => ({ aforaTemplateAt: ctx.optional.dateTime })),
) {
	/** Sets `aforaTemplateAt` to now. */
	markAforaTemplate(): this {
		return this.set("aforaTemplateAt", new Date().toISOString());
	}
}

/** The record plugin that adds them. */
export const aforaTemplateRecordPlugin = recordPluginOf(
	"aforaTemplate",
	AforaTemplateRecord,
);

const fields = blueprintBuilderOf();

/**
 * What the formula serves: a use case made for the repository of the entity.
 * `compile` hands on the options it is given (name, route, access,
 * description, tags), which `resourceOf` and generated code fill.
 */
export const markAforaTemplate = useCasePluginOf("markAforaTemplate", {
	description: "Sets the date of an entity to now.",
	requires: { actions: ["findById", "update"], plugins: ["aforaTemplate"] },
	compile: (target, { name, ...settings }) => ({
		...settings,
		name:
			(name as string | undefined) ?? `MarkAforaTemplate${target.entityName}`,
		blueprint: fields(() => ({ id: target.field("id").field })),
		response: fields(() => ({ item: target.entity })),
		dependencies: { repository: target.repository },
		errors: [UseCaseEntityNotFound],
		steps: [
			{ find: "repository.findById", args: ["$input.id"], as: "item" },
			{ ensure: "exists", value: "$item", error: UseCaseEntityNotFound },
			{ invoke: "$item", method: "markAforaTemplate" },
			{ update: "repository", value: "$item", as: "saved" },
			{ return: { item: "$saved" } },
		],
	}),
});

/**
 * The catalog of the package, the export its package.json names:
 * `formulas: [AforaTemplateFormulas.context.aforaTemplate]` in TypeScript, and
 * `"formulas": ["aforaTemplate"]` in an afora.json. After a change, run
 * `bun run catalog`, which writes it in the package.json as data.
 */
export const AforaTemplateFormulas = formulaCatalogOf(
	formulaOf("aforaTemplate", {
		version: "1.0.0",
		description: "A date, and the use case that sets it.",
		plugins: [aforaTemplateRecordPlugin],
		useCases: {
			mark: {
				plugin: markAforaTemplate,
				route: { method: "post", path: "/{id}/mark" },
			},
		},
		// The date is set by the use case, never by the input of `create`.
		operations: { create: { omit: ["aforaTemplateAt"] } },
	}),
);
