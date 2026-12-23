# Shared documents

A workspace of documents shared by a team, whole in [`afora.json`](afora.json): no use case is written by hand. It shows [teams](../../docs/teams.md) and [API keys](../../docs/auth.md#api-keys), both experimental. The one file written by hand besides the spec is the mail service, [`src/mail.ts`](src/mail.ts), which keeps what it is asked to send in memory.

```sh
bun install
bun run generate                     # src/domain from afora.json
JWT_SECRET=... bun run start         # JWT_SECRET: at least 32 characters
bun test
```

The data and the mail are in memory, and `docs.example` stands for your pages: the server keeps the links in `outbox` and shows them nowhere. To follow the whole path, call the app from a test, as [`team.test.ts`](team.test.ts) does.

## Who does what

| Scope                                | owner | editor | reader |
| ------------------------------------ | ----- | ------ | ------ |
| `workspace:member`, `documents:read` | yes   | yes    | yes    |
| `documents:write`, `keys:manage`     | yes   | yes    |        |
| `members:manage`                     | yes   |        |        |

`workspace:member` is what every member holds, so that leaving (`POST /members/removal` of oneself) asks for no more than being there. Whoever holds `keys:manage` can revoke any key of the workspace.

## The path

1. **Sign in** with a link sent by email: `POST /sign-in`, then `POST /sign-in/finish` with the token of the link. The account is made on the first time, with its email proven.
2. **Make a workspace** (`POST /workspaces`). Whoever makes it is its owner. The calls about one workspace name it in the `x-workspace` header, and are checked against the caller's membership in it.
3. **Invite** by email (`POST /invitations`). A job sends the link. The person accepts with the token of the link, or picks the invitation from `GET /my-invitations` and sends its `id`, both to `POST /join`.
4. **Manage**: `GET /members`, `POST /members/role`, `POST /members/removal`, `GET` and `DELETE /invitations`.
5. **Write** with `POST /documents`, read with `GET`, remove with `DELETE`.
6. **Give a program a key** (`POST /keys`), list and revoke them. The program sends it as `Authorization: Bearer <key>` with the workspace header. The key stops when its maker is removed, or gets a role without one of its scopes.
