import { blueprintPluginOf, propertyOf } from "@afora/core";
import { Type } from "typebox";

/**
 * A property: a value with its own rules. It is normalized first
 * (`preHandle`), checked against the schema, then adjusted
 * (`afterHandle`, when given). This one is a code such as `ABC-1234`.
 */
export const AforaTemplate = propertyOf({
	name: "aforaTemplate",
	schema: Type.String({ pattern: "^[A-Z]{3}-[0-9]{4}$" }),
	preHandle: (value) => value.trim().toUpperCase(),
	// What AforaTemplate.demo() gives, and the examples of the OpenAPI document.
	default: "ABC-1234",
});

/**
 * A blueprint plugin that adds the property to the `ctx` of a builder:
 * `blueprintBuilderOf(Std, aforaTemplatePlugin)` gives a builder whose
 * blueprints can write `ctx.aforaTemplate`.
 */
export const aforaTemplatePlugin = blueprintPluginOf("aforaTemplate", {
	aforaTemplate: AforaTemplate,
});
