# A store

A store whole in [`afora.json`](afora.json), made of the formulas of [`@afora/store`](../../packages/store/README.md): no use case is written by hand. Besides the spec, three files are written by hand: the payment service [`src/gateway.ts`](src/gateway.ts), a gateway in memory, [`src/server.ts`](src/server.ts), which serves the app, and [`catalogs.ts`](catalogs.ts), which gives the generator the stage of the HTTP sink and the formulas. A project that installs the packages needs no `catalogs.ts`.

```sh
bun install
bun run generate      # src/domain from afora.json
JWT_SECRET=... PAYMENTS_WEBHOOK_SECRET=... bun run start
bun test
```

`JWT_SECRET` has at least 32 characters, and `PAYMENTS_WEBHOOK_SECRET` is `whsec_` and a base64 text. The data and the payments are in memory, so nobody can pay on the running server: [`store.test.ts`](store.test.ts) plays the payer.

## The path

1. **The store** puts a product on sale: `POST /products`, then `POST /products/{id}/offer`, with the scope `staff`.
2. **Anyone** reads `GET /products`, opens a cart with `POST /cart/guest` and fills it with `PUT /cart/guest/items/{productId}`. The key of the answer goes in the header `cart-key`.
3. **Signed in**, a customer takes that cart over with `POST /cart/claim`, and orders it with `POST /orders` and an `address`. The stock is taken here. When there is not enough, the answer is a 409 and nothing changed.
4. **To pay**, `POST /orders/{id}/pay` gives the page of the gateway. Its webhook, `POST /orders/webhook`, marks the order paid, once however many times it is sent.
5. **An order nobody pays** in 30 minutes is cancelled, and its products go back to the stock.
6. **The store** refunds with `POST /orders/{id}/refund`. A job asks the gateway for it, and the order is `refunded` once it is made.

The guide is in [A store](../../docs/store.md).
