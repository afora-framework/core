# Validators for a client

`afora-codegen validators` writes, from an `afora.json` or an application, one validator per property, blueprint, record and entity, and for the input and the response of each use case the spec writes inline. A validator is plain TypeScript that imports neither `@afora/core` nor TypeBox: a browser, a mobile app or a worker checks a form or a response with it and gets what `@afora/core` would give, the same value or the same issues.

## When to use them

Use them in a client that should not carry the runtime of the server. `@afora/core/client` gives the same blueprints with the same checks, but it brings TypeBox and its formats: 57.4 kB gzipped for the flat object of the benchmarks (`{ name, email, age }`, see [Performance](performance.md)). The validator of that object, with the runtime it shares with the others, is 7.2 kB gzipped (`bench/entries/afora-aot.ts`, held under 8 kB by `bun run bench:guard`). The runtime is about 7 kB of that and is paid once; each validator adds about 0.2 kB (three fields) to 1.1 kB (a form of forty fields, `bench/entries/afora-aot-realistic.ts`, 8.3 kB with the runtime, held under 10 kB). A validator only checks and normalizes; what it leaves to the server is under [What a client gives up](#what-a-client-gives-up).

Keep `@afora/core/client` when the client builds records, needs a property with code of its own, or already loads TypeBox. Keep `@afora/core` on the server: the validators are for the other side of the wire, not a replacement for parsing where the data is kept.

## Writing them

```bash
bunx afora-codegen validators                              # afora.json -> <output.dir>/validators
bunx afora-codegen validators afora.json --out web/src/validators
bunx afora-codegen validators src/app.ts#App --out web/src/validators
```

The same is exported as functions: `generateValidators(spec, extended?, { dir? })` for a spec, and `generateApplicationValidators(app, { dir? })` for an application written in TypeScript (its spec is read with `extractSpec`). Each gives `{ files, validators, issues }` and writes nothing; the command writes the files with the same rules as `generate` (only files that start with the generated banner are replaced). See [Command line](cli.md#afora-codegen-validators).

The folder holds:

| File               | What it is                                                                                                                 |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `<name>.ts`        | One validator, `export const Name: Validator<Name>`, and its output type, `export type Name`.                              |
| `runtime.ts`       | What every validator runs: the walk of a value, the checks of each keyword, the formats, the messages and the Std steps.  |
| `index.ts`         | Every validator, with the types `Issue`, `ParseResult`, `Validator`, `JsonValue` and `FileLike` (what a file property gives: its `size` and `type`, so a client needs no DOM library). A type whose name a validator takes is left out of the index. |

A property or a blueprint `Name` gives a validator `Name`. A record or an entity `Name` gives `NameJson`: it checks what `toJSON()` of the record gives, the shape of `recordJsonOf(Name)`, which is what a response carries. A use case `Name` whose `input` or `response` is written inline (`{ "fields": {...} }`, a response list included) gives `NameInput` and `NameResponse`, which parse as its `blueprint` and its `response` do; one that names a blueprint is covered by that blueprint's validator, and its `context` is the server's, so it has none. Only what the spec declares is written, not what it takes from an application it extends. Any name a spec allows works, `Validator` or `Issue` included: a validator module imports the runtime under names no declaration can take. The generated code type-checks under `strict` with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `noPropertyAccessFromIndexSignature` and `isolatedDeclarations`, without the DOM library.

<!-- docs:code skip: imports the files afora-codegen validators writes for a spec the page does not hold -->

```ts
import { Contact, type Issue, MemberJson } from "./validators";

const form = Contact.safeParse({ name: "  Ana ", email: " ANA@Example.com " });
if (form.issues) {
	show(form.issues); // [{ code, path, message, source }], as the server gives them
} else {
	send(form.value); // { name: "Ana", email: "ana@example.com" }
}

const response = MemberJson["~standard"].validate(await fetchMember());
```

Each validator has `safeParse(value)`, which never throws for an invalid value, and `~standard` (Standard Schema V1, `vendor: "afora"`), so a form library or a router that takes a Standard Schema takes it as is.

## What is the same as the server

For every value, a validator gives what the blueprint of `@afora/core` gives:

- the same value, with the same steps run on it: a text, a url and an ip trimmed, an email trimmed and lowercased, a phone without spaces, dots, dashes and parentheses, a slug made by `toSlug`, an id lowercased, a file checked for its type and size, `-0` of money turned into `0`;
- or the same issues, each with the same `code`, `path`, `message` and `source`, in the same order, at most 100, as [Standard Schema](standard-schema.md) describes.

Two tests of `@afora/codegen` hold this. A differential test generates the application and the validators of ten fixtures, twelve specs in all (every property of the Std catalog that a spec can name, with and without options; money, files and JSON; lists with `minItems` and `maxItems`; variants, inline and named, optional and in lists; optional keys; nested blueprints; records and entities with each id strategy, every Std plugin and sensitive keys; the inline input and response of use cases) and parses more than 120,000 values with both (the test fails under that floor), accepted and rejected, objects with keys on their prototype among them, comparing each result. A second test checks the copies the runtime holds against their originals: each keyword and message against TypeBox (its `en_US` locale), the formats (`email`, `url`, `ipv4`, `ipv6`, `uuid`, `date`, `time`, `date-time`) against TypeBox's registry, and `toSlug` against the one of `@afora/core`. An update of TypeBox or of `@afora/core` that changes any of them fails that test until the runtime follows.

## What is not written

A declaration the runtime cannot parse as `@afora/core` does has no validator, and is reported with a code:

| Code                                 | What                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `opaque_property`                    | An opaque property (`"opaque": true`), or a `propertyOf` with steps of its own, `jsonOf({ schema })` or `SchemaProperty` in an application. |
| `record_field`                       | A field of a blueprint that holds a record or an entity: parsing it builds an instance of its class. Use the `NameJson` validator.          |
| `record_variant`                     | A variant of a blueprint that is a record or an entity, for the same reason.                                                                |
| `unsupported_schema`                 | A schema with a keyword the runtime does not check (`$ref`, `not`, `if`...), or a format of TypeBox's registry it does not carry.           |
| `custom_property`, `schema_property` | A property built from the spec whose steps the runtime does not carry. A guard: no spec of today gives one.                                 |
| `build_failed`                       | `@afora/core` refused to build the declaration; the message is its own. A guard: `validateSpec` refuses what it knows to fail first.        |
| `unknown_type`, `cycle`, `not_a_type`, `unknown_field` | Guards of the builder: `validateSpec` refuses an unknown type, a cycle and a field that is not a type before any is built. |
| `name_conflict`                      | A validator whose name is another declaration, or whose file another validator, `runtime.ts` or `index.ts` takes.                           |

What uses a declaration without a validator has none either, and is reported too. Nothing is left out in silence: the command writes the validators it can, prints each declaration it skipped as `skipped <path>: [code] message`, and exits `1`, or `0` with `--allow-skipped`. An invalid spec, or an application whose spec is invalid, writes nothing: its issues are printed as `check` prints them, and the exit code is `1`.

## What a client gives up

A validator checks and normalizes a value. Everything else of the model stays on the server:

- **No records.** A result is a plain object: no class, no `change.<key>`, no masking by `toJSON`, nothing frozen. A record nested in a record's JSON is checked as its JSON.
- **No entities.** No id is made and no time stamp is set; the JSON of an entity has its `id` and `createdAt` already, so the validator requires them. No events.
- **No repositories or use cases.** A `unique` key cannot be checked without the data, so it is not; neither is anything a use case does.
- **No code of your own.** A property with a `preHandle`, `afterHandle` or `parse` written by hand has no validator, and neither has what uses it.
- **No TypeBox.** A schema with a keyword or a format the runtime does not carry has no validator (`unsupported_schema` above); `@afora/core/client` checks it.

The validators follow the spec they were written from, and `runtime.ts` follows the `@afora/codegen` that wrote it. Write them again when the spec changes, as with `generate`, and when you update `@afora/core` or `@afora/codegen`; there is no package to keep in step at run time.
