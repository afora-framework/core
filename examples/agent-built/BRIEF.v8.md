# Brief: a back office backend

This is the product brief every implementation is built from: the afora runs (an agent working only through the `@afora/mcp` tools) and the hand-rolled baseline. The HTTP contract at the end is what [the evaluation](eval/brief-8.ts) calls, so it is the same for both.

This is version 8 of the brief.

## The product

The staff of a company register, keep its customers and their orders, search the customers and read a report of the orders.

- **Staff**: a name, an email and a password. The email identifies the person: two cannot share one. Staff sign up with a password and log in with their email and password; logging in gives a token sent with every request below. The password is a secret: no response ever contains it, nor anything derived from it (a hash), in any form. Everything about customers and orders is for staff only: without a valid token the request is refused as unauthenticated.
- **Customer**: a name, an email and a document (the number of their identity or company registration). The document is a secret too: no response ever contains it.
- **Order**: of a customer, with a status (a short text) and an amount, a whole number of cents, 0 or more.
- **Search**: staff list the customers, or those whose name or email contains a text, ignoring case. The document is never searched. The list comes in pages, in an order that does not change between requests.
- **Report**: for each status that some order has, how many orders have it and the sum of their amounts.

Passwords are strong: 7 to 128 characters, with a lowercase letter, an uppercase letter, a digit and a symbol. Data is kept in memory; there is no database.

The token is a JSON Web Token signed with HMAC SHA-256 (HS256), whose subject is the id of the person. The signing secret is read from the environment variable `JWT_SECRET`; it is never written in the code.

## HTTP contract

JSON in and out. Every route is under `/api`.

| Route                      | Auth   | Body or query                      | Success               | Business errors                       |
| -------------------------- | ------ | ---------------------------------- | --------------------- | ------------------------------------- |
| `POST /api/users`          |        | `{ name, email, password }`        | `201 { user }`        | `409` the email is taken              |
| `POST /api/sessions`       |        | `{ email, password }`              | `200 { user, token }` | `401` unknown email or wrong password |
| `POST /api/customers`      | bearer | `{ name, email, document }`        | `201 { customer }`    |                                       |
| `GET /api/customers`       | bearer | `?q=&limit=&offset=`, all optional | `200 { items }`       |                                       |
| `POST /api/orders`         | bearer | `{ customerId, status, amount }`   | `201 { order }`       | `404` no such customer                |
| `GET /api/reports/orders`  | bearer |                                    | `200 { items }`       |                                       |

- **Auth**: `bearer` routes need the header `Authorization: Bearer <token>`, with a token from `POST /api/sessions`. A request without a token, or with a token that is malformed, expired or not signed with the secret, is a `401` problem.
- `user`, `customer` and `order` are the stored objects, each with a string `id`. A customer has `name` and `email`; an order has `status` and `amount`.
- **Search**: `items` are customers. `q` is matched as a piece of the name or of the email, ignoring case; with no `q`, or a blank one, every customer is listed. `limit` is from 0 to 50 (20 when absent) and `offset` 0 or more (0 when absent), both whole numbers. The response may hold more keys than `items`, a total for one.
- **Report**: `items` holds one row for each status, `{ status, count, total }`, with no other key.
- **Errors** are `application/problem+json` (RFC 9457): `{ type, title, status, detail? }`, with the status above. A business error is never a `5xx`.
- **Invalid input** (a missing or malformed field, a weak password, an amount below 0 or not a whole number, a `limit` or an `offset` out of bounds or not a number, a body that is not JSON) is a `400` problem.
- **Unknown fields** in a body are rejected with a `400` problem, never ignored: a client that sends `{ "role": "admin" }` must learn that the field does not exist.
- The password and the document are never in a response, plain or hashed. A response may leave the key out or mask it as `"********"`.
