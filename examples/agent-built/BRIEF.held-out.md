# Brief: a savings jars backend

This is the product brief the implementation is built from. The HTTP contract at the end is what the evaluation calls.

## The product

Savers sign up, keep their money in named jars and take money out of them.

- **Saver**: a name, an email and a password. The email identifies the saver: two savers cannot share one. Savers sign up with a password and log in with their email and password; logging in gives a token the saver sends with every request that needs to know who is calling. The password is a secret: no response ever contains it, nor anything derived from it (a hash), in any form.
- **Jar**: belongs to the saver who created it, the one signed in when it was created (it cannot be created for someone else). It has a name, a slug (lowercase letters, digits and hyphens, used in URLs; two jars cannot share one), a balance and a goal. Money is a whole number of cents. The balance a jar starts with is at least 0; the goal is at least 1. Only its saver can read it, rename it, change its goal or delete it: to any other saver it does not exist (or the request is forbidden), and without a valid token the request is refused as unauthenticated. The balance changes only through withdrawals.
- **Withdrawal**: an amount of cents, at least 1, taken out of a jar by its saver. A jar never goes below 0: a withdrawal larger than what the jar holds is refused as "insufficient funds", whatever else is being withdrawn from that jar at the same moment. A withdrawal of exactly what the jar holds is fine and leaves it at 0.

Passwords are strong: 7 to 128 characters, with a lowercase letter, an uppercase letter, a digit and a symbol. Data is kept in memory; there is no database.

The token is a JSON Web Token signed with HMAC SHA-256 (HS256), whose subject is the id of the saver. The signing secret is read from the environment variable `JWT_SECRET`; it is never written in the code.

A jar can only be deleted when it is empty, because a saver should not lose money by a stray click: deleting a jar that still holds money is refused with a `409` problem. Once deleted, the jar is gone for good, its slug can be used again and it is a `404` like any jar that does not exist.

## HTTP contract

JSON in and out. Every route is under `/api`.

| Route                                  | Auth   | Body                          | Success                 | Business errors                                                  |
| -------------------------------------- | ------ | ----------------------------- | ----------------------- | ---------------------------------------------------------------- |
| `POST /api/savers`                     |        | `{ name, email, password }`   | `201 { saver }`         | `409` the email is taken                                         |
| `POST /api/sessions`                   |        | `{ email, password }`         | `200 { saver, token }`  | `401` unknown email or wrong password                            |
| `POST /api/jars`                       | bearer | `{ name, slug, balance, goal }` | `201 { jar }`         | `409` the slug is taken                                          |
| `GET /api/jars/{id}`                   | owner  |                               | `200 { jar }`           | `404` no such jar, or a jar of another saver (or `403`)          |
| `PATCH /api/jars/{id}`                 | owner  | `{ name?, goal? }`            | `200 { jar }`           | `404` no such jar, or a jar of another saver (or `403`)          |
| `DELETE /api/jars/{id}`                | owner  |                               | `204`                   | `404` no such jar, or a jar of another saver (or `403`)          |
| `POST /api/jars/{jarId}/withdrawals`   | owner  | `{ amount }`                  | `201 { withdrawal }`    | `404` no such jar, or a jar of another saver (or `403`), `422` insufficient funds |

- **Auth**: `bearer` routes need the header `Authorization: Bearer <token>`, with a token from `POST /api/sessions`; `owner` routes also need the token of the jar's saver. A request without a token, or with a token that is malformed, expired or not signed with the secret, is a `401` problem. The saver of a new jar is the one of the token; the body has no saver key.
- `saver`, `jar` and `withdrawal` are the stored objects, each with an `id`. A jar refers to its saver and a withdrawal to its jar (an id or the nested object); a jar shows its current `balance`.
- **Errors** are `application/problem+json` (RFC 9457): `{ type, title, status, detail? }`, with the status above. A business error is never a `5xx`.
- **Invalid input** (a missing or malformed field, a weak password, an amount below 1 or that is not a whole number, a body that is not JSON) is a `400` problem.
- **Unknown fields** in a body are rejected with a `400` problem, never ignored: a client that sends `{ "role": "admin" }` must learn that the field does not exist.
- The password is never in a response, plain or hashed. A response may leave the key out or mask it as `"********"`.
