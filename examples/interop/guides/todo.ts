// todo.ts: the entity, which holds no repository
import { blueprintOf, entityOf } from "@afora/core";

export class Todo extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	{ unique: ["slug"] },
) {}
