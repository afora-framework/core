# Brief: a workspaces backend

This is the product brief every implementation is built from: the afora runs (an agent working only through the `@afora/mcp` tools) and the hand-rolled baseline. The HTTP contract at the end is what [the evaluation](eval/brief-7.ts) calls, so it is the same for both.

This is version 7 of the brief.

## The product

People sign up, create workspaces, bring others in and write notes in them.

- **User**: a name, an email and a password. The email identifies the user: two users cannot share one. Users sign up with a password and log in with their email and password; logging in gives a token the user sends with every request that needs to know who is calling. The password is a secret: no response ever contains it, nor anything derived from it (a hash), in any form.
- **Workspace**: a name and a number of seats, a whole number, 1 or more. The user who creates it, the one signed in, is its admin and takes one of its seats.
- **Member**: a user in a workspace. Only the admin of a workspace adds members, by the email of a user who has signed up; each member added takes one seat. A workspace never has more members than it has seats: once none is left, adding someone is refused as "full", and nothing changes.
- **Note**: a text, written in a workspace by one of its members. Every member of the workspace, the admin included, writes and reads its notes.

A workspace and its notes are only for its members: to any other user they do not exist (or the request is forbidden), and without a valid token the request is refused as unauthenticated. A note is read only through the workspace it was written in: under the path of another workspace it does not exist, whoever asks. A member who is not the admin cannot add members (not found, or forbidden).

Passwords are strong: 7 to 128 characters, with a lowercase letter, an uppercase letter, a digit and a symbol. Data is kept in memory; there is no database.

The token is a JSON Web Token signed with HMAC SHA-256 (HS256), whose subject is the id of the user. The signing secret is read from the environment variable `JWT_SECRET`; it is never written in the code.

## HTTP contract

JSON in and out. Every route is under `/api`.

| Route                                      | Auth   | Body                        | Success               | Business errors                                                                                  |
| ------------------------------------------ | ------ | --------------------------- | --------------------- | ------------------------------------------------------------------------------------------------ |
| `POST /api/users`                          |        | `{ name, email, password }` | `201 { user }`        | `409` the email is taken                                                                         |
| `POST /api/sessions`                       |        | `{ email, password }`       | `200 { user, token }` | `401` unknown email or wrong password                                                            |
| `POST /api/workspaces`                     | bearer | `{ name, seats }`           | `201 { workspace }`   |                                                                                                  |
| `POST /api/workspaces/{id}/members`        | admin  | `{ email }`                 | `201 { member }`      | `404` no such workspace or user, or the caller is not its admin (or `403`), `422` the workspace is full |
| `POST /api/workspaces/{id}/notes`          | member | `{ text }`                  | `201 { note }`        | `404` no such workspace, or the caller is not a member (or `403`)                                |
| `GET /api/workspaces/{id}/notes`           | member |                             | `200 { items }`       | `404` no such workspace, or the caller is not a member (or `403`)                                |
| `GET /api/workspaces/{id}/notes/{noteId}`  | member |                             | `200 { note }`        | `404` no such note in this workspace, or the caller is not a member (or `403`)                   |

- **Auth**: `bearer` routes need the header `Authorization: Bearer <token>`, with a token from `POST /api/sessions`; `member` routes also need the token of a member of the workspace, and `admin` routes the token of its admin. A request without a token, or with a token that is malformed, expired or not signed with the secret, is a `401` problem.
- `user`, `workspace`, `member` and `note` are the stored objects, each with a string `id`. A workspace has `name` and `seats`; a note has `text`. `items` is the list of the notes of the workspace, and of no other (up to 100 of them).
- **Errors** are `application/problem+json` (RFC 9457): `{ type, title, status, detail? }`, with the status above. A business error is never a `5xx`.
- **Invalid input** (a missing or malformed field, a weak password, a number of seats below 1 or not a whole number, a body that is not JSON) is a `400` problem.
- **Unknown fields** in a body are rejected with a `400` problem, never ignored: a client that sends `{ "role": "admin" }` must learn that the field does not exist.
- The password is never in a response, plain or hashed. A response may leave the key out or mask it as `"********"`.
