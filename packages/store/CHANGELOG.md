# Changelog

## Unreleased

- The first version, experimental: the formulas `sellable`, `stocked`, `cart` and `orderable`, a store whose stock is taken by atomic conditional writes, whose totals are computed on the server and whose orders are paid through `@afora/payments` (#656).
- A refund is written on the order first and made by a job, so an interrupted one is repeated and made once. An order whose charge failed or expired is charged again, and of two payments one is kept and the other refunded (#656).
