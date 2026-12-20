# Uniqueness across tenants

A slug must be unique inside a tenant, not in the whole table: two tenants can both have `home`. And no tenant may read or change a page of another. A repository declares that once, with `scope`. For what belongs to one caller inside a tenant, use `owner` instead ([Access](../auth.md)).

```ts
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
```

`scope` names the key of the entity that holds the tenant (`key`) and the key of the context that gives it (`context`). Every use case that depends on the repository then works inside the tenant of its call:

- The same slug is accepted in two tenants. Twice in one, it throws `RepositoryUniqueViolation` with `details.key` set to `"slug"`, which an output answers with 409. No key built from both values is needed.
- `create` takes the tenant from the context, and its input has no `tenantId`.
- The page of another tenant is not found, by id or in a list, so `get` and `update` answer 404.

`Site.run("create", { slug: "home", title: "Home" }, as("acme"))` is a call in process. Over HTTP, `access.context` fills the context from the claims of the token: `claims.tenant` here. A call without the claim is refused before it reads anything. Do not take the tenant from a header, which whoever sends the request chooses, unless a gateway in front always sets it, or the access checks the caller in that tenant: `access: { scopes: ["pages:write"], tenant: { context: "tenantId" } }` passes only for who holds the scope there, or everywhere ([Access per tenant](../auth.md#access-per-tenant)).

A use case written by hand or with steps declares the context key itself, as a required one: `context: blueprintOf((ctx) => ({ tenantId: ctx.string }))`.

In an `afora.json`, the repository says the same, and the spec is checked before any code is generated:

<!-- card: tenant-uniqueness | keywords: tenant, uniqueness, unique per, scope, scoped, slug per tenant, multi-tenant, organization, isolation, unique across | names: Page=entity, Pages=repository, CreatePage=useCase, GetPage=useCase -->
The rows of each tenant are kept apart, and a key is unique per tenant, with `scope` on the repository: the tenant comes from `access.context`, never from the input.

```json afora:partial
{
	"entities": {
		"Page": {
			"fields": {
				"tenantId": "id",
				"slug": "slug"
			}
		}
	},
	"repositories": {
		"Pages": {
			"entity": "Page",
			"actions": [
				"create",
				"findById"
			],
			"scope": {
				"key": "tenantId",
				"context": "tenantId"
			}
		}
	},
	"useCases": {
		"CreatePage": {
			"generic": "create",
			"repository": "Pages",
			"access": {
				"context": {
					"tenantId": "claims.tenantId"
				}
			}
		},
		"GetPage": {
			"generic": "get",
			"repository": "Pages",
			"access": {
				"context": {
					"tenantId": "claims.tenantId"
				}
			}
		}
	}
}
```
<!-- /card -->

The provider must keep tenants apart (`capabilities.scopes`), as `inMemoryProvider`, `@afora/drizzle` and `@afora/dynamodb` do; one that does not is refused. In a database, the unique index of `slug` holds the key of the scope too, so a table that already has an index on `slug` alone needs a migration. Rows written before the scope need the key first: see [Tenants](../repositories.md#tenants).

More: [Tenants](../repositories.md#tenants), [Tenants in afora.json](../afora-json.md#tenants), [Access](../auth.md) (`access.context`, `tenant` and `owner`).
