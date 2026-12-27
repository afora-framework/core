# A store

`@afora/store` is a store as [formulas](formulas.md): a product with a price and a stock, a cart, and an order paid through [`@afora/payments`](payments.md). You declare the entities and who may do what. The use cases come from the formulas, and hold what a store cannot get wrong: the last unit is sold once, a total is never taken from the request, and an order is paid once.

It is experimental, and so are formulas: it may change in any release.

```bash
bun add @afora/core @afora/store @afora/payments
# or: npm install @afora/core @afora/store @afora/payments
```

`@afora/core`, `@afora/payments` and `typebox` are peer dependencies. It loads on Bun, Node >= 22, browsers and Workers.

## The whole of it

This `afora.json` is a store, with no use case written by hand. [`examples/store`](../examples/store/README.md) is the same one with its tests over HTTP.

<!-- docs:code skip: needs @afora/store installed; examples/store/afora.json is the same, generated and tested -->
```json
{
	"entities": {
		"Product": {
			"fields": {
				"name": "text",
				"price": { "money": { "currency": "BRL" } },
				"stock": "integer"
			},
			"versioned": true,
			"change": ["name", "price", "stock"],
			"formulas": ["sellable", "stocked"]
		},
		"Cart": {
			"fields": { "product": "Product?" },
			"formulas": ["cart"]
		},
		"Order": {
			"fields": { "cart": "Cart?", "number": { "sequence": {} }, "address": "text" },
			"formulas": [{ "use": "orderable", "returnUrl": "https://store.example/thanks" }]
		}
	},
	"commands": {
		"Store": {
			"transaction": true,
			"resources": {
				"Products": { "path": "/products", "actions": ["create", "get", "list", "update"], "access": { "...": {} } },
				"Carts": { "path": "/cart", "actions": [], "access": { "...": {} } },
				"Orders": { "path": "/orders", "actions": [], "access": { "...": {} } }
			}
		}
	}
}
```

In TypeScript an entity picks the same formulas from the catalog:

```ts
import { blueprintOf, entityOf } from "@afora/core";
import { StoreFormulas } from "@afora/store";

const { sellable, stocked } = StoreFormulas.context;

class Product extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.text,
		price: ctx.money({ currency: "BRL" }),
		stock: ctx.integer,
	})),
	{
		versioned: true,
		change: ["name", "price", "stock"],
		formulas: [sellable, stocked],
	},
) {}
```

**The command needs `transaction: true`.** Without it, `commandOf` refuses the use cases that hold a cart or an order. The application needs a [`delivery`](deliveries.md), for the job that cancels what nobody paid.

**The repositories list their actions.** Products need `findMany` and `incrementMany` besides those of their resource, since carts and orders use them; carts `findByHolder`, `create`, `update` and `delete`; orders `findById`, `findMany`, `create` and `update`. Carts have the products in `relations`, and orders the carts.

**`product` and `cart` are never filled.** The key `product` of a cart says which entity it sells, and `cart` of an order which cart it is made from. Declare both optional.

## `sellable`

Requires `name`, a text, and `price`, a [money](std-properties.md#money). Adds `offeredAt`, and `compareAtPrice`, an earlier price to show beside the price. A new product is not for sale.

| Use case   | Route                 | Does                                                       |
| ---------- | --------------------- | ---------------------------------------------------------- |
| `offer`    | `POST /{id}/offer`    | Puts it on sale.                                           |
| `withdraw` | `POST /{id}/withdraw` | Takes it off sale. What was ordered stays ordered.         |

## `stocked`

Requires `stock`, an integer in the `change` of an entity that is `versioned`. Without a version, an `update` that read the product before a sale would write the old stock back, so an entity without one is refused.

| Use case  | Route                | Does                                                                       |
| --------- | -------------------- | -------------------------------------------------------------------------- |
| `reserve` | `POST /{id}/reserve` | Takes `quantity` out of the stock. More than there is, is a 409.           |
| `release` | `POST /{id}/release` | Puts `quantity` in the stock.                                              |

Both, and an order too, change the stock by one write that reaches the row only while it has enough ([`incrementMany`](repositories.md#writes-over-many-rows)). Nothing reads the stock to decide. It does not depend on a `min` of the key. A product without `stocked` is sold without counting.

## `cart`

Requires `product`, an entity with `sellable`. A cart keeps which products and how many, never a price: each answer computes the prices of now, and says which items are `available`.

| Use case       | Route                             | Who            | Does                                                          |
| -------------- | --------------------------------- | -------------- | ------------------------------------------------------------- |
| `cartGet`      | `GET /`                           | the caller     | Shows their cart.                                             |
| `cartPut`      | `PUT /items/{productId}`          | the caller     | Sets the `quantity` of a product; 0 takes it out.             |
| `cartOpen`     | `POST /guest`                     | you say        | Opens an anonymous cart and gives its `key`.                  |
| `cartGuestGet` | `GET /guest`                      | you say        | Shows the cart of the header `cart-key`.                      |
| `cartGuestPut` | `PUT /guest/items/{productId}`    | you say        | Sets a quantity in it.                                        |
| `cartClaim`    | `POST /claim`                     | the caller     | Adds the cart of `cart-key` to theirs, and ends the key.      |

- **The caller** is the subject of the access, never a value of the request.
- **The key of an anonymous cart** is 32 random bytes the store makes. It is told once and stored as a hash. A key the store did not make opens nothing. Keep it as you would a session.
- **Claiming a cart needs its key,** works once, and reaches anonymous carts only: the cart of someone signed in has no key.

## `orderable`

Requires `cart`, an entity with `cart`. Every other key you declare in the order, such as `address`, is asked for when it is placed. A `number` is a [sequence](repositories.md#sequences) you declare.

| Use case       | Route                | Who        | Does                                                                       |
| -------------- | -------------------- | ---------- | -------------------------------------------------------------------------- |
| `orderPlace`   | `POST /`             | the caller | Turns their cart into an order.                                            |
| `orderMine`    | `GET /mine`          | the caller | Their last 100 orders.                                                     |
| `orderMineGet` | `GET /mine/{id}`     | the caller | One of them.                                                               |
| `orderPay`     | `POST /{id}/pay`     | the caller | Charges the total, and gives the `instructions` of the gateway.            |
| `orderCancel`  | `POST /{id}/cancel`  | the caller | Cancels one that is not paid.                                              |
| `orderPaid`    | `POST /webhook`      | you say    | The webhook of the gateway.                                                |
| `orderRefund`  | `POST /{id}/refund`  | you say    | Refunds a paid order, whole. With `restock`, the products go back.         |
| `orderExpire`  | its job              |            | Cancels one that is not paid in time. Called otherwise, it answers a 404.  |

| Option       | What it is                                                                           | Default                                    |
| ------------ | ------------------------------------------------------------------------------------ | ------------------------------------------ |
| `returnUrl`  | Where a card payer returns. Required with `card`.                                    |                                            |
| `method`     | `"card"` or `"pix"`.                                                                 | `"card"`                                   |
| `expiresIn`  | Minutes to pay, up to 30 days.                                                       | `30`                                       |
| `webhook`    | The paths of the payment id in the body of the webhook; the first that finds one wins, and `*` is each item of a list. | Those of the gateways of `@afora/payments` |
| `jobContext` | The context of the job, for an application with [tenants](#tenants).                 |                                            |

**An order is one transaction.** It takes the stock of each product, copies its name and price, adds up the total, gets its number and empties the cart. When one product is not there in the quantity asked, the answer is a 409 and nothing changed.

**No input has a price.** An order that names its `total`, `currency`, `status` or `lines` is a 400, as any key that is not declared. The standard `create` is refused for an order, and its keys cannot be in `change`.

**One currency.** An order of products in two is a 409.

### The status

```text
pending → paid → refunded
pending → cancelled
```

Each move holds the row of the order, so calls at once go one after the other, and the first decides:

- **Cancelled or expired first:** the stock goes back, once. A payment that comes later is refunded at the gateway, and the order stays cancelled.
- **Paid first:** the order stays paid, and the expiry does nothing.

`paymentIssue` of the order says when a payment did not pay it: one that came late, a second one, or one of another amount.

### The webhook

`orderPaid` takes from the body only which payment it is about. It asks the gateway for that payment, and compares its amount and currency with the order. So a webhook sent twice marks the order paid once, and one with another amount leaves it pending.

Have the output verify the signature too, or anyone can make the store ask the gateway:

<!-- docs:code skip: an option of a sink, shown alone -->
```json
"webhooks": {
	"Store.orderPaid": {
		"scheme": "stripe",
		"secret": { "env": "STRIPE_WEBHOOK_SECRET" },
		"unknownKeys": "strip"
	}
}
```

`"unknownKeys": "strip"` leaves out what the gateway sends besides the payment.

## Tenants

Give the repositories of products, carts and orders the same [`scope`](repositories.md#tenants), and a store of one tenant sees nothing of another. The job that expires an order has no caller, so say where its tenant comes from: `"jobContext": { "shopId": "$input.tenant" }`, where `shopId` is the context key of the scope. The webhook needs that context too: give each tenant an address of its own.

## What cannot be left out

`without` refuses these parts, which are the guarantees:

| Formula     | Part                       | Why                                                        |
| ----------- | -------------------------- | ---------------------------------------------------------- |
| `cart`      | `create`                   | An input could name the cart of someone else.              |
| `orderable` | `create`                   | An input could choose the total.                           |
| `orderable` | `orderExpire` and `expire` | Stock would stay taken by orders nobody pays.              |

## What it does not do

Shipping, taxes, coupons and pages are yours. See also [the limits](limits.md#the-store).
