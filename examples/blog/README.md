# Blog

A whole HTTP API generated from one [`afora.json`](afora.json), stored in SQLite through [`@afora/drizzle`](../../packages/drizzle/README.md). Copy it to see what a spec-first project looks like with more than one entity. For the format of the spec, see [afora.json](../../docs/afora-json.md).

## What it does

- **Users** with the [`authenticatable`](../../docs/auth.md) plugin: `register` answers with the password masked, a second registration with the same email is a 409, `login` answers 200 with the right password and 401 with a wrong one.
- **Posts** with an author (a `User`, stored by reference), a `Title` of 3 to 120 characters, a `draft` or `published` status that can only change through `change.status`, tags and a publication date from the `taggable` and `publishable` plugins. They are deleted softly: a deleted post leaves the reads.
- **An HTTP API** on Hono with an [OpenAPI](../../docs/openapi.md) document at `/openapi.json`, and an invalid body answered as a 400 with its issues.

## The files

Written by hand:

| File                                 | What it is                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| [`afora.json`](afora.json)           | The spec: properties, entities, repositories, exceptions, use cases, commands and the `Api` output.       |
| [`src/provider.ts`](src/provider.ts) | The `database` provider that `afora.json` names, made from the `Database` environment variable `BLOG_DB`. |
| [`src/db.ts`](src/db.ts)             | Opens the SQLite file (`:memory:` by default) and creates the two tables.                                 |
| [`src/schema.ts`](src/schema.ts)     | The Drizzle tables, one per entity.                                                                       |
| [`src/register.ts`](src/register.ts) | Types what `useApplication()` gives anywhere in the blog ([applications](../../docs/applications.md)).    |
| [`src/server.ts`](src/server.ts)     | `App.start()` and `Bun.serve`.                                                                            |
| [`catalogs.ts`](catalogs.ts)         | Tells codegen where the `drizzle` provider and the `hono` sink come from.                                 |

[`src/domain`](src/domain) is generated from `afora.json`. Do not edit it: the test fails when it differs from what the spec gives.

## Run it

From the root of the repository:

```bash
bun install
bun run test:blog                 # the tests below
cd examples/blog
bun install
bun run start                     # http://localhost:3000/api, OpenAPI at /openapi.json
bun run generate                  # afora.json -> src/domain
BLOG_DB=blog.db bun run start     # keeps the data in a file
```

## What `blog.test.ts` checks

- `src/domain` equals what `afora.json` generates, file by file (no drift).
- The started application is reachable through `useApplication()`, typed by `Register`.
- The API: register and its 409, login, a 400 with issues, create, publish, list and delete of posts with `x-user-id`.
- `/openapi.json` is a valid OpenAPI document.
- `extractSpec(App)` gives back `afora.json`.

## Taking it out of the repository

In the repository, `tsconfig.json` extends the root one and maps `@afora/*` to the sources, and `generate` runs the codegen from `../../packages`. Copied out, none of that exists. The steps below were tried in an empty directory against `@afora/core@beta` (27.1.0-beta.3).

1. Copy `afora.json`, `catalogs.ts`, `src/`, `blog.test.ts` and `package.json` to a new directory.
2. Install the published packages. `beta` is the channel of 27.1 while it is in beta; drop it once 27.1 is the `latest`:

   ```bash
   bun add @afora/core@beta @afora/drizzle@beta @afora/hono@beta drizzle-orm@0.45.4 hono typebox
   bun add -d @afora/cli@beta @afora/codegen@beta @seriousme/openapi-schema-validator @types/bun
   ```

3. Replace `tsconfig.json`. Remove `extends` and every entry of `paths`, and give it the options the root one had:

   ```json
   {
   	"compilerOptions": {
   		"lib": ["ESNext"],
   		"target": "ESNext",
   		"module": "Preserve",
   		"moduleResolution": "bundler",
   		"allowImportingTsExtensions": true,
   		"verbatimModuleSyntax": true,
   		"noEmit": true,
   		"types": ["bun"],
   		"strict": true,
   		"skipLibCheck": true,
   		"noUncheckedIndexedAccess": true
   	},
   	"include": ["**/*.ts"],
   	"exclude": ["node_modules"]
   }
   ```

4. In `package.json`, the `generate` script becomes the `afora` binary of [`@afora/cli`](../../docs/cli.md):

   ```diff
   -"generate": "bun ../../packages/codegen/src/cli.ts generate afora.json --providers ./catalogs.ts --stages ./catalogs.ts",
   +"generate": "afora generate afora.json --providers ./catalogs.ts --stages ./catalogs.ts",
   ```

5. In `afora.json`, point `$schema` at the installed one: `"./node_modules/@afora/codegen/afora.schema.json"`.
6. `bun run generate` (it answers `Everything is up to date.`), `bun test` and `bun run start`.
