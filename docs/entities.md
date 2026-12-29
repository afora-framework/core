# Entities

An entity is a record with identity, ready to persist. `entityOf` takes a blueprint and the options of `recordOf` (`name` included, which keeps the name of the entity [stable when the code is minified](records.md)), and adds four keys to it, from `std`:

- `id`: an `Id` (UUID v7) by default, generated when the value has none and always listed in `options.unique`. The `id` option replaces it for one entity (see [Ids](#ids)).
- `createdAt`: generated as now when the value has none. The `id` and `createdAt` that `entityOf` makes by default (and the `expiresAt` of an entity that expires) are made only after the rest of the value is known to be valid, so invalid input makes none of them; an entity that nests others gets its id after theirs. A generator set with `configure({ idGenerator })` still makes its id first, and the id is checked.
- `updatedAt`: absent until the first change, then set to now by each `set` or `change.<key>`, before `onSetAll` and `onSet` run.
- `deletedAt`: set by `destroy()`, which then runs `onDestroy`. A destroyed entity (`isDeleted`) no longer changes: `set`, `change.<key>` and `destroy` throw `DeletedEntity`.

```ts
import { blueprintOf, entityOf, listOf, optionalOf } from "@afora/core";

class User extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.string })),
	{ change: ["name"] },
) {}

const user = new User({ name: "Jane" });
user.id; // "019a…" (UUID v7)
user.updatedAt; // undefined
user.change.name("Ann").updatedAt; // now
user.destroy().isDeleted; // true

// Loaded from a database: the identity given is validated and kept
const { id, createdAt, updatedAt, deletedAt } = user;
new User({ id, createdAt, updatedAt, deletedAt, name: "Jane" });

// As any record, an entity is a field of a record or of another entity
class Post extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.string,
		author: User,
		reviewer: optionalOf(User),
		coauthors: listOf(User),
	})),
) {}
new Post({ title: "Hi", author: { name: "Jane" }, coauthors: [user] }); // author gets its own id
```

An entity declared with `expires: { after }` gets a fifth one, `expiresAt` (see [Records that expire](#records-that-expire)), and a versioned entity one more, `version` (see [Versioned entities](#versioned-entities)).

The identity keys are read-only: `set` throws `ImmutableEntityKey` for them, and they get no `change.<key>` method. The blueprint cannot declare them, nor the members of an entity (`destroy`, `isDeleted`, `equals`, `onDestroy`, `emit`, `pullEvents`): `entityOf` throws `ReservedEntityKey`. Code that handles entities without knowing their class reads both lists from `@afora/core/adapters`: `ENTITY_IDENTITY_KEYS` (`id`, `createdAt`, `updatedAt`, `deletedAt`) and `RESERVED_ENTITY_KEYS` (those and the members above). An entity class also keeps its unique keys, as `options.unique` lists them, under the `EntityUniqueKeys` symbol: `repositoryOf` reads it to accept only classes made by `entityOf` and to generate a `findBy<Key>` for each unique key (and a `findManyBy<Key>` for the others). `user.equals(other)` compares entities of the same declaration by `id`. `isEntityClass` and `isEntity` tell entities apart from records. `entityBuilderOf({ identity, generateId, now, expiresAt })` makes an `entityOf` with your own identity fields and clock (`expiresAt`, a date and time property, is the field entities expiring `after` a duration get; without it such a declaration throws `InvalidEntityExpiry`).

Entities can queue domain events for an external consumer. `eventOf` accepts an entity class (including subclasses) and an optional async handler returning `Promise<void>`, called with the entity and `{ logger }` (the logger of the application whose command raised the event; see [Logging](logging.md)); `event.handle({ logger })` can give another. Definitions are immutable; incompatible entity instances are rejected when emitting. An event without a handler (`eventOf("created", Post)`) only carries the entity, for a policy such as [`publishEvents`](commands.md#event-policies); its `handle()` does nothing. `app.describe().entities.<Name>.events` gives the lifecycle events of an entity by cycle, and under `emits` those its methods declare (see below), each `{ name, handler }` (whether it has one).

State transitions belong in methods of a class that extends the one `entityOf` makes, where `change.<key>` and the protected `emit` are at hand; repositories take that class as their `entity` and give back instances of it. `app.describe().entities.<Name>.implementation` is `"class"` when the registered class adds members of its own (methods, getters) between itself and the class `entityOf` made; an empty subclass is described as the class it extends. In an `afora.json`, such a class is named with `implementation` (see [Entities with methods](afora-json.md#entities-with-methods)).

```ts
import {
	blueprintOf,
	entityOf,
	eventOf,
	type EventDefinition,
} from "@afora/core";

const UserBlueprint = blueprintOf((ctx) => ({ name: ctx.string }));
class User extends entityOf(UserBlueprint, {
	change: ["name"],
	onCreate: () => UserCreated,
	onUpdate: () => [UserUpdated],
	onDelete: () => UserDeleted,
	emits: () => [UserUpdated],
}) {
	announce(): void {
		this.emit(UserUpdated);
	}
}

// The annotation breaks TypeScript's circular inference through the base class.
// The handler parameter is still inferred as User.
const UserCreated: EventDefinition = eventOf(
	"user.created",
	User,
	async (user) => {
		console.log(user.id);
	},
);
const UserUpdated: EventDefinition = eventOf(
	"user.updated",
	User,
	async (user) => {
		console.log(user.name);
	},
);
const UserDeleted: EventDefinition = eventOf(
	"user.deleted",
	User,
	async (user) => {
		console.log(user.deletedAt);
	},
);

const user = new User({ name: "Jane" });
user.change.name("Ann");
user.announce();
for (const event of user.pullEvents()) {
	await event.handle();
}
```

The events the methods raise can be declared with `emits`, beside `onCreate`, `onUpdate`, `onDelete` and `onRestore`: a definition, a list, or a function returning either (so the definitions may follow the class). Nothing queues them; `emits` tells `describe()`, the spec and the tools built on it which events the entity can raise. It is optional and does not restrict: `emit` still accepts an event that is not listed. In the example, `emits: () => [UserUpdated]` would list `user.updated`, raised by `announce`.

`emit` is protected and synchronous: it queues without executing the handler. `pullEvents()` immediately empties that instance's queue and returns occurrences with `name`, `entity`, and `handle(): Promise<void>`, in emission order, including duplicates. Each occurrence references the original entity and sees its state when handled, without making a snapshot. Events are excluded from `toJSON()` and JSON serialization. Records have no event API.

Each lifecycle option accepts a definition, a readonly list, or a function returning either. Functions are resolved only during their cycle, so definitions may follow the entity class but must exist before constructing instances. `onCreate` queues after base construction and validation only when **both** input `id` and `createdAt` are `undefined`. Supplying either identity field, as when loading persisted data, suppresses creation; parsing plain input follows the same rule. `onUpdate` queues after each valid `set` (including `change.<key>` and equal values) stores the value and `updatedAt`, before `onSetAll` and `onSet`. `onDelete` queues after `deletedAt` is stored, before `onDestroy`. `onRestore` (experimental) queues on the entity that the `restore` of a [repository](repositories.md) gives, once the row is written; `onUpdate` does not. An entity that no repository soft-deletes never raises it. Invalid operations and repeated deletion do not queue lifecycle events. If an existing hook throws after a mutation, its queued events remain.

### The payload of an event

An event carries its entity whole. With a `payload`, it carries only the keys you name, so a consumer gets a stable shape and not every column:

<!-- docs:code continue -->
```ts
class Article extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, body: ctx.text })),
	{ onCreate: () => ArticlePublished },
) {}

const ArticlePublished: EventDefinition = eventOf("published", Article, {
	payload: blueprintOf((ctx) => ({ articleId: ctx.id, title: ctx.text })),
	from: { articleId: "id" }, // title takes the key of its own name
	handler: async (article, { payload }) => {},
});
```

`from` gives the key of the entity each key of the payload is copied from, or a path inside an object (`"address.city"`). It can also be a function of the entity: `from: ({ id, title }) => ({ articleId: id, title: title.trim() })`. The handler gets the `payload` beside the `logger`, and each occurrence of `pullEvents()` has it.

- **It is a snapshot.** The payload is made when the event is emitted, as frozen JSON, and a later change of the entity does not reach it. An event without a payload still references the entity.
- **It is validated then.** One that does not fit its blueprint throws `InvalidEventPayload` (`Entity` layer), with the issues, from the call that raised the event: a construction, a `set` or a `destroy` fails and changes nothing. `increment` and `patch` raise `onUpdate`, and `restore` raises `onRestore`, after their write, and so does the `create` of an entity whose id the database assigns with `onCreate`: run them in a transaction. An event emitted before the database gave the entity its id cannot require it; `onCreate` waits for the id.
- **It holds no secret.** A key that the blueprint of the payload marks as sensitive is masked. A path that copies a sensitive value into a key that is not is refused with a `TypeError` when the event is declared. A function is not checked, so do not return a sensitive value from it under another key.
- **Deploy first, then declare.** A process on a version before payloads rejects an event stored with one, whose `entity` is `null`. In a rolling deploy, update the processes that run deliveries before an event declares a payload, or retry the dead deliveries afterwards.
- **Policies and subscriptions use it** in place of the entity: see [Event policies](commands.md#event-policies) and [Subscriptions](subscriptions.md#declaring-one).

`app.describe()` gives the payload of each event, and [`afora.json`](afora-json.md#events-of-an-entity) declares it with the same keys.

The consuming layer decides when to drain and execute events. `handle()` propagates handler failures and can be called more than once. There is no automatic execution, dispatcher, retry, or execution-once guarantee.

<!-- card: relations | keywords: relation, relations, nested entity, belongs to, foreign key, reference, parent, child, holds an entity, missing_relation, comment, join, id reference | names: Comment=entity, Comments=repository, Post=entity, CreateComment=useCase -->
A field typed with an entity is stored as its id, and a standard `create` takes it as `<key>Id`. Each entity held needs one repository; write `relations` only when one has several.

```json afora:partial
{
	"entities": {
		"Comment": {
			"fields": {
				"body": "text",
				"post": "Post"
			}
		}
	},
	"repositories": {
		"Comments": {
			"entity": "Comment"
		}
	},
	"useCases": {
		"CreateComment": {
			"generic": "create",
			"repository": "Comments"
		}
	}
}
```
<!-- /card -->

<!-- card: unique-keys | keywords: unique, findBy, findByEmail, findBySlug, duplicate, taken, 409, email, slug, handle, unique key, findManyBy, UniqueViolation | names: Author=entity, Authors=repository, GetAuthorByHandle=useCase -->
`unique` makes a key unique and gives its repository `findBy<Key>`, which a step calls (`slug` and `email` already are unique; other keys get `findManyBy<Key>`). A repeated value is a 409.

```json afora:partial
{
	"entities": {
		"Author": {
			"fields": {
				"handle": "text"
			},
			"unique": [
				"handle"
			]
		}
	},
	"repositories": {
		"Authors": {
			"entity": "Author"
		}
	},
	"useCases": {
		"GetAuthorByHandle": {
			"input": {
				"fields": {
					"handle": "text"
				}
			},
			"response": {
				"fields": {
					"author": "Author"
				}
			},
			"dependencies": {
				"authors": "Authors"
			},
			"errors": [
				"UseCaseEntityNotFound"
			],
			"implementation": {
				"steps": [
					{
						"find": "authors.findByHandle",
						"args": [
							"$input.handle"
						],
						"as": "author"
					},
					{
						"ensure": "exists",
						"value": "$author",
						"error": "UseCaseEntityNotFound"
					},
					{
						"return": {
							"author": "$author"
						}
					}
				]
			}
		}
	}
}
```
<!-- /card -->

<!-- card: update-change-keys | keywords: update, patch, change, edit, modify, mutable, immutable, title, capacity, partial update, change key | names: Post=entity, Posts=repository, UpdatePost=useCase -->
`change` names the keys that may change. `update` takes `id` and each of them as optional, and no other key; with `owner`, only the caller's own entity.

```json afora:partial
{
	"entities": {
		"Post": {
			"fields": {
				"title": "text"
			},
			"change": [
				"title"
			]
		}
	},
	"useCases": {
		"UpdatePost": {
			"generic": "update",
			"repository": "Posts",
			"options": {
				"owner": {
					"key": "authorId",
					"context": "userId"
				}
			},
			"access": {
				"context": {
					"userId": "subject"
				}
			},
			"route": {
				"method": "patch",
				"path": "/posts/{id}"
			}
		}
	}
}
```
<!-- /card -->

## Derived keys

An entity takes `derive` as a [record](records.md#derived-keys) does: a key filled from another one when a new entity is given none.

```ts
import { blueprintOf, entityOf } from "@afora/core";

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.text, slug: ctx.slug })),
	{ unique: ["slug"], change: ["title"], derive: { slug: "title" } },
) {}

const post = new Post({ title: "Olá Mundo" });
post.slug; // "ola-mundo"
post.change.title("Outro título").slug; // still "ola-mundo"
```

The identity (`id`, `createdAt`, `updatedAt`, `deletedAt`, and `version` or `expiresAt` when the entity has them) and the numbers of a sequence are neither derived nor a source. Nor can a repository have a derived key as its [`scope`](repositories.md): the tenant is the one of the call, not a value of the input. An entity read from a repository is not derived.

## Ids

By default the id of an entity is a UUID v7, made when the value has none. The `id` option of `entityOf` gives one entity another strategy, and leaves every other entity as it is:

- `Uuid`: a UUID of any version (a v4 loaded from an existing database), lower-cased. A new entity still gets a UUID v7 from the configured generator.
- `Key`: a natural key, any text of 1 to 256 characters, never generated: the input must hold it, and building the entity without one reports an issue at `id`. The constructor type requires it too.
- `Serial`: a positive integer the database assigns as it stores the entity (an auto-increment, `serial` or identity column). See [Ids the database assigns](#ids-the-database-assigns).
- `idOf(property, generate?)`: any required property, with the function that makes an id when the value has none. Without `generate`, the id is a natural key, as with `Key`.

```ts
import { blueprintOf, entityOf, idOf, Integer, Key, Uuid } from "@afora/core";

const Named = blueprintOf((ctx) => ({ name: ctx.string }));

class Legacy extends entityOf(Named, { id: Uuid }) {}
new Legacy({ id: "6f1c2b9e-3d4a-4e8b-9f2a-1c3b5d7e9f0a", name: "Old" }); // kept
new Legacy({ name: "New" }).id; // a UUID v7

class Setting extends entityOf(Named, { id: Key }) {}
new Setting({ id: "seo", name: "SEO" }).id; // "seo"

let next = 0;
class Ticket extends entityOf(Named, { id: idOf(Integer, () => ++next) }) {}
new Ticket({ name: "First" }).id; // 1, typed number
```

The properties of `Uuid`, `Key` and `Serial` are exported as `UuidKey`, `TextKey` and `SerialKey`. The property of the strategy takes the place of `Id`: the type of `entity.id`, of `findById`, of `delete(id)` and of the `{id}` of the standard use cases follows it, and an HTTP route reads an integer id from the path as a number. The id stays unique and read-only. An id made by `generate` is validated like any other value; only the default generator, and `Uuid` with it, skip the check of what they just made. The standard `create` use case takes the id in its input when the entity makes none. The subject of a token is text: `refresh` and an `access.context` that reads `subject` (or a claim) turn it into a number where the id or the context key is an integer, so users with integer ids log in, refresh and fill their context; the `ownerId` of `ownable` holds an id of any strategy. Repositories store and resolve references to these entities by their id, a string or a number (`IdValue`, checked with `isIdValue(value)`; `isIdStrategy(value)` tells whether a value was made by `idOf`); the DynamoDB provider still needs a non-empty string id. The class keeps its strategy under the `EntityIdStrategy` symbol, and `app.describe().entities.<Name>.id` gives `{ property, generated }` (`generated` is `"database"` for `Serial`). An `id` not made by `idOf` throws `InvalidIdStrategy`.

### Ids the database assigns

With `id: Serial`, the database gives each new entity its id, a positive integer, when `repository.create` stores it:

```ts
import { blueprintOf, entityOf, repositoryOf, Serial } from "@afora/core";

class Ticket extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ id: Serial },
) {}

const ticket = new Ticket({ title: "First" });
ticket.id; // undefined: not stored yet

const Tickets = repositoryOf({
	entity: Ticket,
	actions: ["create", "findById"],
});
const stored = await Tickets.create(ticket); // the same entity
stored.id; // 1, set by create
```

- **Before `create`.** An entity built without an id is valid and has none: `id` reads `undefined` (its type stays `number`, the id of a stored entity) and `toJSON()` leaves it out. It equals only itself. An entity loaded from the database, or built with an id, has that id, validated as a positive integer up to `Number.MAX_SAFE_INTEGER`. Until it is created, the repository refuses it with `UnstoredEntity`: to `update`, `delete` (checked before `destroy()`, so the entity is left as it was), `restore` or `increment`, and as an entity held by another one (a field or a list of them), which is stored by its id.
- **`create`.** The row goes to the provider without `id`; the provider gives back the one the database assigned, validated by `SerialKey`, and `create` sets it on the entity before it returns. An id the entity rejects (one above `Number.MAX_SAFE_INTEGER`, from a `bigint` column, say) throws `UnsupportedIdentity`, and the entity keeps none. A new entity given an id of its own is refused with `UnsupportedIdentity`, by `create` and by `increment` with `create`: a row inserted with its own id leaves the sequence of the database behind, so a later insert would get an id already taken (and an identity column `GENERATED ALWAYS` refuses it). Rows with ids of their own (a seed, a migration) go to the database directly; the in-memory provider, like a database, does not move its sequence past them, so a later `create` can collide with one (`RepositoryUniqueViolation`).
- **A rolled back `create`.** The id is set on the entity, and its `onCreate` queued, as soon as the insert returns: when the transaction of a command later rolls back, no row holds that id, but the entity keeps it. Build a new entity to try again (`create` refuses one with an id).
- **Events.** The `onCreate` events of the entity wait for its id: they are queued by `create`, before any event the entity emitted since it was built, so an `onCreate` handler always sees the id. Another event the entity emits before `create` holds the entity itself, not a copy: pulled and handled after `create` (as a use case does), it sees the id; pulled before, it does not.
- **Providers.** Only a provider with `capabilities.generatedIds` assigns ids: the in-memory provider (one counter per entity that, as a database sequence, never gives an id twice) and the Drizzle provider (SQLite and Postgres). A repository with `create` over another provider, such as DynamoDB's, throws `UnsupportedIdentity` when it is declared, when an application binds it to its provider, or on `app.start()` for a provider made on start. A repository that only reads is accepted.
- **Use cases.** The standard `create` use case and the `POST` of `resourceOf` do not take the id; the `{id}` of the other routes is read from the path as a number.

A number counted from 1 inside a parent or a tenant, such as the deploys of a project, is not an id but a [sequence](repositories.md#sequences).

## Records that expire

`expires` declares when the records of an entity expire. [Repositories](repositories.md#records-that-expire) then leave them out of every read, whatever the provider, so an audit log, a daily salt or a rate-limit window needs no hand-written `ttl` and no filter of its own.

```ts
import { blueprintOf, entityOf, optionalOf } from "@afora/core";

// 400 days after createdAt, kept in the identity key expiresAt
class AuditEvent extends entityOf(
	blueprintOf((ctx) => ({ action: ctx.string })),
	{ name: "AuditEvent", expires: { after: { days: 400 } } },
) {}
new AuditEvent({ action: "login" }).expiresAt; // createdAt + 400 days

// At the date held by a key of the blueprint; without one, never
class Window extends entityOf(
	blueprintOf((ctx) => ({
		hits: ctx.integer,
		until: optionalOf(ctx.dateTime),
	})),
	{ name: "Window", expires: { at: "until" } },
) {}
```

- `{ after: { days?, hours?, minutes?, seconds? } }`: a non-empty duration of positive numbers (fractions allowed). The entity gets a read-only `expiresAt` identity key (a `std` `ExpiresAt`, a date and time), set to `createdAt` plus the duration when the value has none, so a row loaded without it gets it too; a value that has one keeps it. The blueprint cannot declare `expiresAt` (`ReservedEntityKey`) and `change` cannot list it (`ImmutableEntityKey`).
- `{ at: key }`: `key` is a key of the blueprint (checked by the type of the option too) holding a date (`ctx.dateTime` or `ctx.date`, optional or not). The record expires at that date; a record without a value never expires. The key stays an ordinary one: `change` may list it to extend or cut the life of a record.
- A record expires once its date is **at or before** now, by the clock of the entity (`now` of `entityBuilderOf`, the system clock in `std`).
- Anything else (an unknown key, a key that holds no date, an empty or negative duration, an unknown unit, both forms at once) throws `InvalidEntityExpiry` when the entity is declared.

`entityOf` keeps the option under the `EntitySettings` symbol (`{ versioned, expires }`), and `app.describe().entities.<Name>.expires` gives it as declared. Expired records are only left out of reads: removing them for good (a purge) is up to the database for now, as a TTL of DynamoDB or a scheduled `DELETE` in SQL.

## Versioned entities

`entityOf(blueprint, { versioned: true })` adds a `version` identity key: a positive integer (`EntityVersion`), 1 when the entity is built without one, kept as given when it is loaded. Like the other identity keys it is read-only (no `change.version`, `set` throws `ImmutableEntityKey`) and the blueprint cannot declare it (`ReservedEntityKey`); only the repository moves it. On an entity that is not versioned, `version` is an ordinary key, and the instance type has `version: number` only when `versioned` is `true`.

```ts
import { blueprintOf, entityOf } from "@afora/core";

class Doc extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		change: ["title"],
		versioned: true,
	},
) {}

new Doc({ title: "Draft" }).version; // 1
```

The repository uses it for optimistic concurrency: `update` (and a soft `delete`, `restore` and `increment`) writes only when the stored version is the one the entity was read with, and bumps it; otherwise it throws `RepositoryConcurrencyConflict` (409). See [Repositories](repositories.md) (Concurrency). No standard use case changes `version`; `update`, `delete` and `restore` take the one they [expect](std-use-cases.md#the-version-a-change-expects), and `app.describe()` marks the entity `versioned: true`.

### Turning versioned on for stored rows

Rows stored before the entity was `versioned` hold no `version` (a null column in SQL, no key in DynamoDB). An entity built from one has version 1, and the providers (`inMemoryProvider`, `@afora/drizzle`, `@afora/dynamodb`) treat the stored absence as 1 for the expected version of a write: the first `update` of an old row writes version 2, and a second writer that read the same old row gets `RepositoryConcurrencyConflict`, as with any other version. The match is for an expected version of 1 only, so a row that reads as 1 cannot be taken for 5. Nothing has to be migrated or backfilled; with SQL, add the `version` column as nullable (or with default 1) before the first write. A provider of your own must do the same to pass `providerContract`.

## Encrypted keys

**Experimental.** `encrypted` lists the keys whose values are encrypted before they reach the store, and opened when a repository reads them. Whoever reads the table, a replica or a backup finds text that says nothing without the encryption key:

<!-- docs:code file: clinic.ts -->
```ts
import { applicationOf, blueprintOf, entityOf, repositoryOf } from "@afora/core";

class Patient extends entityOf(
	blueprintOf((ctx) => ({
		name: ctx.string,
		document: ctx.string,
		notes: ctx.optionalOf(ctx.text),
	})),
	{ name: "Patient", encrypted: ["document", "notes"] },
) {}

const Patients = repositoryOf({
	entity: Patient,
	actions: ["create", "findById", "findMany"],
});

export const App = applicationOf({
	name: "clinic",
	entities: { Patient },
	repositories: { Patients },
});

const { id } = await App.repositories.Patients.create({
	name: "Ana",
	document: "111.222",
});
// The row holds "afora:enc:1:2027a:..." under document.
(await App.repositories.Patients.findById(id))?.document; // "111.222"
```

The keys to encrypt with come from the variable `AFORA_ENCRYPTION_KEYS`, or from a cipher you give the runtime, never from the declaration: see [The cipher](runtime.md#the-cipher). With none, `app.start()` fails with `EncryptionKeyRequired`, and so does the first read or write of an application that was not started. Nothing is ever stored in clear for lack of a key.

- **An encrypted key is `sensitive` too,** in the types and at run time: `toJSON()` masks it, so responses, events and logs never show it. Your code reads the value from the entity.
- **The store cannot read it.** It cannot be `unique`, in an index, in `text`, the key of a `scope` or of a parent, nor the date the entity expires at: each is refused when it is declared. In a `where`, an `orderBy`, an `aggregate` or an `increment` it is refused when the call is made, and before that by `validateSpec` for a step of `afora.json`. A standard use case, a formula or a team that finds, orders or counts rows by a key refuses it encrypted when it is declared: the `orderBy` and the owner of `list`, the `subject` of a session, the `teamId` of a member. A [plugin](use-cases.md#plugins) of yours says which keys it reads with `requires.reads`. Identity keys, sequences and keys that hold an entity are not encrypted either; encrypt the keys of the entity they hold.
- **Any value that is JSON can be encrypted:** a number, a list or an object is stored as one text, so its column is a text. `drizzleTableOf` makes it so. A key without a value is stored without one, which anyone who reads the table can see, as they can see about how long a value is.
- **`name` is required.** Each value is bound to the name of the entity and to its key, so one copied to another column, or to another table, does not open. It is not bound to the id of the row, which a `Serial` entity does not have before it is stored: who can write to the table can still move a value from one row to another of the same column.
- **A value that does not open is an error,** `InvalidRepositoryData`, caused by `EncryptedValueUnreadable`. It says the key and why, never the value, what is stored or the encryption key.
- **A key derived from an encrypted one** has to be in `encrypted` too, or `entityOf` throws `InvalidEncryptedKey`: a key of its own, one of an entity it holds (`"patient.document"`), and one that a record it holds derives, where the key to list is the one that holds the record. What a function of `derive` reads is not checked: list its key as well. afora copies some keys itself: the `issuer` and `subject` of an identity, the `teamId` and `memberId` of a member, and the `teamId` and `email` of an invitation are in the unique key that finds the row. Those cannot be encrypted.

### To find a row by an encrypted value

Two encryptions of one value are never equal, so there is no `findBy` on an encrypted key. Keep beside it a digest made with a secret of its own (an HMAC), in a key that is unique and `sensitive`, and look for the digest. A plain hash is not enough: whoever has the table can try every document number against it.

```ts
import { createHmac } from "node:crypto";
import { blueprintOf, entityOf } from "@afora/core";

export const digestOf = (document: string) =>
	createHmac("sha256", process.env.DOCUMENT_DIGEST_KEY as string)
		.update(document)
		.digest("hex");

export class Client extends entityOf(
	blueprintOf((ctx) => ({ document: ctx.string, documentDigest: ctx.string })),
	{
		name: "Client",
		encrypted: ["document"],
		unique: ["documentDigest"],
		sensitive: ["documentDigest"],
	},
) {}

// clients.create({ document, documentDigest: digestOf(document) });
// clients.findByDocumentDigest(digestOf(document));
```

A digest says that two rows have the same value, and it changes for every row when its secret does.

### Changing the encryption key

Each value says the id of the key it was encrypted with. Put a new key first in `AFORA_ENCRYPTION_KEYS` and keep the old one after it: rows of both are read, and every write uses the new one. Then rewrite the rows that are left, and take the old key out:

<!-- docs:code context
import { App } from "./clinic";
-->
```ts
await App.migrate({ mode: "apply" }); // encrypts again what has an older key
const { entities } = await App.migrate({ mode: "check" });
entities.Patient?.upToDate; // every row, when the old key can go
```

`check` tells the rows with an older key as `upgraded` and those that do not open as `invalid`, by id. When several instances run, give them all the new key as a second one first, then make it the first: an instance that does not have it cannot read what the others write.

### A table that already has the values in clear

A value in clear under an encrypted key is refused, so that a row written around afora is not taken for a good one. To move a table, say so with `acceptPlain`, the keys that may still be in clear:

1. If the column is not a text, change it to one with a migration of your own. `app.migrate` does not change the type of a column.
2. Run `app.migrate({ mode: "check" })` of the new version, with `encrypted: ["document"], acceptPlain: ["document"]`, before you deploy it. A row it lists as `invalid` is one its reads would refuse, and so would the pages that have it. If the message says it may be a text somebody wrote in the form of an encrypted value, look at it and store the value again, with a `patch` for one. A text that only starts with `afora:enc:` is no such case: it is read and encrypted as any other.
3. Deploy that version. Rows in clear are read, and every write encrypts. Where the key is a number, a list or an object, its text is read as JSON (`70.5`, `["x"]`). Text in any other form, such as a boolean that the column kept as `1`, is an invalid row: write it as JSON in the migration of step 1.
4. Run `app.migrate({ mode: "apply" })`, which encrypts the rest, then `check` until every row is `upToDate`. Run it once more when no instance of the previous version is left.
5. Take `acceptPlain` out. Backups made before still have the values in clear, and so may the pages a database has not reused yet.

**While `acceptPlain` lists a key,** a value that has all an encrypted one does (a version, the id of a key and at least 28 bytes) and does not open is still refused. It may be a damaged value, or one whose encryption key is gone, and to take it for a text would hide that. Whoever can write to the table can put any value in clear there in the meantime, so take the key out as soon as the move is done.

**What was kept to search by goes too.** A key that was in `text`, in an index or in `unique` left its text beside the value: the columns `<column>_folded` and `<column>_words` of `@afora/drizzle`, the keys of an index and the marker of a unique value of `@afora/dynamodb`. `app.migrate` empties them as it encrypts the value, and `check` counts a row that still has one as `upgraded`. It writes to a column only when that is a copy: afora made it, or the text is the one that would be kept of the value of its row. A text in such a column that is neither, as that of an older value, is left: the row counts as `removalPending`, and `notes` names the column and says what to do. If the column is yours, rename it, or declare it as a key of the entity; if not, drop it, or run `app.migrate({ mode: "apply", destructive: true })`, which empties it. A column that takes no null or that another entity declares is never written: `notes` says when it holds a copy. A database migrated by drizzle-kit keeps the empty columns, and on SQLite the tables of the search: [drop them](../packages/drizzle/README.md#full-text-search) in the migration that takes the key out of the search.

Taking a key out of `encrypted` does not decrypt its rows: write them in clear with a step of your own first.

### Renaming or removing an encrypted key

- **A key with `renamedFrom` goes in `encrypted` by its new name.** Left out, its rows are refused, and `app.migrate` lists them as `invalid`, instead of storing the value in clear. That is only seen while the entity encrypts some other key: without any, afora does not look for encrypted values, and the text stays as it is.
- **A key the entity no longer has stays encrypted** in the rows that keep it, until `app.migrate({ mode: "apply", destructive: true })` removes it. A new encryption key encrypts it again as the others.
- **An `upgrade` step is given its value, opened.** One that does not open, as when its encryption key is gone, is not among the keys the step copies with `...data`, and it throws only if the step reads it. The row keeps it as it was, until a `destructive` run removes it. To go on without the value, catch what the read throws.
- **A text that only looks encrypted is a text.** Under a key that is not in `encrypted`, a value moves with its key as it is unless it opens, so no text a user writes can keep a row from being read. A value encrypted with a key that is gone moves so too, still encrypted.
- **An old name left beside the new one** keeps its value encrypted and is not read.
- **Two keys cannot have the same `renamedFrom`** when one of them is encrypted: it is refused when declared, and by `check`.

### Copies of an entity

| Copy | What it holds |
| --- | --- |
| A response, an event published or stored (outbox, subscriptions, webhooks), a log, a trace, the answer kept by an idempotent call | the mask |
| The `payload` of an event | nothing of it: a path that copies it into a key that is not sensitive is refused, and into one that is, it is masked |
| The input of a job, `limits` and an idempotent input | refused, as for any sensitive value |
| A cursor | nothing: it cannot be ordered by |
| The unique key afora derives from others, and the price and name an order of [`@afora/store`](store.md) copies | nothing: the key they come from is refused in `encrypted` |
| An entry of the [audit log](audit.md), also one told under a previous name of the entity or of the key | that it changed, without its value |
| A stored delivery | what it was given. List `payload` in the `encrypted` of a delivery entity of your own to encrypt it |
| What your code copies: a function of a `payload` or of `derive`, the response of a use case that puts the value in another key | the value in clear: it is yours to look after |

## Schema evolution

Three options describe how the stored shape of an entity changed, so that a repository still reads the rows written before. They are not record options: the entity keeps them, with `versioned` and `expires`, under the `EntitySettings` symbol.

- `schemaVersion`: the version of its stored shape, a positive integer (1 when absent). Every write stores it in the row under `$v` (`SCHEMA_VERSION_KEY`), which the blueprint of such an entity cannot declare.
- `upgrade`: `{ [version]: (data) => data }`, the steps that bring a stored row from the version before each key up to it.
- `previousNames`: the `name`s the entity had, whose rows `app.migrate` moves.

```ts
import { blueprintOf, entityOf } from "@afora/core";

class Article extends entityOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		slug: ctx.slug,
		locale: ctx.enumOf(["pt", "en"]).with({ fill: "pt" }),
	})),
	{
		name: "Article",
		previousNames: ["Entry"],
		schemaVersion: 2,
		upgrade: { 2: (data) => ({ ...data, slug: data.path }) },
	},
) {}
```

Invalid options throw `InvalidEntitySchemaVersion`. `app.describe().entities.<Name>` gives `schemaVersion`, `upgrade` (the versions with a step) and `previousNames` when declared. See [Schema evolution](schema-evolution.md), with the `fill` and `renamedFrom` options of a property.
