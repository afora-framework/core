# Teams

**Experimental**, in every part: it may change in any release.

A team is a tenant with people in it: a workspace, a project, a clinic. Each person has a role there, and the role says what they may do. The application names the roles; afora keeps the rules that are the same everywhere: a team always has an owner, and nobody gives, changes or takes away more than they hold.

- [Declaring a team](#declaring-a-team)
- [The use cases](#the-use-cases)
- [Who may do what](#who-may-do-what)
- [What holds when calls run at once](#what-holds-when-calls-run-at-once)
- [Reading the members](#reading-the-members)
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

The first three repositories have no `scope`: creating a team happens before a call is in one. The use cases name the team in every read themselves.

The record plugin `teamMember` gives the entity of members four keys: `teamId`, `memberId` (the id of the account), `role`, and `membership`, a unique key made from the first two, so that an account is once in a team. None of the four can be in the `change` list of an entity: `entityOf` throws `InvalidRecordDeclaration`, since a role or an account would come from an input. Keys of your own are optional, since nothing gives them to a new member. The entity is `versioned: true`: a write of a member that was read before a change of role is then refused, and never brings the old role back.

## The use cases

The first argument is the repository given as `teams`, and `team` and `access` are required.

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
- **An API key is not a member**: its caller is not an account, so it changes no team.

## What holds when calls run at once

Each use case holds the row of the tenant until its transaction ends, and reads the caller again once it holds it. Two owners who leave at the same time run one after the other, and the second is refused. A manager who loses the role while their call waits is refused with the role they have by then.

That needs a command with `transaction: true` and a provider whose reads can hold a row (`capabilities.locks`): without the first the command throws when it is declared, and without the second the declaration that has the provider does (the use case, the command or the application). In memory, `@afora/drizzle` on Postgres and on synchronous SQLite have it; `@afora/dynamodb` does not.

- **On Postgres use `read committed`,** the default. At `repeatable read` or above, a call that waited still reads the members as they were when its transaction began, and nothing fails: two owners who leave at once can leave the team without one, and a role taken away meanwhile still counts for that call.
- **While a team is held, what refers to it waits.** On Postgres, inserting a row with a foreign key to the tenant takes a lock on the row of the tenant, so it waits for the transaction to end. Another reason to keep the hooks short.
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
- **It costs one read of one row** for each call of an operation with `access.tenant`, whatever the number of teams of the caller. An operation without one reads nothing. When the read fails, the request does too.
- **Nothing else gives a scope in a tenant.** `auth.jwt.tenants` is refused beside it, and what an `authenticator` of the hooks says of `tenants` is not used. The `scopes` of the token itself still count everywhere: keep them for who runs the platform.
- **Every operation of the output has the same kind of tenant.** One whose `access.tenant` names another context key than the team is refused when the output is built.
- **An API key** keeps the scopes and the tenant it was made with, and is not read as a member.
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
- The repository has a `scope` with the `context` of the team, `findMany` and `update`, and its entity is versioned.

- **Its entity is of one team,** and the key of its `scope` holds the same type as the id of a team.
- **A member deleted by hand keeps their keys:** only `teamRemove` revokes them.
- **Taking a scope from a role in the declaration** changes no key already made with it: revoke those yourself.

An output of an `afora.json` with `auth.apiKey` and `auth.team`, whose team has no `keys`, gets the warning `team_without_keys`. One with `auth.team` and no `auth.jwt` gets `team_without_authentication`.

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

With `@afora/drizzle` both repositories use one table, derived with `scope: "teamId"`.

## In an afora.json

`teams` declares each team by a PascalCase name, with the settings of `teamOf` and its repositories by name. The option `team` of a use case names one, of this spec or of one it extends:

<!-- card: team-members | keywords: team, teams, member, members, membership, role, roles, owner, manage, workspace, organization, collaborators, leave, remove member, teamCreate, teamRole, teamRemove, last owner | names: Workspace=entity, Workspaces=repository, Member=entity, Members=repository, Users=repository, CreateWorkspace=useCase, GiveRole=useCase, RemoveMember=useCase -->
A team always has an owner, and nobody gives a role with a scope they lack. `memberId` is the id of the account; `access.context` says who calls, and the sink gives `workspaceId`.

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
		},
		"RemoveMember": {
			"generic": "teamRemove",
			"repository": "Workspaces",
			"options": { "team": "Crew" },
			"access": { "context": { "userId": "subject" } }
		}
	}
}
```
<!-- /card -->

The actions of the three repositories and the `transaction` of the command are [derived](afora-json.md#what-you-can-leave-out). What `teamOf` refuses is `invalid_team`, and a use case that names no team, or the team of another repository, is `invalid_generic_option`. The team is generated into `teams.ts`.

`app.describe()` gives the teams that a use case of the application names, under `teams`, and so does `extractSpec`: a team nothing uses is in neither. Two teams of one application cannot have the same name.

## What is refused

Over an entity with `teamMember`, these throw `UseCaseUnavailable` when they are declared:

- `create`, `register`, `restore` and `delete`, always: only the use cases of the team keep its rules.
- the others, over a repository that is neither scoped by `teamId` nor owned by `memberId`: they would reach the members of every team.

`teamOf` throws `InvalidTeamDeclaration` for a repository that has a `scope`, lacks an action or, for members, deletes softly; for an entity of members without the plugin, not versioned, with `expires` or with a required key of its own; for an owner that lacks a scope; and for a second team over the same entity, or over a class made from it.

## What stays with the application

- **A use case written by hand** over the repository of members can break the rules. Go through `teamRole` and `teamRemove`.
- **An account deleted elsewhere** is still a member, and still counts as an owner. Remove it from its teams first.
- **Deleting a team** leaves its members in the store, unless the members declare it their [parent](repositories.md#parents) or the database has a foreign key.
- **Renaming a role** is a change of data: update the rows and the declaration together. Until then the members with the old name hold nothing.
- **A table that exists** needs `membership` filled before it is unique: it is `JSON.stringify([teamId, memberId])`, both as text, with a UUID in lower case.
- **Scopes in a token** keep their value until it expires, in every tenant. Keep roles out of it, and use [`auth.team`](#the-role-in-the-rest-of-the-api).
