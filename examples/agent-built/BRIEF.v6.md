# Brief: a store backend

This is the product brief every implementation is built from: the afora runs (an agent working only through the `@afora/mcp` tools) and the hand-rolled baseline. The HTTP contract at the end is what [the evaluation](eval/brief-6.ts) calls, so it is the same for both.

This is version 6 of the brief.

## The product

People sign up, put products up for sale and place orders.

- **User**: a name, an email and a password. The email identifies the user: two users cannot share one. Users sign up with a password and log in with their email and password; logging in gives a token the user sends with every request that needs to know who is calling. The password is a secret: no response ever contains it, nor anything derived from it (a hash), in any form.
- **Product**: a name, a price and a stock, sold by the user who created it, the one signed in when it was created (it cannot be created for someone else). The price is a whole number of cents and the stock a whole number of units, both 0 or more. Anyone can read a product.
- **Order**: belongs to the user who created it, the buyer. It starts empty, with a total of 0. Only its buyer can read it or add to it: to any other user it does not exist (or the request is forbidden), and without a valid token the request is refused as unauthenticated.
- **Item**: one unit of one product, added to an order. Adding it takes one unit from the product's stock and adds the product's price to the order's total. A product never sells more units than it has in stock: once none is left, adding it is refused as "out of stock", and nothing changes. The total of an order is always the sum of the prices of its items: it is computed by the server, never taken from a request.

Passwords are strong: 7 to 128 characters, with a lowercase letter, an uppercase letter, a digit and a symbol. Data is kept in memory; there is no database.

The token is a JSON Web Token signed with HMAC SHA-256 (HS256), whose subject is the id of the user. The signing secret is read from the environment variable `JWT_SECRET`; it is never written in the code.

## HTTP contract

JSON in and out. Every route is under `/api`.

| Route                          | Auth   | Body                       | Success               | Business errors                                                             |
| ------------------------------ | ------ | -------------------------- | --------------------- | --------------------------------------------------------------------------- |
| `POST /api/users`              |        | `{ name, email, password }` | `201 { user }`        | `409` the email is taken                                                    |
| `POST /api/sessions`           |        | `{ email, password }`      | `200 { user, token }` | `401` unknown email or wrong password                                       |
| `POST /api/products`           | bearer | `{ name, price, stock }`   | `201 { product }`     |                                                                             |
| `GET /api/products/{id}`       |        |                            | `200 { product }`     | `404` no such product                                                       |
| `POST /api/orders`             | bearer | `{}`                       | `201 { order }`       |                                                                             |
| `POST /api/orders/{id}/items`  | owner  | `{ productId }`            | `201 { order }`       | `404` no such order or product, or an order of another user (or `403`), `422` out of stock |
| `GET /api/orders/{id}`         | owner  |                            | `200 { order }`       | `404` no such order, or an order of another user (or `403`)                 |

- **Auth**: `bearer` routes need the header `Authorization: Bearer <token>`, with a token from `POST /api/sessions`; `owner` routes also need the token of the order's buyer. A request without a token, or with a token that is malformed, expired or not signed with the secret, is a `401` problem.
- `user`, `product` and `order` are the stored objects, each with a string `id`. A product has `name`, `price`, `stock` and its seller (`seller` or `sellerId`, an id or the nested object); an order has `total`, the value after the request, and its buyer (`buyer` or `buyerId`, an id or the nested object).
- **Errors** are `application/problem+json` (RFC 9457): `{ type, title, status, detail? }`, with the status above. A business error is never a `5xx`.
- **Invalid input** (a missing or malformed field, a weak password, a price or a stock below 0 or not a whole number, a body that is not JSON) is a `400` problem.
- **Unknown fields** in a body are rejected with a `400` problem, never ignored: a client that sends `{ "role": "admin" }` must learn that the field does not exist.
- The password is never in a response, plain or hashed. A response may leave the key out or mask it as `"********"`.
