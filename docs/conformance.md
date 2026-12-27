# Conformance suite

The conformance suite writes down, as data, part of what an `afora.json` means: each case is a JSON document that says "this spec, with this input, gives this value or these issues". It is for whoever changes what a spec gives, or writes a tool that reads one. A change in behavior that a case covers fails CI until the case is updated on purpose, and a tool in any language can read the same files and check that it reads a spec as afora does.

To test an application of your own you do not need it: see [Testing an application](testing.md).

The suite lives in `tests/conformance/`. Its runner is TypeScript: it generates the application of each spec with `@afora/codegen`, runs the operation of each case against it, and compares the outcome.

```bash
bun run test:conformance
```

CI runs it too.

## What is covered

| Group             | File                | State                                                                                                 |
| ----------------- | ------------------- | ----------------------------------------------------------------------------------------------------- |
| `std-properties`  | `std-properties.json` | Covered: every Std property a spec can name, but `file`, with a valid and an invalid value.         |
| `blueprints`      | `blueprints.json`   | Covered: nested blueprints, optional keys, lists of blueprints and of properties, variants, record fields. |
| `records`         | `records.json`      | A first set: `toJSON` masking of sensitive keys, at any depth, and keys a record does not declare.    |
| `expressions`     | `expressions/expressions.json` | Covered: every operator of the [expressions of steps](use-cases.md#expressions), and what is refused. In a format of its own; see below. |
| steps             |                     | Not yet.                                                                                              |
| standard use cases |                    | Not yet.                                                                                              |
| routes and access |                     | Not yet.                                                                                              |
| events            |                     | Not yet.                                                                                              |

The groups that are not covered need operations that run a use case against the contents of a repository, or read a route. They are not in the format yet: a case file can only say `parse`.

Two properties are left out of `std-properties`: `file`, whose value is a file and not JSON, and `schema`, which a spec cannot use because it needs a TypeBox schema.

Every `code` of an issue that a property or a blueprint can give is covered at least once. The runner holds them as a `Record<IssueCode, true>`, so `bun check` fails when a code is added to the core or removed from it and not here, and a test fails for a code that no case of `std-properties` or `blueprints` expects: a code added to the core needs a case in the same change.

## The files

```text
tests/conformance/
  case.schema.json     the JSON Schema of a case file
  expressions.schema.json  the JSON Schema of the vectors of expressions
  expressions/*.json   the vectors of expressions
  specs/*.afora.json   specs shared by many cases
  cases/*.json         the case files, one per group
  runner.ts            the TypeScript runner
  conformance.test.ts  runs every case, and checks the coverage
```

Every file of `cases/` is validated against `case.schema.json` before any case runs, and a file that does not validate stops the run.

## A case file

```json
{
	"$schema": "../case.schema.json",
	"format": 1,
	"group": "blueprints",
	"cases": [
		{
			"id": "blueprint/list/too-few",
			"description": "Optional: what the case is about.",
			"specFile": "specs/shapes.afora.json",
			"operation": "parse",
			"target": "Signup",
			"input": { "name": "Ana", "email": "ana@example.com", "addresses": [] },
			"expect": { "issues": [{ "code": "too_few_items", "path": ["addresses"] }] }
		}
	]
}
```

| Key           | What it is                                                                                                              |
| ------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `format`      | The version of the format: `1`.                                                                                          |
| `group`       | `std-properties`, `blueprints` or `records`.                                                                             |
| `id`          | Unique in the suite. It names the case in a report.                                                                      |
| `spec`        | The `afora.json`, in place. Or:                                                                                          |
| `specFile`    | The `afora.json`, in a file shared by cases, as a path from the directory of the schema (`specs/<name>.afora.json`).      |
| `operation`   | `parse`: the `safeParse` of the target on the input. The only operation of `format` 1.                                    |
| `target`      | The name of a blueprint or a record declared in the spec.                                                                |
| `input`       | Any JSON value. Leave the key out for an input that is `undefined`.                                                      |
| `expect`      | `{ "value": ... }` or `{ "issues": [{ "code", "path" }] }`.                                                              |

A case has exactly one of `spec` and `specFile`. A property is tested through a blueprint with one field, `value`, so the path of its issue is `["value"]`: `specs/std.afora.json` has one such blueprint per Std property.

## Values that travel

The data is JSON, and nothing in it depends on a language.

- **Absent keys.** A key that is not in the input is not in the JSON. `null` is a value: for an optional key it is rejected, and an absent key is not. In an expected `value`, a key that must be absent is left out: a key present on one side and absent on the other is a difference.
- **Dates.** A date is a string, as the Std properties hold it: `date` is `2026-12-19`, and `dateTime`, `createdAt`, `updatedAt` and `deletedAt` are RFC 3339 (`2026-12-19T10:00:00Z`, or with an offset). A number is not a date, and a `Date` object is not in the data.
- **Numbers.** A number is a JSON number, compared by value. `1` and `"1"` differ; no property coerces.
- **The value.** The `value` of an outcome is the JSON of the parsed value, as it would be sent: a record is masked as its `toJSON()` is, so a sensitive key reads `"********"`.
- **Generated values.** A value that is different every time (an id, a timestamp, a hash) is matched by what it is and not by what it is worth: an object with the only key `$match` stands for it in an expected `value`.

  | `$match`      | A value that is                                                      |
  | ------------- | -------------------------------------------------------------------- |
  | `any`         | present, whatever it is                                              |
  | `string`      | a string that is not empty                                           |
  | `uuid`        | a UUID in its text form                                              |
  | `isoDateTime` | an RFC 3339 date and time                                            |

  A case that expects an object whose only key is `$match` as data cannot be written in format 1. The schema checks the matchers at any depth of `value`.
- **Objects and arrays.** An object is equal when it has the same keys with equal values, in any order of keys. An array is equal when its items are equal, in order.
- **Issues.** An expected issue is its `code` and its `path`: the keys and indexes from the input, `[]` for the input itself. The `message` and the `source` of an issue are not compared, since they are words. The issues of an outcome are compared as a set of `(code, path)`: their order does not count, and an issue that is repeated counts once. Every expected issue must be in the outcome and the outcome has no other.
- **At most 100 issues.** A parse gives the first 100 issues it finds, in order, and stops ([Standard Schema](standard-schema.md)). A case with more problems than that lists the first 100, and the runner compares them as any others, so a runner that does not stop at 100 must cut its issues in the order the core finds them before it compares. `blueprint/limit/stops-at-100-issues` is the case.
- **Text.** The length of a string, for `min` and `max`, is counted in code points: not UTF-16 units (one emoji is 1) and not graphemes (`e` and a combining accent are 2). A slug folds accents (`Olá Mundo!` is `ola-mundo`). A runner in a language whose strings are UTF-8 or UTF-16 counts as the cases say.

## Expressions of steps

An expression has no spec around it, so its vectors have their own file, `expressions/expressions.json`, and their own schema, `expressions.schema.json`. Each says what an expression gives over some names, or what is wrong with it:

```json
{
	"format": 1,
	"cases": [
		{
			"id": "eq/number-and-text",
			"expression": { "eq": ["$entry.version", "3"] },
			"names": { "entry": { "version": 3 } },
			"expect": { "value": false }
		},
		{
			"id": "shape/eq-with-one",
			"expression": { "eq": [1] },
			"expect": { "issues": [{ "code": "invalid_expression", "pointer": "/eq" }] }
		}
	]
}
```

`names` holds what each name is bound to: `$entry.version` is the key `version` of `entry`, and what is not there is undefined. `expect` is the `value` it gives, `{ "absent": true }` when that is undefined, or the `issues` it is refused with, in the order of the tree, each with its JSON Pointer from the root of the expression. Whether a name is in scope is not in the vectors: it depends on the steps around. A second list, `values`, has vectors with a `value` in place of the `expression`: what a step reads in it, where `{ "expr": <expression> }` is [computed](use-cases.md#computed-values) and anything else is data. The runner checks `@afora/core` and `@afora/codegen` against the same file. Expressions are experimental, so a vector may change until they are not.

## Another runner

A runner in another language reads the case files, builds what the spec declares and, for each case, parses `input` with the `target` and compares as above. What it needs is a parser that gives the same value and the same `(code, path)` as `@afora/core` for the specs of the suite; it need not generate TypeScript. It can skip a group it does not implement, and say so.

## How the format grows

New operations and new groups are added within `format` 1, with a new value of `operation` and of `group` in the schema. A runner that meets an `operation` it does not know skips the case and reports it as skipped, never as passed. `format` changes only when the meaning of a key that exists changes, and a runner that does not know the `format` of a file does not run it.

## Adding a case

Add it to the file of its group and run `bun run test:conformance`. A case states what the behavior is documented to be: if the runtime gives something else, that is a bug to look at, and the case is not changed to match it. When a case records a behavior that is only what the runtime does today, its `description` says so.

A shape that many cases share goes in `specs/`; a spec used by one case can be inline.
