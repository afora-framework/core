# Teams

**Experimental**, in every part: it may change in any release.

A team is a tenant with people in it: a workspace, a project, a clinic. Each person has a role there, and the role says what they may do. The application names the roles; afora keeps the rules that are the same everywhere: a team always has an owner, and nobody gives, changes or takes away more than they hold. The use cases of this page keep those rules; [what stays with the application](#what-stays-with-the-application) says what they do not cover.

- [Declaring a team](#declaring-a-team)
- [The use cases](#the-use-cases)
- [Who may do what](#who-may-do-what)
- [What holds when calls run at once](#what-holds-when-calls-run-at-once)
- [The role in the rest of the API](#the-role-in-the-rest-of-the-api)
- [The API keys of a team](#the-api-keys-of-a-team)
- [Reading the members](#reading-the-members)
- [Inviting](#inviting)
- [In an afora.json](#in-an-aforajson)
- [What is refused](#what-is-refused)
- [What stays with the application](#what-stays-with-the-application)

## Declaring a team

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	inMemoryProvider,
	repositoryOf,
} from "@afora/core";
import { teamOf } from "@afora/core/experimental";

const provider = inMemoryProvider();

class Workspace extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Workspace" },
) {}
class Account extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email })),
	{ name: "Account", unique: ["email"] },
) {}
class Member extends entityOf(
	blueprintOf((ctx) => ({ nickname: ctx.optional.string })),
	{
		name: "Member",
		versioned: true,
		change: ["nickname"],
		plugins: (ctx) => [ctx.teamMember],
	},
) {}

const Workspaces = repositoryOf({
	entity: Workspace,
	actions: ["create", "findById"],
	provider,
});
const Accounts = repositoryOf({
	entity: Account,
	actions: ["create", "findById"],
	provider,
});
const Members = repositoryOf({
	entity: Member,
	actions: ["findMany", "count", "create", "update", "delete"],
	provider,
});

const Crew = teamOf({
	name: "Crew",
	teams: Workspaces,
	members: Members,
	accounts: Accounts,
	context: "workspaceId",
	roles: {
		owner: ["entries:read", "entries:write", "members:manage"],
		editor: ["entries:read", "entries:write"],
		reader: ["entries:read"],
	},
	owner: "owner",
	manage: "members:manage",
});

const caller = { context: { userId: "subject" } } as const;

const Teams = commandOf({
	name: "Teams",
	transaction: true,
	useCases: (ctx) => ({
		create: ctx.teamCreate(Workspaces, { team: Crew, access: caller }),
		role: ctx.teamRole(Workspaces, { team: Crew, access: caller }),
		remove: ctx.teamRemove(Workspaces, { team: Crew, access: caller }),
	}),
});
```

Each runs as any operation of a command. Over HTTP, `access.context` fills `userId` with who was authenticated; in a test or a script, the context gives it:

<!-- docs:code continue -->
```ts
const ana = await Accounts.create({ email: "ana@example.com" });
const bia = await Accounts.create({ email: "bia@example.com" });
const { item: workspace } = await Teams.run(
	"create",
	{ title: "Docs" },
	{ context: { userId: ana.id } },
);
await Members.create({
	teamId: workspace.id,
	memberId: bia.id,
	role: "reader",
});

const { item: member } = await Teams.run(
	"role",
	{ memberId: bia.id, role: "editor" },
	{ context: { workspaceId: workspace.id, userId: ana.id } },
);
member.role; // "editor"
```

| Setting    | What it says                                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------------------------------- |
| `teams`    | The repository of the tenant, with `findById` (and `create`, for `teamCreate`).                                      |
| `members`  | The repository of the members, with `findMany`, `count`, `create`, `update` and `delete`.                            |
| `accounts` | The repository of who signs in, with `findById`. The id of an account is the subject of its token.                   |
| `context`  | The context key that says the team of a call: the one the `scope` of your other repositories names.                  |
| `roles`    | The scopes of each role, by its name. A role may hold none.                                                          |
| `owner`    | The role that owns. It lists `manage` and every scope of the other roles.                                            |
| `manage`   | The scope a member needs to change the role of others or remove them.                                                |
| `keys`     | Optional: the repository of the [API keys of the team](#the-api-keys-of-a-team), with a `scope`.                      |

`invitations` and `verified`, both optional, are in [Inviting](#inviting).

Every application over one database declares the same team, `keys` and `invitations` included: `teamRemove` and `teamRole` end only what the declaration they run with names.

The first three repositories have no `scope`: creating a team happens before a call is in one. The use cases name the team in every read themselves.

The record plugin `teamMember` gives the entity of members four keys: `teamId`, `memberId` (the id of the account), `role`, and `membership`, a unique key made from the first two, so that an account is once in a team. None of the four can be in the `change` list of an entity: `entityOf` throws `InvalidRecordDeclaration`, since a role or an account would come from an input. Keys of your own are optional, since nothing gives them to a new member. The entity is `versioned: true`: a write of a member that was read before a change of role is then refused, and never brings the old role back.

## The use cases

The first argument is the repository given as `teams`, and `team` and `access` are required. `as` names the key of the response, `item` by default.

| Use case     | Input                                | Response              | What it does                                                 |
| ------------ | ------------------------------------ | --------------------- | ------------------------------------------------------------ |
| `teamCreate` | the keys of the tenant, as `create`  | `{ <as>: tenant }`    | Stores the tenant and makes who calls its first owner.       |
| `teamRole`   | `{ memberId, role }`                 | `{ <as>: member }`    | Gives a member another role.                                 |
| `teamRemove` | `{ memberId }`                       | `{ <as>: member }`    | Removes a member, or lets the caller leave.                  |

- **`memberId` is the id of the account**, not of the row of the member.
- **The caller** is the context key that `access.context` fills with `"subject"`. An access that fills none, or two, is refused when the use case is declared: the request would otherwise say who is calling. The context of `teamRole` and `teamRemove` also has the key named by the team.
- **`teamCreate`** takes the options of [`create`](std-use-cases.md#options) but `owner`. The others take `as`, `errors` (`{ notFound }`, the exception for an account that is not in the team), `before`, `after`, `dependencies` and `throws`. Their hooks run while the team is held, once the caller may do it: keep them short, and call no service there. The input that was checked is the one that is written, so what `before` gives back is not read.

| Error                   | Status | When                                                                                                    |
| ----------------------- | ------ | ------------------------------------------------------------------------------------------------------- |
| `Forbidden`             | 403    | The caller may not do this. Why is in the `details` of the exception, below.                            |
| `UseCaseEntityNotFound` | 404    | The caller manages, and the account is not in the team.                                                 |
| `TeamNeedsOwner`        | 409    | The team would have no owner.                                                                           |

The message of a `Forbidden` is always the same. `error.details.reason` says `"tenant"` (the caller is not in the team, or there is no such team), `"scope"` (with the ones they lack in `error.details.scopes`) or `"owner"`. An HTTP answer does not carry it: read it in a log or a test.

## Who may do what

- **Changing or removing someone needs `manage`.** Leaving needs no scope.
- **Nobody goes past what they hold.** A member with `manage` gives a role only if they hold each of its scopes, and changes or removes only who has such a role. This holds for their own role too.
- **Only an owner makes, changes or removes an owner,** and also a member whose stored role the team no longer declares.
- **The role is read from the store at each call,** not from the token, so a role taken away stops working in these use cases at once.
- **A stranger learns nothing.** Someone out of the team gets the same answer for a team that exists and one that does not, and who does not manage is not told whether an account is a member.
- **An administrator of the platform is a stranger** in a team they are not in. For support, give the application a use case of its own.
- **An API key is not a member**: its caller is not an account, so the use cases of the team refuse it. The standard `list` and `delete` over the invitations check only the scope, and [take a key that holds it](#inviting).

## What holds when calls run at once

`teamRole` and `teamRemove` hold the row of the tenant until their transaction ends, and read the caller again once they hold it. Two owners who leave at the same time run one after the other, and the second is refused. A manager who loses the role while their call waits is refused with the role they have by then. `teamInvite` and `teamJoin` do the same, so an invitation is accepted once, and an email invited twice at once has one. With a limit of seats, invitations accepted at once never take the team past it: those left over are refused with `TeamSeatsTaken` and stay.

That needs a command with `transaction: true` and a provider whose reads can hold a row (`capabilities.locks`): without the first, the command throws when it is declared; without the second, the declaration that gets the provider throws (the use case, the command or the application). In memory, `@afora/drizzle` on Postgres and on synchronous SQLite have it; `@afora/dynamodb` does not.

- **On Postgres use `read committed`,** the default. At `repeatable read` or above, a call that waited still reads the members as they were when its transaction began, and nothing fails: two owners who leave at once can leave the team without one, and a role taken away meanwhile still counts for that call.
- **While a team is held, what refers to it waits.** On Postgres, inserting a row with a foreign key to the tenant takes a lock on the row of the tenant, so it waits for the transaction to end. Another reason to keep the hooks short.
- **A member that another call is writing** gets the new role all the same: `teamRole` reads and writes the row again. Give the repository of the members `findById` and it holds the row to do so, so that no other write comes first again; without it, it tries many times, and under constant writes may still answer `RepositoryConcurrencyConflict` (409). The team stays held meanwhile. On Postgres, a row inserted at that moment that refers to both the member and the team may end in `RepositoryDeadlock`: run [that call again](troubleshooting.md#repositorydeadlock).
- An operation that changes several teams in one transaction must take them in one order, by id, or two of them may wait for each other (`RepositoryDeadlock`).

## The role in the rest of the API

The use cases of a team read the role themselves. For every other operation, `auth.team` of an HTTP sink reads it, and names the repository given as `members`:

```json
{
	"auth": {
		"jwt": { "secret": { "env": "JWT_SECRET" } },
		"team": { "repository": "Members" }
	},
	"context": { "headers": { "workspaceId": "x-workspace" } }
}
```

An operation then says the scope it needs and the tenant it is needed in, with [`access.tenant`](auth.md#access-per-tenant): `{ "scopes": ["entries:write"], "tenant": { "context": "workspaceId" } }`. On each call the sink reads the member the caller is in that tenant, and they hold the scopes of their role there, and none in a tenant they are not in.

- **A role taken away stops at the next request.** The token says who calls, not what they may do. A request already past the check ends with the role it had.
- **A team that was deleted gives nobody a scope,** for good or softly, also when its members are still in the store. So the application registers the repository given as `teams`.
- **It costs two reads of one row each,** the member and the team, sent together (and those of the `relations` of the tenant, if it has any), for each call of an operation with `access.tenant`, whatever the number of teams of the caller. An operation without one reads nothing. When the read fails, the request does too.
- **Nothing else gives a scope in a tenant.** `auth.jwt.tenants` is refused beside it, and what an `authenticator` of the hooks says of `tenants` is not used. The `scopes` of the token itself still count everywhere: keep them for who runs the platform.
- **Every operation of the output has the same kind of tenant.** One whose `access.tenant` names another context key than the team is refused when the output is built.
- **An API key** keeps the scopes and the tenant it was made with, and is not read as a member.
- **A WebSocket** with a fixed `principal` keeps the role it had when it opened. Give its sink an `authenticator`, which is asked on each message.
- **A [limit](auth.md#limiting-calls) counted per tenant alone counts strangers too** on a use case that checks the member inside, as those of a team do, with no `access.tenant` and `scopes`: the calls of accounts outside the team spend it. Put `"subject"` in its `per`, or give the access `tenant` and `scopes`.
- `mcpTools` has no `auth.team`: give the `tenants` of the caller in an `authenticator`.

## The API keys of a team

An [API key](auth.md#the-keys-of-a-tenant) does not follow who made it. In a team, name the scoped repository of the keys in `keys`, and the team in each `apiKeyCreate` over it:

<!-- docs:code skip: a part of the declarations above -->
```ts
const Crew = teamOf({ /* as above */ keys: WorkspaceKeys });

ctx.apiKeyCreate(WorkspaceKeys, {
	team: Crew,
	scopes: ["entries:read", "entries:write"],
	access: {
		scopes: ["members:manage"],
		tenant: { context: "workspaceId" },
		context: { userId: "subject" },
	},
});
```

- **`teamRemove` revokes the keys the member made in the team,** in the same transaction.
- **`teamRole` revokes those with a scope the new role lacks,** which the member could not make now. The others stay.
- **`apiKeyCreate` reads the role while the team is held,** and gives only scopes of that role. A key asked for during a removal is made before it, and revoked by it, or refused. So the command needs `transaction: true`.
- **An `apiKeyCreate` over the same entity that names no team is refused,** whichever is declared first.
- The repository has a `scope` with the `context` of the team, `findMany` and `update`, and its entity is versioned. With `findById` too, a key that another call is writing is revoked with its row held.
- **The entity of the keys belongs to one `teamOf`,** and the key of its `scope` holds the same type as the id of a team.
- **A key that was deleted never works again:** the standard `restore` is refused over an entity with `apiKey`. A repository of yours that restores one brings it back, with what it could do.
- **The keys of a deleted team live until they are revoked.** Declare the team their [parent](repositories.md#parents), so that they go with it.
- **A member deleted by hand keeps their keys:** only `teamRemove` revokes them.
- **Taking a scope from a role in the declaration** changes no key already made with it: revoke those yourself.

An `afora.json` gets a warning for each of these:

- `team_without_keys`: an output has `auth.apiKey` and `auth.team`, and the team has no `keys`.
- `team_roles_not_read`: an output reads tokens and serves operations with `access.tenant` in a team, and has neither `auth.team` nor `auth.jwt.tenants`. Every member would get a 403.
- `team_scope_without_role`: a scope that no role has is asked for in a team or listed in its `apiKeyCreate`.
- `team_without_authentication`: an output has `auth.team` and no `auth.jwt`.

## Reading the members

A repository of the same entity with a `scope` gives the members of one team, and the standard `list` works over it:

<!-- docs:code continue -->
```ts
const TeamMembers = repositoryOf({
	entity: Member,
	actions: ["findPage"],
	scope: { key: "teamId", context: "workspaceId" },
	provider,
});
const People = commandOf({
	name: "People",
	useCases: (ctx) => ({
		list: ctx.list(TeamMembers, {
			access: { scopes: ["entries:read"], tenant: { context: "workspaceId" } },
		}),
	}),
});
```

For the teams of the caller, use `list` over a repository without a scope, with `owner: { key: "memberId", context: "userId" }`. `update` works in the same two ways, for the keys of your own.

A list gives the whole entity, so an answer also has `membership`, or `invitation` in a list of invitations: the internal key that keeps one of each, made from the others. It holds no secret. Leave it out with a view, as below.

**The names of the members.** `memberId` is an id, and neither `list` nor `include` follows it to the account. Read the accounts beside the members, and let the page match them by id:

```json afora:partial
{
	"views": {
		"MemberView": {
			"of": "Member",
			"fields": { "memberId": "$.memberId", "role": "$.role" }
		},
		"PersonView": {
			"of": "User",
			"fields": { "id": "$.id", "email": "$.email" }
		}
	},
	"useCases": {
		"ListPeople": {
			"input": { "fields": {} },
			"response": {
				"fields": { "members": "MemberView[]", "accounts": "PersonView[]" }
			},
			"context": { "fields": { "workspaceId": "string" } },
			"dependencies": { "members": "TeamMembers", "accounts": "Users" },
			"access": {
				"scopes": ["entries:read"],
				"tenant": { "context": "workspaceId" }
			},
			"implementation": {
				"steps": [
					{ "find": "members.findMany", "args": [{ "limit": 100 }], "as": "members" },
					{
						"each": "$members",
						"item": "member",
						"steps": [
							{
								"find": "accounts.findById",
								"args": ["$member.memberId"],
								"as": "account"
							}
						],
						"collect": "$account",
						"as": "found"
					},
					{
						"return": {
							"members": { "view": "MemberView", "of": "$members" },
							"accounts": { "view": "PersonView", "of": "$found" }
						}
					}
				]
			}
		}
	}
}
```

That is one read by id for each member. For large teams, collect the ids in a `run` and read them at once with `{ "id": { "in": "$ids" } }`.

With `@afora/drizzle` both repositories use one table, derived with `scope: "teamId"`.

## Inviting

An invitation gives a role in the team to an email, whether it has an account or not. It needs two more settings of `teamOf`:

| Setting       | What it says                                                                                                                                                                                                            |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invitations` | The repository of the invitations, without a `scope`, with `findById`, `findMany`, `create`, `update` and `delete`. Its entity has the record plugin `teamInvitation` and `versioned: true`, deletes for good and is of one team. |
| `verified`    | Optional: the key of the accounts that holds their proven email, as [the email link](auth.md#a-link-sent-by-email) keeps it. With it, someone sees and accepts their invitations without the link.                       |

```ts
import {
	blueprintOf,
	commandOf,
	entityOf,
	repositoryOf,
	serviceOf,
	StdUseCases,
} from "@afora/core";
import { teamOf } from "@afora/core/experimental";

class Workspace extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ name: "Workspace" },
) {}
class Account extends entityOf(
	blueprintOf((ctx) => ({ email: ctx.email, provenEmail: ctx.optional.email })),
	{ name: "Account", unique: ["email"], sensitive: ["provenEmail"] },
) {}
class Member extends entityOf(
	blueprintOf(() => ({})),
	{ name: "Member", versioned: true, plugins: (ctx) => [ctx.teamMember] },
) {}
class Invitation extends entityOf(
	blueprintOf(() => ({})),
	{
		name: "Invitation",
		versioned: true,
		plugins: (ctx) => [ctx.teamInvitation],
	},
) {}

const Workspaces = repositoryOf({
	entity: Workspace,
	actions: ["create", "findById", "findMany"],
});
const Accounts = repositoryOf({
	entity: Account,
	actions: ["create", "findById"],
});
const Members = repositoryOf({
	entity: Member,
	actions: ["findMany", "count", "create", "update", "delete"],
});
const Invitations = repositoryOf({
	entity: Invitation,
	actions: [
		"findById",
		"findMany",
		"findCursor",
		"create",
		"update",
		"delete",
	],
	indexes: {
		byEmail: { where: ["email"], orderBy: "expiresAt" },
		byTeam: { where: ["teamId"] },
	},
});

const Crew = teamOf({
	name: "Crew",
	teams: Workspaces,
	members: Members,
	accounts: Accounts,
	invitations: Invitations,
	verified: "provenEmail",
	context: "workspaceId",
	roles: { owner: ["entries:read", "members:manage"], reader: ["entries:read"] },
	owner: "owner",
	manage: "members:manage",
});

const Mail = serviceOf<{ send(message: object): Promise<unknown> }>("mail");
const SendInvite = StdUseCases.context.teamInviteSend(Workspaces, {
	name: "SendInvite",
	team: Crew,
	mail: Mail,
	url: "https://app.example/join",
});
const caller = { context: { userId: "subject" } } as const;

const Invites = commandOf({
	name: "Invites",
	transaction: true,
	useCases: (ctx) => ({
		invite: ctx.teamInvite(Workspaces, {
			team: Crew,
			job: "sendInvite",
			access: {
				...caller,
				scopes: ["members:manage"],
				tenant: { context: "workspaceId" },
			},
			limits: [{ max: 20, per: "subject", window: { hours: 1 } }],
		}),
		mine: ctx.teamInvitations(Workspaces, {
			team: Crew,
			show: ["title"],
			access: caller,
		}),
		join: ctx.teamJoin(Workspaces, { team: Crew, access: caller }),
	}),
});
```

The application gives the `mail` service, a [`delivery`](jobs.md) and the job: `jobs: { sendInvite: { run: SendInvite } }`. The `access.tenant` of `teamInvite` is for an output with [`auth.team`](#the-role-in-the-rest-of-the-api); without one, leave `scopes` and `tenant` out, as the use case reads the role itself.

| Use case          | Input                | Response                                               | What it does                                                                   |
| ----------------- | -------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `teamInvite`      | `{ email, role }`    | `{ <as>: invitation }`                                 | Stores the invitation and the job that sends its link.                         |
| `teamInviteSend`  | that of its job      | `{ done }`                                             | Makes the link, stores its digest and sends it. No route: it is run by the job. |
| `teamInvitations` | `{ limit?, after? }` | `{ items: [{ id, teamId, role, expiresAt, team? }], next? }` | A page of the open invitations of the caller, in every team. Needs `verified`. |
| `teamJoin`        | `{ token }`, or `{ id }` with `verified` | `{ <as>: member }`                 | Accepts an invitation, once.                                                   |

- **`teamInvite`** takes `job`, `expiresIn` (seconds, from an hour to 30 days, 7 days by default), `as` and the hooks. Its caller needs `manage` and each scope of the role, as in `teamRole`.
- **`teamInviteSend`** takes `mail` and `url`, and `from`, `subject` and `text`, [the message](#the-message-of-an-invitation). When the mail fails it throws `TeamInviteNotSent`, and the job tries again; the link of the last message is the one that works.
- **`teamInvitations`** takes `show`: the keys of the tenant to give in `team`, none sensitive. It gives them in pages, the last to expire first: `limit` is 20 by default and 100 at most, and the `next` of a page is the `after` of the following one, absent on the last. Those of a team that was deleted are left out, so a page may be short, or empty, and have a `next`: read on while there is one, or many new invitations would keep an older one out of sight. The repository of the invitations then needs `findCursor` too. There is no use case to decline an invitation: it goes when it expires.
- **`teamJoin`** takes `as`, `errors` (`{ notFound }`) and the hooks. `before` gets the invitation as `entity`, and what it throws leaves it open.

**The page of the link.** The link is `<url>#token=<token>`: what comes after the `#` is sent to no server. The page reads it, asks the person to sign in and then to accept, and sends `{ token }` in the body of a post. A `teamJoin` with another method, or with its input in the URL, is refused: mail scanners open links too.

### The message of an invitation

`text` has `{link}`, and both `subject` and `text` may say more, by name:

```json afora:partial
{
	"useCases": {
		"SendInvite": {
			"generic": "teamInviteSend",
			"repository": "Workspaces",
			"options": {
				"team": "Crew",
				"mail": "mail",
				"url": "https://app.example/join",
				"subject": "{inviter.name} invites you to {team.title}",
				"text": "Accept to be {role} in {team.title}:\n\n{link}"
			}
		}
	}
}
```

- **`{role}`** is the name of the role, **`{team.<key>}`** a key of the tenant and **`{inviter.<key>}`** a key of the account that invites. Each holds a value and is not sensitive. Another name in braces, and `{link}` in the subject, are refused when the use case is declared, and by `afora check`.
- **A value cannot change the message.** Whoever makes a team chooses its name, and an invitation goes to any address. So a value is one line of 100 characters at most, without control characters, and what a mail program would turn into a link is split: `evil.com` reads `evil. com`, and `https://` loses its slashes. Names stay as they are written (`A/B Tests`, `v3.5`, `J.R.R. Tolkien`, and the joiners of Persian, Sinhala and emoji), except those that read as an address: `Node.js` becomes `Node. js`. A key that holds a URL is refused, since it would only come out broken. An email stays whole when its key is of the type `email`. A placeholder inside a value is not read.
- **It can still say anything in words:** a team can be called "Your account was blocked". Keep who sends clear in your own text, and [limit](auth.md#limiting-calls) `teamInvite` and `teamCreate`.
- An optional key with no value leaves its place empty. When the tenant or the account named is gone, nothing is sent.
- The message is text, as that of the [email link](auth.md#a-link-sent-by-email): neither takes a function or HTML.

**Who may accept.** The account must have the email that was invited, and the link, or an email that was proven. Signing up with the email of someone else gives neither. Every refusal is one 404: a link that was used, revoked, replaced or has expired, or that is of another email. A second click on "accept" is a 404 too, so let the page read whether the person is already in.

- **The link is a credential.** Whoever has it, and has no account yet, can sign up with the invited email and accept. When what the team holds needs more protection than that, ask for the email to be proven before the invitation is accepted.
- **Accepting proves no email.** It writes nothing on the account. When your application proves the email of an account that already existed, by a password reset for example, [end the sessions](auth.md#tokens-and-sessions) opened before it: whoever opened one could go on accepting in the name of that email.
- **An invitation depends on what its sender may do now.** It is refused while who sent it could not send it: a demotion pauses it, and it counts again if the sender gets the role back before it expires. Until then `teamInvitations` still lists it, and accepting it is a 404. `teamRemove` ends the ones the member sent, and the one for their own email.
- **A member who accepts keeps the role they have.** An invitation never changes it.
- **`teamInvite` reads no account,** so neither its answer nor its time says who has one. To say "already a member", read the members.
- **One invitation for each email in a team.** Inviting again replaces it, with a new id, and the link before stops working. Only who could give the role of the first may replace it while it is open.
- **To refuse a second invitation** instead of replacing the first, look for it in `before`, which runs while the team is held. `TeamInvitations` is the repository [below](#inviting), and `AlreadyInvited` an exception of yours, given a 409 in the `statuses` of the output:

<!-- docs:code skip: two options of teamInvite, shown alone -->
```ts
dependencies: { sent: TeamInvitations }, throws: [AlreadyInvited],
before: async ({ input, dependencies: { sent } }) => {
	const [open] = await sent.findMany({ where: { email: input.email } });
	if (open && new Date(open.expiresAt) > new Date()) throw new AlreadyInvited({ source: "Invite" });
},
```

- **Limit it.** Each call sends an email to an address its caller chooses. Without [`limits`](auth.md#limiting-calls) an `afora.json` gets the warning `team_invite_without_limits`. A limit per address, `per: ["subject", "input.email"]`, keeps the caller in it, or one team could use up the limit of another. Limit `teamCreate` too: who may make any number of teams may invite someone from each.
- An invitation that expired stays in the store until the email is invited again. The index `byEmail` keeps `teamInvitations` cheap.

**Listing and revoking** are the standard `list` and `delete` over a repository of the invitations with a `scope`. Its `access` says who may:

<!-- docs:code continue -->
```ts
const TeamInvitations = repositoryOf({
	entity: Invitation,
	actions: ["findById", "findPage", "delete"],
	scope: { key: "teamId", context: "workspaceId" },
});
const manager = {
	scopes: ["members:manage"],
	tenant: { context: "workspaceId" },
} as const;
const OpenInvites = commandOf({
	name: "OpenInvites",
	useCases: (ctx) => ({
		list: ctx.list(TeamInvitations, { access: manager }),
		revoke: ctx.delete(TeamInvitations, { access: manager }),
	}),
});
```

Whoever may call `delete` ends any invitation, one an owner sent too. Both check only the scope, so an [API key](#the-api-keys-of-a-team) that holds it lists and revokes them, and the list shows the emails that were invited: do not give that scope to keys that need neither.

With `@afora/drizzle` both repositories use one table, derived with `scope: "teamId"`.

A revocation and an acceptance at once give one of the two: the member, with a 404 for who revokes, or nobody, with a 404 for who accepts.

## In an afora.json

`teams` declares each team by a PascalCase name, with the settings of `teamOf` and its repositories by name. The option `team` of a use case names one, of this spec or of one it extends:

<!-- card: team-members | keywords: team, teams, member, members, membership, role, roles, owner, manage, workspace, organization, collaborators, leave, remove member, auth.team, x-workspace, list members, header, teamCreate, teamRole, teamRemove, last owner | names: Workspace=entity, Workspaces=repository, Member=entity, Members=repository, Users=repository, CreateWorkspace=useCase, GiveRole=useCase, Api=output -->
An owner always stays, and nobody gives a scope they lack. Declare `teamRemove` as `teamRole`; `memberId` is the account id.
The `access.tenant` of any use case then reads the role. List members with `list` over a repository scoped by `teamId`.

```json afora:partial
{
	"teams": {
		"Crew": {
			"teams": "Workspaces",
			"members": "Members",
			"accounts": "Users",
			"context": "workspaceId",
			"roles": {
				"owner": ["entries:read", "members:manage"],
				"reader": ["entries:read"]
			},
			"owner": "owner",
			"manage": "members:manage"
		}
	},
	"entities": {
		"Workspace": { "fields": { "title": "text" } },
		"Member": {
			"fields": {},
			"plugins": ["teamMember"],
			"versioned": true
		}
	},
	"repositories": {
		"Workspaces": { "entity": "Workspace" },
		"Members": { "entity": "Member" }
	},
	"useCases": {
		"CreateWorkspace": {
			"generic": "teamCreate",
			"repository": "Workspaces",
			"options": { "team": "Crew" },
			"access": { "context": { "userId": "subject" } }
		},
		"GiveRole": {
			"generic": "teamRole",
			"repository": "Workspaces",
			"options": { "team": "Crew" },
			"access": { "context": { "userId": "subject" } }
		}
	},
	"outputs": {
		"Api": {
			"pipe": [
				{
					"sink": "hono",
					"options": {
						"auth": {
							"jwt": { "secret": { "env": "JWT_SECRET" } },
							"team": { "repository": "Members" }
						},
						"context": { "headers": { "workspaceId": "x-workspace" } }
					}
				}
			]
		}
	}
}
```
<!-- /card -->

Invitations add two settings, `invitations` and `verified`, a job and a mail service:

<!-- card: team-invitations | keywords: invite, invites, invitation, invitations, accept invitation, join team, pending invitations, revoke invitation, teamInvite, teamInviteSend, teamInvitations, teamJoin, invite by email, invite link | names: Workspaces=repository, Members=repository, Users=repository, Invitation=entity, Invitations=repository, Invite=useCase, SendInvite=useCase, Join=useCase -->
Over the card team-members. The page of `url` posts the `token` after its `#`. Revoke and list with `delete` and `list` over a repository scoped by `teamId`, with the `manage` scope in `access`.

```json afora:partial
{
	"teams": {
		"Crew": {
			"teams": "Workspaces",
			"members": "Members",
			"accounts": "Users",
			"invitations": "Invitations",
			"context": "workspaceId",
			"roles": { "owner": ["members:manage"], "reader": [] },
			"owner": "owner",
			"manage": "members:manage"
		}
	},
	"entities": {
		"Invitation": {
			"fields": {},
			"plugins": ["teamInvitation"],
			"versioned": true
		}
	},
	"repositories": { "Invitations": { "entity": "Invitation" } },
	"services": { "mail": { "import": "./mail.ts#mail" } },
	"delivery": {},
	"jobs": { "sendInvite": { "run": "SendInvite" } },
	"useCases": {
		"Invite": {
			"generic": "teamInvite",
			"repository": "Workspaces",
			"options": { "team": "Crew", "job": "sendInvite" },
			"access": { "context": { "userId": "subject" } },
			"limits": [{ "max": 20, "per": "subject", "window": { "hours": 1 } }]
		},
		"SendInvite": {
			"generic": "teamInviteSend",
			"repository": "Workspaces",
			"options": {
				"team": "Crew",
				"mail": "mail",
				"url": "https://app.example/join"
			}
		},
		"Join": {
			"generic": "teamJoin",
			"repository": "Workspaces",
			"options": { "team": "Crew" },
			"access": { "context": { "userId": "subject" } }
		}
	}
}
```
<!-- /card -->

The actions of the repositories and the `transaction` of the command are [derived](afora-json.md#what-you-can-leave-out). What `teamOf` refuses is `invalid_team`, and a use case that names no team, or the team of another repository, is `invalid_generic_option`. The team is generated into `teams.ts`.

[`examples/team`](../examples/team/README.md) is an application with a team, its invitations and its API keys in one `afora.json`.

`app.describe()` gives the teams that a use case of the application names, under `teams`, and so does `extractSpec`: a team nothing uses is in neither. Two teams of one application cannot have the same name.

## What is refused

Over an entity with `teamMember`, these throw `UseCaseUnavailable` when they are declared:

- `create`, `register`, `restore` and `delete`, always: only the use cases of the team keep its rules.
- the others, over a repository that is neither scoped by `teamId` nor owned by `memberId`: they would reach the members of every team.

Over an entity that holds a member or an invitation, at any depth, every standard use case is refused when the `relations` name a repository that is not scoped by `teamId`.

Over an entity with `teamInvitation`, `create`, `register` and `restore` are refused, and the others need a repository scoped by `teamId`. With `verified`, a `create` or `register` over the accounts that takes that key from its input is refused.

`teamOf` throws `InvalidTeamDeclaration` for a repository that has a `scope`, lacks an action or, for members and invitations, deletes softly; for an entity of either without its plugin, not versioned, with `expires` or with a required key of its own; for an owner that lacks a scope; and for a second team over the same entity, or over a class made from it.

## Seats and scopes of the team

A record plugin on the entity of the teams can say how many people a team takes, and scopes that every member holds in it. `limitsTeam` ties that to the plugin, experimental, and both are read from the row of the team on each call:

```ts
import { blueprintOf, recordOf, recordPluginOf } from "@afora/core";
import { limitsTeam } from "@afora/core/experimental";

class SizedRecord extends recordOf(
	blueprintOf((ctx) => ({ seats: ctx.integer })),
) {}

export const Sized = limitsTeam(recordPluginOf("sized", SizedRecord), {
	seats: ({ seats }) => seats,
	scopes: { prefix: "size:", of: ({ seats }) => (seats > 10 ? ["size:large"] : []) },
});
```

- **`seats`** counts the members and the open invitations. Past it, `teamInvite` and `teamJoin` throw `TeamSeatsTaken`, a 409. Joining takes the seat of its own invitation. Nobody is removed when the number gets smaller.
- **`scopes`** start with `prefix`. No role may have one that does, and [`auth.team`](#the-role-in-the-rest-of-the-api) leaves out those of a token. An API key never holds one of its own: `apiKeyCreate` refuses it in `scopes`, and one stored in a key is dropped when the key is read. A key has those of its team where `auth.team` reads them.

`teamCreate` leaves out of its input what the [formulas](formulas.md) of the entity leave out of `create`.

[`@afora/payments/plans`](plans-and-seats.md) is made with it.

## What stays with the application

- **A use case written by hand** over the repository of members can break the rules. Go through `teamRole` and `teamRemove`.
- **An account deleted elsewhere** is still a member, and still counts as an owner. Remove it from its teams first.
- **Deleting a team** leaves its rows in the store: members, invitations, keys and all the application scopes by it. Declare the team the [parent](repositories.md#parents) of each, or delete it softly, which keeps its id taken.
- **An id used again** matters where you choose the ids (a slug). `teamCreate` answers as for a taken id (`RepositoryUniqueViolation`) while members, invitations or `keys` with it are left. It does not know the other rows scoped by the team, and a plain `create` checks nothing: make teams with `teamCreate`. A new account with the id of a deleted one takes its place in its teams: do not give an id twice.
- **An id is told by its case,** but a UUID is kept in lower case. Where the ids are any text, a team with a UUID in upper case is refused by `teamCreate`, and an account with one is in no team.
- **An entity renamed** with [`previousNames`](schema-evolution.md#appmigrate) moves its members, invitations or keys only with `destructive: true`: `app.migrate` refuses to leave them under the old name, from where a removed one would come back. The option counts for the whole call, and also drops the stored keys no entity declares any more: run it with `mode: "check"` first and read `removedKeys`, or name the `entities`.
- **With `scans: "reject"`** on the repository of members or of invitations, give each an [index](repositories.md#indexes) `{ where: ["teamId"] }`, which `teamCreate` and the removals read by, and the invitations `{ where: ["email"], orderBy: "expiresAt" }` for `teamInvitations`. The unique keys of the plugins serve the other reads. An index on `["teamId", "role"]` alone is not enough.
- **Renaming a role** is a change of data: update the rows and the declaration together. Until then the members with the old name hold nothing.
- **A table that exists** needs `membership` filled before it is unique: it is `JSON.stringify([teamId, memberId])`, both as text, with a UUID in lower case.
- **Scopes in a token** keep their value until it expires, in every tenant. Keep roles out of it, and use [`auth.team`](#the-role-in-the-rest-of-the-api).
