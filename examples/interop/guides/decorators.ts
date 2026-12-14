import { Access, blueprintOf, Route, useCaseOf } from "@afora/core";

@Route("POST", "/posts/{slug}/publish")
@Access({ scopes: ["posts:write"] })
export class PublishPost extends useCaseOf({
	name: "PublishPost",
	blueprint: blueprintOf((ctx) => ({ slug: ctx.slug })),
	response: blueprintOf((ctx) => ({ slug: ctx.slug })),
}) {
	override async execute() {
		return { slug: this.input.slug };
	}
}
