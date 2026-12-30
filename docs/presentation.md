# Presentation

`presentation` is what a screen may know about an entity, a blueprint or a use case: what it is called, what names one of its values, which keys are worth a column, how a key and the values of an enum read, and in which order a form asks. A back office, a form, a diagram or an agent showing a record in a chat read it in place of guessing (experimental).

It is data for interfaces, never a permission. It opens no access, hiding a key in it protects nothing, and it changes no validation, API or stored value. Every text in it is plain text of 1 to 200 characters with no control, direction or line separator character: a screen escapes it before it shows it.

## Declaring it

In `afora.json`:

```json
{
	"Order": {
		"fields": {
			"number": "integer",
			"status": { "enum": ["open", "paid", "void"] },
			"customer": "Customer",
			"total": { "money": { "currency": "BRL" } }
		},
		"presentation": {
			"label": { "one": "order", "many": "orders" },
			"title": "Order #{number}",
			"columns": ["number", "customer", "status", "total", "createdAt"],
			"search": ["number"],
			"filters": ["status", "customer"],
			"fields": {
				"status": {
					"label": "Status",
					"values": { "open": "Open", "paid": "Paid", "void": "Void" }
				}
			}
		}
	}
}
```

In TypeScript it is the option `presentation` of `entityOf` and of `useCaseOf`. A blueprint, a standard use case and a contract take it from `presented(target, presentation)` of `@afora/core/experimental`. A standard use case takes `label` alone there too.

| Key | What it is | Where |
| --- | --- | --- |
| `label` | The name: a text, or `{ "one", "many" }` for an entity or a blueprint. | all |
| `title` | What names one value, with keys between braces. | entities, blueprints |
| `columns` | The keys worth a column, in order. | entities, blueprints |
| `search` | The keys a text box searches. | entities |
| `filters` | The keys a list can be filtered by. | entities |
| `order` | The keys a form asks for first; the others follow as declared. | all |
| `fields` | By key: `label`, and `values` for an enum or a boolean. | all |

A key may be a path into an object, a variant, a list or an entity held: `"address.city"`, `"lines.sku"`, `"customer.fullName"`. The keys of identity, of record plugins and of [formulas](formulas.md) are keys too.

Where a text goes, one for each language may go: `{ "en": "City", "pt-BR": "Cidade" }`, and for the label of an entity `{ "en": { "one": "order", "many": "orders" } }`.

A standard use case takes `label` alone, since its factory makes its input: say the labels of its keys on the entity.

## What is checked

`entityOf`, `useCaseOf`, `presented` and `validateSpec` refuse a key that does not exist, and give the nearest name when one is close. The validator of `afora.json` reports each case with its own code:

| Code | When |
| --- | --- |
| `unknown_field` | A key that is not one of the declaration. |
| `unknown_value` | A value that is not one of the enum. |
| `presentation_sensitive` | A sensitive or encrypted key in `title`, `columns`, `search` or `filters`, or with `values`; or a path inside one, anywhere. |
| `presentation_unfilterable` | A filter on a path, an object or a list, or on a key no index serves when every repository of the entity has `scans: "reject"`. `validateSpec` reports it, and in code `applicationOf` throws `InvalidApplicationDeclaration` with the same message. |
| `invalid_presentation` | A wrong shape, a key that does not apply there, or a text too long or empty. |

A sensitive key may still be in `order` and have a `label`, which is what a form calls the input a person types. Its presentation never has a value, a default or an example. What the key holds is not named at all: with `bank` sensitive, `bank` may have a label and `bank.iban` is refused. A path is sensitive when any step of it is, through blueprints, lists, variants, entities held and the keys an input takes from a record.

## With its defaults

`presentationOf(target)`, of `@afora/core/experimental`, gives an entity, a blueprint or a use case its presentation, with what it did not say computed the same way for every interface:

- `label` from the name: `OrderItem` is `{ one: "order item", many: "order items" }`, and the key `createdAt` is `Created at`. The plural is formed in English: declare it where that is wrong.
- `title`: the first unique text key, as `{slug}`, else `{id}` for an entity.
- `columns`: the keys that hold one value, but those of identity.
- `order`: the keys as declared, but those of identity. `search` and `filters` are empty.

No sensitive key is in what it gives.

## Where it is told

- `describe()` gives the declared `presentation` of an entity, a blueprint and a use case, and `afora-codegen` [extracts it back](afora-json.md#round-trip).
- The [contracts](outputs.md) an HTTP sink serves carry that of the use cases anyone may call and of the entities they name. What needs access is described there as it was without it.
- `afora_project` of [`@afora/mcp`](../packages/mcp/README.md) gives that of each entity.
- [`afora diff`](cli.md) counts a change of it as neutral.
