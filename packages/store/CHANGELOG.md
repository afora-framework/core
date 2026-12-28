# Changelog

## 27.2.0-beta.7 — 2026-12-28

- `orderPlace` takes from its input no key a formula of the order keeps out of `create`, and fills the values a formula fills there (#656).

## 27.2.0-beta.6 — 2026-12-27

- The first version, experimental: the formulas `sellable`, `stocked`, `cart` and `orderable`, a store whose stock is taken by atomic conditional writes, whose totals are computed on the server and whose orders are paid through `@afora/payments` (#656).
- `sellable` products with a sensitive or encrypted `name` or `price`, and `stocked` ones with an encrypted `stock`, are refused when the cart, the order or the use case is declared.
- A refund is written on the order first and made by a job, so an interrupted one is repeated and made once. An order whose charge failed or expired is charged again, and of two payments one is kept and the other refunded (#656).
