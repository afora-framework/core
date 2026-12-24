import { blueprintOf, commandOf, entityOf, repositoryOf } from "@afora/core";

// `slug` is a unique property: with the scope below, unique in each tenant.
export class Page extends entityOf(
	blueprintOf((ctx) => ({
		tenantId: ctx.string,
		slug: ctx.slug,
		title: ctx.text,
	})),
	{ change: ["title"] },
) {}

export const Pages = repositoryOf({
	entity: Page,
	actions: ["create", "findById", "findPage", "update"],
	// The key that holds the tenant, and the context key that gives it.
	scope: { key: "tenantId", context: "tenantId" },
});

// Who calls says the tenant, never the input.
const access = { context: { tenantId: "claims.tenant" } } as const;

export const Site = commandOf({
	name: "Site",
	context: blueprintOf((ctx) => ({ tenantId: ctx.string })),
	useCases: (ctx) => ({
		create: ctx.create(Pages, { access }),
		get: ctx.get(Pages, { access }),
		list: ctx.list(Pages, { access }),
		update: ctx.update(Pages, { access }),
	}),
});

export const as = (tenantId: string) => ({ context: { tenantId } });
