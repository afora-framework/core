# Shared documents

A workspace of documents shared by a team, whole in [`afora.json`](afora.json): no use case is written by hand. It shows [teams](../../docs/teams.md) and [API keys](../../docs/auth.md#api-keys), both experimental. Besides the spec, three files are written by hand: the mail service [`src/mail.ts`](src/mail.ts), which keeps what it is asked to send in memory, [`src/server.ts`](src/server.ts), which serves the app, and [`catalogs.ts`](catalogs.ts), which gives the generator the stage of the HTTP sink.

```sh
bun install
bun run generate                     # src/domain from afora.json
JWT_SECRET=... bun run start         # JWT_SECRET: at least 32 characters
bun test
```

The data and the mail are in memory, and `docs.example` stands for your pages: the server keeps the links in `outbox` and shows them nowhere. To follow the whole path, call the app from a test, as [`team.test.ts`](team.test.ts) does.

## Who does what

| Scope                                 | owner | editor | reader |
| ------------------------------------- | ----- | ------ | ------ |
| `workspace:member` (list the members) | yes   | yes    | yes    |
| `documents:read`                      | yes   | yes    | yes    |
| `documents:write`, `keys:manage`      | yes   | yes    |        |
| `members:manage`                      | yes   |        |        |

`workspace:member` is held by every member and can be given to no API key, so only people read who is in a workspace. Any owner or editor can delete any document, and whoever holds `keys:manage` can revoke any key of the workspace. A member of any role can leave (`POST /members/removal` with their own account id), except the last owner, who gets a 409.

## The path

1. **Sign in** with a link sent by email: `POST /sign-in`, then `POST /sign-in/finish` with the token of the link. The link works only in the browser that asked for it, which holds a cookie from that call. The account is made on the first time, with its email proven. The access token lasts 15 minutes; `POST /sign-in/refresh` gives another one for the refresh token, and `POST /sign-out` ends the session.
2. **Make a workspace** (`POST /workspaces`). Whoever makes it is its owner. The calls about one workspace name it in the `x-workspace` header, and are checked against the caller's membership in it. After a new sign-in, `GET /my-workspaces` gives the ids of one's workspaces and one's role in each (not their titles).
3. **Invite** by email (`POST /invitations`). A job sends the link, in a mail that says who invites, to which workspace and as what. The person accepts with the token of the link, or picks the invitation from `GET /my-invitations` and sends its `id`, both to `POST /join`. The list comes in pages: send the `next` of one as the `after` of the following, until there is none.
4. **Manage**: `GET /members`, `POST /members/role`, `POST /members/removal`, `GET` and `DELETE /invitations`.
5. **Write** with `POST /documents`, read with `GET`, remove with `DELETE`.
6. **Give a program a key** (`POST /keys`), list and revoke them. The program sends it as `Authorization: Bearer <key>` with the workspace header. The key stops after 90 days at most, when it is revoked, and when its maker leaves, is removed or gets a role without one of its scopes.

## Limits of sign-in

`POST /sign-in` answers five times in 15 minutes for an email, and five times for an address. The address is the `x-real-ip` header: run the app behind a proxy that always writes it, replacing what the caller sent. A call without it is a 400. The limit by address does not remove this: anyone who knows an email can use up its five requests, and its owner gets a 429 until the window ends.
