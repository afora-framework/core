# Records

A record implements a blueprint: it keeps the blueprint and a value of its shape, each key handled by its field (at any depth) and read as a member of the record (`user.name`). Its constructor takes the value inferred from the blueprint (and throws on an invalid one), the protected `set` changes one key, and `onSet` declares the side effect of a change to each key:

```ts
import { blueprintOf, recordOf, type RecordEffects } from "@afora/core";

const UserBlueprint = blueprintOf((ctx) => ({
	name: ctx.text,
	address: blueprintOf((ctx) => ({ street: ctx.text, zip: ctx.string })),
}));

class User extends recordOf(UserBlueprint) {
	protected override onSet(): RecordEffects<User> {
		return {
			name: (value, previous) => console.log(`${previous} -> ${value}`),
		};
	}
}

const user = new User({
	name: " Jane ",
	address: { street: "Main St", zip: "01310-100" },
});
user.name; // "Jane"
User.blueprint; // UserBlueprint, also user[Meta].blueprint
```

A second argument describes the keys:

<!-- docs:code continue -->
```ts
import { Password } from "@afora/core";

const AccountBlueprint = blueprintOf((ctx) => ({
	email: ctx.email,
	token: ctx.string,
	password: ctx.password,
}));

class Account extends recordOf(AccountBlueprint, {
	sensitive: ["token"], // masked in toJSON; a sensitive property (Password) always is, at any depth
	unique: ["email"], // listed for repositories to enforce; a unique property (Slug) key always is
	change: ["password"], // generates a typed change.password(value)
}) {}

Account.options; // { sensitive: ["token", "password"], unique: ["email"], change: ["password"] }
const hash = (await Password.hash("Jane@1234")).value;
const account = new Account({
	email: "jane@example.com",
	token: "t0k3n",
	password: hash,
});
account.change.password(hash); // same as set("password", hash), returns the record
```

Keys are resolved in the order of the blueprint.

**Masking.** A key holding a property declared `sensitive`, such as `Password` (optional, or a list of them), is always sensitive. `toJSON` (and so `JSON.stringify`) replaces each leaf of a sensitive value (strings, numbers, booleans; objects and lists leaf by leaf) with `MASK` (`"********"`, the same whatever the length, so none leaks), and does the same for every `sensitive` property at any depth, inside nested blueprints and lists too. Reading a key still gives the real value (`account.password` is the hash, for `verify` and repositories). A use case whose `response` is the record's blueprint (`Account.blueprint`) is sent masked the same way by every output (see [Outputs](outputs.md)), and so is one whose response holds a blueprint derived from it: `optionalOf(Account.blueprint)`, `Fields.join(Other)` or a `sliceOf` (for the keys it keeps).

`toJSON()` is typed as it returns: every key of the plain value (`RecordJson`, nothing optional that the blueprint requires), read-only, with the keys of `options.sensitive`, of the plugins and of every `sensitive` property as `Masked`, the value with each leaf as a `string`. So `new User(value).toJSON().email` is a `string`, a sensitive `integer` is a `string` too, and a record field gives the type of its own `toJSON`. A record class built by slicing (`sliceOf`) is typed the same; the value `sliceValue` gives types a nested record by its plain value, so a non-string key masked only through that record's `options.sensitive` is not typed as masked there.

**Uniqueness.** A key holding a property declared `unique`, such as `Slug` (optional or not), is always unique; a list of them is not, since uniqueness applies to a key's value. `unique` only records the intent: a record never compares itself with other records, so two records with the same `email` both build. `options.unique` names the keys a repository (or a unique index in the database) must enforce. `Slug` slugifies its value: `"  Olá Mundo! "` becomes `"ola-mundo"`.

**Changes.** The keys are read-only and only change through `set`, which only the record itself (or a `change.<key>` method) can call. `set` validates the value, stores it, then runs `onSetAll(change)` and then the effect of the key in `onSet`. `change` is `{ key, value, previous }`, and checking `change.key` narrows the rest (annotate it as `RecordChange<User>`).

**Rejections.** An invalid value throws in the `Record` layer, naming the key in `details` (e.g. `{ key: "address.zip" }`) and, with the record, in the message: `Property "address.zip" of record "User" is required.`, `Invalid value for "email" of record "User": ...`. The exception of the property stays in the `trace`, with its own message (`Property "string" is required.`, named after the property). Every issue found is in `details.issues` (the first 100, as [Standard Schema](standard-schema.md) says), and an issue no property raised (a record field given something that is not a record, a list too short) is an `InvalidRecordValue`. So does a key the blueprint does not declare, at any depth, with `UndeclaredRecordProperty` (e.g. `{ key: "addresses.0.extra" }`): the value is rejected, never trimmed. A key cannot take the name of a member of the record (`set`, `toJSON`, `onSet`, `onSetAll` or, when the record has `change` keys, `change`), nor of one every object inherits (`toString`, `valueOf`, `hasOwnProperty`, `__proto__`... all of `Object.prototype`, listed in `RESERVED_RECORD_KEYS`): `recordOf` throws `ReservedRecordKey`. `__proto__`, `constructor` and `prototype` cannot be a key of any blueprint, record or not: `blueprintOf` throws `ReservedBlueprintKey`, so an input can never reach the prototype of a parsed value. A value is read from the input's own keys and its class's getters, not from `Object.prototype`: a key added to `Object.prototype` (prototype pollution) does not fill a key the input lacks. Nor can a class extending the record declare a member with the name of a key, which would hide it: its first record throws `ReservedRecordKey`.

**Name.** A record is named after its class: the name is the `source` of its exceptions, the name of its schema in OpenAPI and, for an entity, what a repository gives its provider. A bundler that minifies renames classes, so anything keyed by that name (a table, a collection) stops matching. `recordOf(blueprint, { name: "User" })` (and `entityOf`) declares the name instead: an identifier (`InvalidRecordDeclaration` otherwise), kept by the class and its subclasses whatever they are renamed to. `recordNameOf(User)`, or `User.recordName`, gives the declared name, or the name of the class without one; a subclass gives its own with `static override readonly recordName = "Admin"`. Use it instead of `User.name` wherever the name is a key. An application registers a record or entity that declares a name under that name (`entities: { User }`); another key throws `InvalidApplicationDeclaration`, so the record has one name everywhere. Without a declared name the key stays free.

**Spread caveat.** The value of a record lives in a `WeakMap`, and each key is a getter on the record's prototype, not an own property. So `Object.keys(user)` is `[]` and `{ ...user }` is `{}` (unless a subclass adds own properties). Metadata is available through `user[Meta].blueprint` and `user[Meta].options` (`Meta` is exported by `@afora/core`), or the class statics `User.blueprint` and `User.options`. The string keys `blueprint` and `options` are available for domain data. For plain data use `user.toJSON()` (frozen, sensitive values masked), or `blueprint.safeParse(value)` to handle plain input into a plain object (a copy of your own, not frozen). A record freezes every object and array it keeps, at any depth, so `user.tags.push(x)` throws: values change only through `set` and `change`. The value of a property that is an object or an array, such as `ctx.json` or `jsonOf`, is copied before it is frozen, so the record never shares it with the caller: changing the object passed in leaves the record as it was. Other objects a property holds, such as a `File`, are kept as they are. An object or an array nested more than 1000 levels below the key (`[[[[...]]]]`, in a property whose schema takes any value) is not kept: `safeParse` gives an `invalid_value` issue at the key (`is nested too deeply`), and the constructor, `set` and `change` throw it, so every value a record keeps can be output by `toJSON` and `JSON.stringify` on every runtime. A key declared `sensitive` is masked whatever it holds; past that depth, inside an object of a class, the rest is one mask. To build a record from another one, pass a plain object of its keys, rather than relying on enumeration of the record itself.

<!-- card: sensitive-keys | keywords: sensitive, secret, mask, masked, hide, never in a response, password, token, hash, toJSON, ********, private field, leak | names: Device=entity -->
A `sensitive` key is masked as `********` by `toJSON` at any depth, so a response never shows its value. A `password` always is, and `update` never takes a sensitive key.

```json afora:partial
{
	"entities": {
		"Device": {
			"fields": {
				"label": "text",
				"apiToken": "text"
			},
			"sensitive": ["apiToken"]
		}
	}
}
```
<!-- /card -->

## Derived keys

A key whose value usually follows another one, such as the slug of a title, is named in `derive`. When a new record is given no value for it, the record fills it:

```ts
import { blueprintOf, recordOf } from "@afora/core";

class Page extends recordOf(
	blueprintOf((ctx) => ({
		title: ctx.text,
		slug: ctx.slug,
		path: ctx.text,
		address: blueprintOf((ctx) => ({ city: ctx.text })),
		city: ctx.slug,
		label: ctx.text,
	})),
	{
		derive: {
			slug: "title", // copied from another key
			path: "slug", // which may be a derived one
			city: "address.city", // or be inside an object
			label: (value) => `${value.city}: ${value.title}`, // or made by a function
		},
	},
) {}

const page = new Page({ title: "Olá Mundo", address: { city: "São Paulo" } });
page.slug; // "ola-mundo"
page.path; // "ola-mundo"
page.label; // "sao-paulo: Olá Mundo"

new Page({ title: "Olá Mundo", slug: "custom", address: { city: "Rio" } }).slug; // "custom"
```

- **Only an absent key is filled**, by the constructor, `safeParse` and `~standard.validate`, at any depth: a record inside another, or in a list, fills its own keys. A given value wins, and `null` is a given value. The key is optional in the type of the input, in the input of the standard [`create`](std-use-cases.md#options) and in the OpenAPI schema of an input.
- **The value goes through its own field.** What is copied is the value of the source once it is handled, and the target handles it again, so a `Slug` is slugified. A value the target rejects is an issue at the derived key, beside every other issue. When the source is invalid or missing, only the source has an issue.
- **The order of the keys does not matter for a copy.** Copies run in the order they depend on each other. Functions run after them, in the order of the blueprint, only when every other value is valid. A function gets a frozen object of the keys handled so far, without the identity of an entity. What it throws is an issue at its key.
- **Its own keys only.** `derive` names keys of the blueprint, as the copied one and as the source. A key that a [plugin](#plugins) adds is neither, and `InvalidRecordDeclaration` says so: the record class of the plugin declares what it derives. A function may read those keys.
- **It happens once.** Changing the source later does not fill the key again, and what a repository reads is never derived: a stored row without the key fails as it does without `derive`. That holds for the row and the records in it: a record of another class that the constructor or a field of the class builds derives its keys, on a read too, and one of the same class does not. To give the key to rows already stored, use an [upgrade](schema-evolution.md).
- **Checked at declaration.** A key the record does not have throws `UndeclaredRecordProperty`. A key derived from itself, a cycle, a path through a list or a variant, and a key that the entity or its repository makes (`id`, `createdAt`, `version`, a sequence...) throw `InvalidRecordDeclaration`.
- **What it fills from an input is chosen by whoever sends it.** A standard `create` or `register` that leaves a derived key out with `omit` still takes it from the key it follows. So a key that a token or a proven email is read from is refused there, as if the input took it ([`register`](auth.md)). A function counts as reading the whole input. Set the key with `values`, or with `computed` in `create`: a key the use case sets is never derived, even when `before` gives it back absent. A record of another class that the constructor of the entity builds still derives its own keys.
- **A sensitive value stays masked.** Copying a sensitive key, or an object that holds one, into a key that is not `sensitive` throws `InvalidRecordDeclaration`: list the derived key in `sensitive` too. What a function reads is not checked, so mind what it returns.

A copy is data, so it can be written in an [`afora.json`](afora-json.md#derived-keys) and `app.describe()` shows it. A function is code: `describe()` shows it as `{ kind: "opaque" }`, and extracting a spec from the application says that the record is not portable.

## The blueprint of toJSON

`recordJsonOf(Record)` is the blueprint of what `toJSON` of a record gives, an entity's identity (`id`, `createdAt`, `updatedAt`, `deletedAt`, and `version` or `expiresAt` when it has them) included, so the JSON a use case sends is described without a second declaration:

```ts
import { blueprintOf, entityOf, Password, recordJsonOf } from "@afora/core";

class Account extends entityOf(
	blueprintOf((ctx) => ({ name: ctx.text, password: Password })),
) {}

const AccountJson = recordJsonOf(Account);
const wire = JSON.parse(
	JSON.stringify(new Account({ name: "Ana", password: Password.demo().value })),
);
AccountJson.safeParse(wire).issues; // undefined
```

- **Each key keeps its field**, except what `toJSON` masks: a key of `options.sensitive` and a property declared `sensitive` (`Password`) become their mask: text for a property that holds one scalar (`email`, an enum, a number), and any value for the rest (an object, a list, a `json`), whose mask keeps its shape. A nested record or entity is the blueprint of its own `toJSON`, at any depth of blueprints, lists, `optionalOf` and variants.
- **Its value is plain**: a frozen object, never an instance, typed as `toJSON()` is (`RecordJsonBlueprint`), so a client parses a response with it.
- **The masks are `sensitive`**: a use case whose response holds the blueprint and that returns the record itself, rather than its `toJSON()`, is still sent masked by every output.
- **One class, one blueprint**: `recordJsonOf(Account)` gives the same object each time. It throws `InvalidRecordJson` for what is not a class made by `recordOf` or `entityOf`.
- **On a client** it comes from `@afora/core/client` too. The record class it reads is code of the record and the entity, not of the server: a client bundle that declares an entity and a contract with `recordJsonOf` reaches no repository, use case, environment or logging.

## Plugins

A plugin carries keys, options and behavior that records and entities share, with no identity of its own. It is made from a record class: the keys of its blueprint, its `sensitive`, `unique` and `change` keys, the methods and getters its class declares, and its `onSet` and `onSetAll`. A record or an entity lists plugins in `options.plugins`, and gets all of that:

```ts
import {
	blueprintOf,
	entityOf,
	hasPlugin,
	recordOf,
	recordPluginOf,
	type RecordEffects,
} from "@afora/core";

class SluggedRecord extends recordOf(
	blueprintOf((ctx) => ({ slug: ctx.slug })), // Slug: always unique
	{ change: ["slug"] },
) {
	get path(): string {
		return `/${this.slug}`;
	}

	protected override onSet(): RecordEffects<SluggedRecord> {
		return { slug: (value) => console.log(`moved to /${value}`) };
	}
}

export const Slugged = recordPluginOf("slugged", SluggedRecord, {
	version: "1.0.0",
});

class Post extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{ plugins: [Slugged] },
) {}

const post = new Post({ title: "Hi", slug: "Olá Mundo" });
post.path; // "/ola-mundo"
post.change.slug("hello"); // sets updatedAt, then logs "moved to /hello"
Post.options.unique; // ["id", "slug"]: repositories get findBySlug
hasPlugin(post, Slugged); // true, and narrows post to the plugin's record
```

- **Behavior.** The plugin's methods run on the record they are applied to, so `this.set` is that record's (an entity's sets `updatedAt` and queues `onUpdate`). Its `onSetAll` and `onSet` effects run for changes to its keys, before those of the record. The constructor of the plugin's class does not run for the record, and its methods cannot use private (`#`) members.
- **Conflicts.** A plugin key or member cannot be one the record, or another plugin, already has (an entity's identity included): declaring the record throws `RecordPluginConflict`. Nor can two different plugins share a name. A plugin's class cannot replace a member every record has (`toJSON`, `set`...), and cannot be an entity (plugins have no identity): `recordPluginOf` throws `InvalidRecordPlugin`.
- **Composition.** A plugin's class can declare plugins itself: they are applied with it, each once, and listed in `plugin.requires`. `Post.plugins` lists them all.
- **Tracking.** `hasPlugin(value, plugin)` (or `plugin.is(value)`) tells a record, an entity or a class of them having the plugin, through `requires` and subclasses too. `hasPlugin(value, "slugged")` checks by name. `pluginsOf(value)` lists them.

**Standard plugins.** afora ships five plugins, `Publishable`, `Archivable`, `Taggable`, `Ownable` and `Authenticatable`, each described with an example in [Std properties](std-properties.md#record-plugins). They can be listed as they are (`plugins: [Publishable]`), and `recordOf` and `entityOf` pick from them, as the catalog `StdRecordPlugins`, when `options.plugins` is a function, the way `blueprintOf` picks from `Std`:

<!-- docs:code continue -->
```ts
class Article extends entityOf(
	blueprintOf((ctx) => ({ title: ctx.string })),
	{
		plugins: (ctx) => [ctx.publishable, ctx.taggable, ctx.ownable],
	},
) {}
```

| Plugin            | Keys                                     | Adds                                             |
| ----------------- | ---------------------------------------- | ------------------------------------------------ |
| `publishable`     | `publishedAt?`                           | `publish(at?)`, `unpublish()`, `isPublished`     |
| `archivable`      | `archivedAt?`                            | `archive(at?)`, `restore()`, `isArchived`        |
| `taggable`        | `tags?` (strings)                        | `tag(...tags)`, `untag(...tags)`, `hasTag(tag)`  |
| `ownable`         | `ownerId` (an `OwnerId`)                 | `isOwnedBy(id)`, `transferTo(id)`                |
| `authenticatable` | `email` (unique), `password` (sensitive) | `change.password(hash)`, `verifyPassword(plain)` |
| `verifiable`      | `emailVerifiedAt?`                       | `isEmailVerified`; experimental, see [A verified email](auth.md#a-verified-email) |
| `secondFactor` (experimental) | `subject` (unique), `secret?` and others, all sensitive but the dates | `isOn`; see [A second factor](auth.md#a-second-factor) |
| `teamMember`      | `teamId`, `memberId`, `role`, `membership` (unique, derived) | `assignRole(role)`; experimental, see [Teams](teams.md) |
| `teamInvitation`  | `teamId`, `email`, `role`, `invitedBy`, `expiresAt`, `digest?` (sensitive), `invitation` (unique, derived) | `seal(digest)`; experimental, see [Teams](teams.md#inviting) |
| `apiKey` (experimental) | `digest` (sensitive), `prefix`, `scopes`, `createdBy`, `expiresAt?`, `revokedAt?` | `revoke(at?)`, `isRevoked` |

Your own catalog is `recordPluginCatalogOf(Slugged, ...StdRecordPlugins.list)`, given to `recordBuilderOf(catalog)` or to `entityBuilderOf({ ..., plugins: [catalog] })`. A later catalog replaces a plugin of an earlier one that has the same name.

**Serialization.** A plugin is a descriptor in JSON (`plugin.toJSON()`): its name, version, keys, `sensitive`, `unique` and `change` keys, member names and requirements. Methods are listed by name, never serialized as code, so a catalog resolves a descriptor back to the plugin that implements it:

<!-- docs:code continue -->
```ts
import { recordPluginCatalogOf, StdRecordPlugins } from "@afora/core";

const catalog = recordPluginCatalogOf(Slugged, ...StdRecordPlugins.list);
const PostBlueprint = blueprintOf((ctx) => ({ title: ctx.string }));

const json = JSON.stringify(Post.plugins);
// [{"kind":"record-plugin","name":"slugged","version":"1.0.0","keys":["slug"],...}]

const plugins = catalog.resolveAll(JSON.parse(json));
class Rebuilt extends entityOf(PostBlueprint, { plugins }) {}

catalog.resolve("slugged"); // by name
catalog.resolve("slugged@1.0.0"); // by name and version
```

`resolve` throws `UnknownRecordPlugin` when the catalog has no plugin of that name. It throws `IncompatibleRecordPlugin` when the catalog's plugin does not satisfy the reference: a different major version (minor, below `1.0.0`), an older version, or keys, options, members or requirements the descriptor lists that it no longer has. Typing is lost once plugins go through JSON, since they are only known at runtime.

## Slicing (experimental)

Slicing is experimental: it lives in `@afora/core/experimental`, may change in any release and is not covered by [`VERSIONING.md`](../VERSIONING.md).

`sliceOf(blueprint, selector)` gives a new blueprint with only the fields `selector` names, recursively into nested blueprints, records and lists. Optional fields stay optional and lists stay lists. A property is kept with its flags (`sensitive`, `unique`, ...); a nested record stays a record, with the `sensitive`, `unique` and `change` keys it declares among the keys kept, so it still masks its sensitive keys and is still `writeOnly` in `toOpenAPI`. A sliced blueprint keeps the `sensitive` keys the records of the blueprint it was sliced from declare, among the keys kept, so a use case response of it is masked the same way. The selector is a mask, `true` keeping a field whole and an object keeping only its keys, or a blueprint or record class, whose keys, at any depth, are the mask.

```ts
import { blueprintOf } from "@afora/core";
import { sliceOf, sliceValue } from "@afora/core/experimental";

const Person = blueprintOf((ctx) => ({
	name: ctx.text,
	email: ctx.email,
	address: blueprintOf((ctx) => ({ street: ctx.text, city: ctx.text })),
}));
const CardBlueprint = blueprintOf((ctx) => ({ name: ctx.text }));

const Card = sliceOf(Person, { name: true, address: { city: true } });
const Same = sliceOf(Person, CardBlueprint); // keys of another blueprint or record class
```

A nested record or entity the selector names whole (`true`, or the same class in a blueprint or record selector) is kept as it is. One sliced to some of its keys becomes a plain record of those keys, not an entity: its identity keys (`id`, `createdAt`, ...) are in it only if the selector names them, and it has no events, `destroy` or plugin members. A sliced record field still accepts an instance of the original record.

A key the blueprint does not have is a type error and throws `UndeclaredBlueprintProperty`. The types `SliceMask` and `ValueMask` describe a selector mask, and `SlicedBlueprint` and `SlicedValue` the results.

`sliceValue(value, selector)` does the same to data: it strips the keys the selector does not name, through objects and lists, and does not validate. A record instance is read by its `toJSON`, so what is sensitive stays masked; a plain object is copied as it is. A key missing from the value is left out.

<!-- docs:code continue -->
```ts
const post = {
	title: "Hi",
	body: "...",
	author: { name: "Jane", email: "jane@example.com" },
};
sliceValue(post, { title: true, author: { name: true } }); // { title, author: { name } }
```
