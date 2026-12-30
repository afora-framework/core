# Versioning

afora follows [Semantic Versioning](https://semver.org). This file says what that promises.

## Policy

Versions are `YY.minor.patch`, for example `27.1.3`, with an optional prerelease `-alpha.<n>`, `-beta.<n>` or `-rc.<n>` (see [Channels](#channels)). It is valid semver, so a range such as `^27.0.0` works and means "any 27.x.y from 27.0.0".

- **Major (`YY`)** is the year of the cycle: 27 is the 2027 cycle. It is raised at most once a year, and only a major may break the contract. Within one major, nothing in the contract breaks.
- **Minor** adds features. **Patch** fixes bugs.
- Before 27.0 (`0.0.x`), anything may break. Every breaking change is listed in `CHANGELOG.md` under the section of the next release (`## <version> — unreleased` until it is dated), marked **Breaking.**, and has a block in that release's `### Migration` section: what the code looked like before and what it looks like after, in `ts` blocks.
- From 27.0 on, a breaking change can only ship in the next year's major (28.0.0 for the 2028 cycle), and only after it was deprecated as described in [Deprecation](#deprecation). The same **Breaking.** and Migration rules apply to that major.
- `@afora/core`, `@afora/codegen` and `@afora/mcp` follow the same rules, as do the other `@afora/*` packages. A change to the `afora.json` spec counts for `@afora/codegen`.

## What is the contract

- The runtime behavior documented in `README.md` and the docs.
- Every exported value and type of these entries, except what is listed below as not the contract:
  - `@afora/core` (`src/index.ts`): the stable API, what application code imports;
  - `@afora/core/client` (`src/client.ts`): the part of the stable API a client needs to declare blueprints and parse values, the same objects as `@afora/core`; that it reaches none of the code of records, entities, repositories, use cases or outputs is part of the contract too (`src/client.test.ts` names the few leaf modules of those folders it shares, such as the check of a declared name);
  - `@afora/core/adapters` (`src/adapters.ts`): the plumbing for sinks, providers and code generators, such as `IRepositoryProvider`, `sinkOf`, `problemOf` and the `app.describe()` types;
  - `@afora/core/testing` (`src/testing/index.ts`), all of the testing tier: the contract kits `providerContract`, `httpProviderContract`, `propertyContract`, `useCasePluginContract` and `serviceContract` with their types (`ContractRunner`, `ProviderContractOptions`, `HttpProviderContractSettings`, `PropertyContractOptions`, `UseCasePluginContractOptions`, `ServiceContractCase`, `ServiceContractSettings`); `flagProviderContract`, experimental: it may change in any release; `memoryPublisher` and `MemoryPublisher`; `spyProvider`, `ProviderSpy` and `SpiedCall`; `manualClock`, `ManualClock` and `ClockSpan`; `testApplicationOf`, `TestApplication` and `TestApplicationOptions`; the test data and event assertions `exampleOf`, `factoryOf`, `sequence`, `sequentialIds`, `eventsOf`, `expectEvents`, `MissingSample`, `UnexpectedEvents` and the types `Factory`, `FactoryDefaults`, `FactoryInput`, `Sequence`, `EventSource` and `RaisedEvent`. `guaranteesContract`, `runGuarantees`, `guarantees`, `guaranteeEntities`, `faultyProvider` and `GuaranteeBroken`, with the types `Guarantee`, `GuaranteeCall`, `GuaranteeCheck`, `GuaranteeCheckReport`, `GuaranteeEntity`, `GuaranteeReport`, `GuaranteesOptions`, `GuaranteeWorld`, `FaultyProvider`, `ProviderFault` and `ProviderWrite`, are experimental: they may change in any release. `formulaContract`, with the types `FormulaContractCase` and `FormulaContractOptions`, is experimental too, and so are `recordedRunner` with `RecordedReport` and `RecordedCase`, and the report they give. A case added to a kit later is a minor change, listed in the CHANGELOG, since it can fail a package that passed before.

  [docs/api-tiers.md](docs/api-tiers.md) lists the tier of every export.
- For the other packages of this repository, the exports of the entries [`packages/maturity.json`](packages/maturity.json) marks stable or proven ([Maturity](#maturity)), except what their docs or TSDoc call experimental.
- The format of serializable descriptors: record plugin descriptors (`kind: "record-plugin"`), the output of `app.describe()`, and operation descriptors when they exist.
- Standard Schema behavior: the vendor is `"afora"`, `~standard.validate` never throws for invalid input, and each issue has a `code`, a `path` and a `source`. The `code` values are part of the contract.
- The `afora.json` spec (`version: 1`) and its JSON Schema, `afora.schema.json`. The spec only receives additions.
- The `"afora"` field of a `package.json`, by which a package states its catalog (`{ "providers"?, "stages"?, "policies"?, "services"?, "formulas"? }`, each an array of `{ name, module?, export, ... }`), and what `discoverCatalog` of `@afora/codegen` reads from it: it is part of the contract of `@afora/codegen`, as the spec is, and only receives additions. `"formulas"` is experimental: its entries, as `formulaEntriesOf` gives them, may change in any release. See [Packages built on afora](#packages-built-on-afora).
- The lists of reserved keys, such as `RESERVED_RECORD_KEYS` (in `@afora/core/adapters`). They do not grow: new framework members are only added under symbol keys, so a key that is valid today stays valid.

## What is not the contract

- The text of error messages. Match on the exception class, its `layer` or an issue `code`.
- Types marked `@internal`.
- Anything under the `experimental` subpath (`@afora/core/experimental`). It may change or be removed in any release; it is promoted to `@afora/core` or `@afora/core/adapters` when it settles. Each export there states, in a `// promote when:` comment in `src/experimental.ts`, what would promote it, and a new one comes with that comment (`src/experimental.test.ts` checks it).
- The `steps` subpath (`@afora/core/steps`, `src/steps.ts`), and the forms of steps that come with it, until each one is promoted, which is not before one minor release without a change to it ([API tiers](docs/api-tiers.md)). The steps `@afora/core` runs by itself are the contract, as they have been since 27.0, and so is the result of running them, with or without `stepsOf`.
- The forms of steps that decide: an expression in an `ensure`, `when` on any step (with it, an early `return`), `cases`, `each`, and the `catch` and `retry` of a step. They are experimental until promoted, though a use case or an `afora.json` takes them without the `experimental` subpath, which holds the types of an expression, of `catch` and of `retry`.
- The step engine under `@afora/core/steps` (`@esteira/core`) and its version. Only what `stepsOf` gives is the API.
- Internal modules of the package (`dist/core/...`, `dist/std/...`): only the entries above are exported, and what they do not export is not the API.
- Performance numbers, such as those in `bench/RESULTS.md`.
- The exact shape of hovers, completions and diagnostics in an editor. They are tracked by `bun run test:type-perf`, and a change to them is reviewed, but it is not breaking.
- Private and protected members and any internal that the docs do not describe.

## Additive changes

These ship in a minor:

- A new export, function, class or type.
- A new optional option, field or parameter.
- A new optional method on an interface that users implement, such as `IRepositoryProvider`.
- A new optional field in a descriptor or in the spec.
- A new issue `code`. It is additive, and it is documented in the README and the CHANGELOG. Code that matches on `code` should have a fallback for unknown values.
- A new exception class, in a layer that already exists.
- A new exception layer. The set of layers is closed: a package cannot declare a layer of its own, and a new layer ships only in a minor and is recorded in the CHANGELOG. Code that switches on `layer` should have a fallback for unknown values.
- A new member under a symbol key.

## Breaking changes

These ship in a major:

- Removing or renaming anything in the contract.
- Narrowing the input a function, option or spec accepts.
- Widening a returned or exported type, for example a value that can now also be `undefined`.
- A new required member of an interface that users implement, such as `IRepositoryProvider`.
- Changing a default.
- Removing or renaming an issue `code`, or changing when it is raised.
- Changing the meaning of a field in a descriptor or in the spec, or making an optional one required.
- Adding a key to a reserved list.
- Dropping support for a version listed under "Supported ranges".

A fix that makes the code match what the docs already said is not breaking, even if some code relied on the bug. It is listed in the CHANGELOG.

## Deprecation

Something in the contract is not removed at once. First it is deprecated:

1. Its JSDoc gets `@deprecated`, with what to use instead.
2. It logs a warning once per process, with `console.warn`.
3. The CHANGELOG lists it under "Deprecated".

It is removed only in a major, and no sooner than the next year's major.

## Maturity

[`packages/maturity.json`](packages/maturity.json) holds the level of every package, of each entry it exports, and of the experimental parts an `afora.json` can use. The READMEs show it, and `check` warns about the experimental parts a spec uses until its [`experimental`](docs/afora-json.md#experimental-parts) lists them. A level is given to a package entry, not to each export of it: what its docs or TSDoc call experimental stays so in a stable entry, outside the contract.

- **Experimental:** may change or be removed in any release.
- **To stable**, all five:
  1. *Kit:* the contract kit of its kind (its tests, when no kit exists) passes in a CI job that is required; an adapter of an outside system runs against real server software, a container counting and a recording or fake not.
  2. *A release:* it was published on npm (alpha excluded) in an earlier version, with no **Breaking.** change since.
  3. *What it stores:* a test reads with this version what an earlier release wrote, or it stores no format of its own, said why.
  4. *Docs:* a page with its limits.
  5. *Owner:* a person in CODEOWNERS.
- **To proven:** stable, and run by the reference application of the repository and by one application outside the project, listed in the page of [#700](https://github.com/afora-framework/core/issues/700) and confirmed by the maintainer.
- **Going down:** an entry that loses its owner or fails its bar is marked with a date.

A mark does not change the level, and nothing is removed without a [deprecation](#deprecation). The bar judges moves: what was stable before it carries no record of it.

## Supported versions

This is sized to a project of few maintainers: no response time is promised here.

- **The current stable minor gets bug fixes,** those for security and data loss included. A minor stops getting fixes when the next minor's `.0` is released.
- **After a new major,** the last minor of the one before (the last 27.x, after 28.0.0) gets fixes for security and data loss only, for 3 more months.
- **Prereleases get none,** except an open release candidate, which gets [blocking](#what-blocks-a-release) fixes.

To stay on a supported line, install the newer version. Within a major nothing in the contract breaks; a new major has `### Migration` blocks in the [CHANGELOG](CHANGELOG.md). A security advisory names the lines that got the fix.

The end dates below are those of the CHANGELOG headings, which are written when a release is prepared and can be earlier than its publication.

<!-- versions:start -->

| Line | Latest version | Fixes until |
| ---- | -------------- | ----------- |
| 27.0 | 27.0.0 | — |
| 0.0 | 0.0.13 | 2026-12-01 |

Written from the CHANGELOG when a release is prepared; npm has the versions published since. `—`: no end date is set.

<!-- versions:end -->

### The warning of `check`

`afora check` warns (`unsupported_core_version`) when the installed `@afora/core` is on a line with an end date. It asks no registry: it knows the dates its own `@afora/codegen` was published with. A codegen of your project's own dependencies requires a core of at least its own minor, so most installations are never warned, even long after their line ended. The warning appears:

- on a patch of a line published after the release that ended it, such as a 27.x patch after 28.0.0;
- when the `check` that runs is newer than the project's core allows, such as one started with `npx` or installed globally.

So do not read a quiet `check` as a supported version: the table above, in this file on GitHub, is what says it.

## Supported ranges

- TypeScript >= 5.5. It is tested on 5.5, on the latest 5.x and on 7 with `bun run test:types`, in `bundler` and `nodenext` resolution.
- TypeBox `^1`. A new TypeBox major means a new afora major, which ships with the next year's major.
- Bun >= 1.4.4 and Node >= 22.
- Browsers and Workers must load the core: `src/` imports no `node:crypto`, `Buffer` or Bun-only API at load.

Dropping a version of TypeScript, Bun or Node is breaking, except when that version is no longer supported by its own maintainers.

## Packages built on afora

A provider, an HTTP sink, a stage, a plugin or a service published as `afora-<kind>-<name>` or `@<scope>/afora-<name>` is not ours, but it is written against the contract above. This is what it can count on, and what it owes. [Writing a package](docs/writing-a-package.md) applies it, step by step.

1. **What a package may import.** `@afora/core`, `@afora/core/client`, `@afora/core/adapters` and `@afora/core/testing`: they follow semver, and each export keeps its tier ([API tiers](docs/api-tiers.md)). `@afora/core/experimental` only with a range held to one minor (`~27.1.0`) and a line in the README of the package saying so, since an experimental export may change in any release. Nothing under `dist/`: the `exports` map of `@afora/core` lists the entries above and `./package.json`, so a deep import (`@afora/core/dist/core/...`) is refused by the resolver, and what it would reach is not the API.
2. **How a package depends on the core.** `@afora/core` and `typebox` are `peerDependencies`, never `dependencies`. The brands that tell a blueprint, a record or a provider (`Kind`, `State`, `Meta`, `Demo` in `src/core/symbols/`) are plain `Symbol(...)`, so a second copy of the core does not recognize what the first made, and a package that brings its own copy breaks silently. The range is `^<the lowest 27.x it needs>`, so a package of the 27 cycle never accepts a core of 28. A prerelease satisfies only a range that names a prerelease of the same `YY.minor.patch` (see [Peer ranges](#channels)): to test against one, install it as a development dependency (`@afora/core@next`). To publish a package that needs one, name it in the range: the `@afora/*` packages write `>=27.1.0-beta.2` for their prerelease (`peerRangeOf` in `scripts/release-channel.ts`), which also admits a core of 28, since they are released together with it. A package outside this repository should bound it: `>=27.1.0-beta.3 <28` accepts the prereleases of 27.1.0 from `beta.3` on and every stable 27.x, and not a prerelease of a later minor (`27.2.0-beta.1`) nor a core of 28. Go back to `^27.1.0` once 27.1.0 is out.
3. **What the core promises a package within a major.** The list of [Additive changes](#additive-changes), read from the side of a package. These can reach a package in a minor: a new optional method on an interface it implements (`IRepositoryProvider`), a new optional field in a descriptor, a new issue `code`, a new exception class, a new exception layer. A package handles them: a fallback on `code` and on `layer`, and no exhaustive check of the keys of a descriptor that fails on an unknown optional one. What does not happen in a minor: a new required member of an interface it implements, a key added to a reserved list, a renamed or removed export of the entries above.
4. **What a package must not do.**
   - Declare an exception layer of its own: the set is closed. It declares its exceptions with `exceptionOf` in an existing layer (`ExceptionLayers.Service` for a client of a system outside the application).
   - Use a key of `RESERVED_RECORD_KEYS` or `RESERVED_ENTITY_KEYS` (`@afora/core/adapters`) for a member it adds to a record or an entity. Those lists do not grow, so a key free today stays free.
   - Take a catalog name that is built in: `inMemory` (providers), `select` and `openapi` (stages), `publishEvents` (policies). See [Catalog flags](docs/cli.md#catalogs).
   - Import a Node or Bun API at load if the package says it runs on Workers or in a browser: the rule of [Supported ranges](#supported-ranges), `src/` imports no `node:crypto`, `Buffer` or Bun-only API at load. Look the API up lazily, as `src/std/runtime.ts` does.
5. **How a package checks itself.** It runs the contract kit of its kind in its own tests (`providerContract`, `httpProviderContract`, `propertyContract`, `useCasePluginContract`, `serviceContract`, `formulaContract`), against the lowest core it accepts and against `@afora/core@next`, which publishes the pushes to `dev` that change `src/`, `packages/*/src/` or `package.json`. Two things can fail there. A case of a kit that passed before and fails now, with no new case in the kit, is a regression of the core: report it before the next release. A case added to a kit in a minor (listed in the CHANGELOG) that a package fails is for the package to fix; that is the point of running the kit in CI.
6. **Deprecation reaches packages too.** A deprecated export warns once per process, the CHANGELOG lists it under "Deprecated", and it is removed only in the next year's major, so a package has a full cycle to move.
7. **The `"afora"` field.** The shape of the field in `package.json` is part of the contract of `@afora/codegen` (see [What is the contract](#what-is-the-contract)). A package only adds entries to it.
8. **The ecosystem check.** A package may ask to be listed in `ecosystem.json`: its tests then run against the core that is coming, every week against `dev` and on each release pull request. It needs a public repository on GitHub, a license, and a test command that runs without secrets and without network ([how to add one](CONTRIBUTING.md#listing-a-package-in-the-ecosystem-check)). A regression, a package that passes with the published core and fails with the new one, turns the check of the release pull request red and, in the weekly run, opens an issue here. It blocks the release only once the maintainers require `ecosystem / Ecosystem` on the branch. It is then settled before the release: the core is fixed or, when what the package relied on is [not the contract](#what-is-not-the-contract), the package is told what changed and moves its pinned `ref` or leaves the list. A package whose tests already fail with the published core is reported and blocks nothing.

A provider written against this policy has a `package.json` such as this one (a test parses it and checks the peers, the range and the keywords):

```json
{
	"name": "afora-provider-audit",
	"version": "1.0.0",
	"description": "A repository provider for @afora/core that tells you what was written.",
	"keywords": ["afora", "afora-provider", "repository", "provider"],
	"type": "module",
	"exports": {
		".": {
			"types": "./dist/index.d.ts",
			"import": "./dist/index.js"
		},
		"./package.json": "./package.json"
	},
	"files": ["dist"],
	"peerDependencies": {
		"@afora/core": "^27.1.0",
		"typebox": "^1"
	},
	"devDependencies": {
		"@afora/core": "27.1.0",
		"typebox": "^1.4.7"
	},
	"afora": {
		"providers": [{ "name": "audit", "export": "auditProvider" }]
	}
}
```

The keywords are `afora` and one of the kind (`afora-provider`, `afora-sink`, `afora-stage`, `afora-plugin`, `afora-service`), so a search for `keywords:afora-provider` on npm lists providers. `afora-tool` is reserved for the tools of this repository that use afora without extending it.

## How it is enforced

- `bun run test:api` snapshots the public surface of each entry (exports, signatures and `afora.schema.json`). A change to the snapshot has to be intended and shows up in review.
- `bun run test:types` type-checks the packed package on the supported TypeScript versions.
- `scripts/packages.test.ts` (`bun run test:packages`) parses the example `package.json` of [Packages built on afora](#packages-built-on-afora), checks that every export of `@afora/core/testing` is named in the text of [What is the contract](#what-is-the-contract) and that every package of this repository carries its keywords.
- `bun run test:type-perf` budgets the editor cost and snapshots hovers, completions and diagnostics.
- `CHANGELOG.md` lists every public change under the section of the next release; a breaking one is marked **Breaking.** and has a Migration block (before and after).

## Changelog template

Each release in `CHANGELOG.md` has these sections, in this order, each only when it has entries:

````md
## 27.1.0 — unreleased (draft: dated when it is published)

### Changed

- **Breaking.** What changed, and what to use instead. See Migration below.

### Added

### Deprecated

### Fixed

### Migration

**Short title of the change.** Before:

```ts
// the code that worked in the previous release
```

After:

```ts
// the same code for this release
```

### Contributors

Who wrote the changes of this release, by their GitHub handle.

### Adopt

**Short title of the feature.** What an application probably wrote by hand before it:

```ts
// the code an application wrote itself
```

What replaces it, and what to delete once it is adopted ([the doc](docs/...)):

```ts
// the same with the feature
```
````

Every **Breaking.** entry, of values, types or behavior, has its block under Migration.

Migration says what breaks and what to change; Adopt says what can go. An upgrade that breaks nothing still leaves code an application wrote before afora had the feature, and nothing else in the release tells it that code can be deleted. Adopt has a block for each feature that replaces such code: what an application probably wrote, what replaces it and what to delete, with a link to its doc. A sentence is enough when the code would add nothing. [From a hand-written application to the current core](docs/recipes/from-hand-written.md) gathers these blocks across releases, with how to move without downtime.

## Channels

Each version is published under the npm dist-tag of its channel. Every channel installs by its tag:

| Channel     | Version            | dist-tag       | From                | What it promises                                                                                   |
| ----------- | ------------------ | -------------- | ------------------- | -------------------------------------------------------------------------------------------------- |
| Stable      | `27.1.0`           | `latest`       | `main` or `release/27.1` | The contract of this file.                                                                  |
| RC          | `27.1.0-rc.2`      | `rc`           | `main` or `release/27.1` | The release as it will ship: only fixes land between two candidates.                        |
| Beta        | `27.1.0-beta.1`    | `beta`         | `main`              | The features of the next minor or major, to try out. It may still break from one beta to the next. |
| Next        | `27.1.0-alpha.<n>` | `next`         | every push to `dev` | What is on `dev` right now, published on its own. It may break at any time.                        |
| Maintenance | `27.0.4`           | `release-27.0` | `release/27.0`      | Patches of a line, published while `dev` moves on, while it [gets fixes](#supported-versions). Only fixes.                            |

```bash
npm install @afora/core          # stable (latest)
npm install @afora/core@rc       # the release candidate
npm install @afora/core@beta     # the beta
npm install @afora/core@next     # the Next, from dev
npm install @afora/core@release-27.0   # the newest patch of the 27.0 line
```

- **Order.** In semver, a prerelease comes before its release, and the channels are ordered by how stable they are: `27.1.0-alpha.9 < 27.1.0-beta.1 < 27.1.0-rc.1 < 27.1.0`. A range such as `^27.0.0` never picks a prerelease.
- **The Next.** Its version is the one of `package.json` on `dev` without its prerelease, with the minor raised when that version is already released as stable (`27.0.0` released gives `27.1.0`) or when its line has a release branch (`release/27.0` gives `27.1.0`), then `-alpha.<n>`, where `n` is the number of the run of the workflow. It has no git tag and no GitHub release. A push to `dev` that changes nothing under `src/`, `packages/*/src/` or `package.json` publishes none.
- **Maintenance.** A `release/<YY>.<minor>` branch publishes only stable and rc versions of its line. A patch (`27.0.1` and up) goes to `latest` when it is the newest version, and otherwise to the dist-tag of its line (`release-27.0`; not `v27.0`, which npm reads as a version range and refuses as a tag), so `latest` never moves backwards; its GitHub release is then not marked as the latest. A candidate of a patch (`27.0.1-rc.1`) always goes to `release-27.0`, so `rc` stays on the next release.
- **A line in its own branch.** `27.0.0` and its candidates come from `main`, until the line gets its branch: then `release/27.0` publishes them, a candidate to `rc` (or to `release-27.0` when `rc` already holds a newer one) and `27.0.0` to `latest`. This lets a release candidate close on its own branch while `dev` and `main` move on to the next minor: once `release/27.0` exists, the Next is `27.1.0-alpha.<n>`, `dev` prepares the betas of `27.1.0` for `main`, and nothing of the 27.0 line is prepared on `dev` anymore. See [A release candidate on its own branch](#a-release-candidate-on-its-own-branch).
- **No tag moves backwards.** Before publishing, the release reads the dist-tags on npm and refuses a version behind the one its tag holds (`latest`, `rc`, `beta`, `next` or the tag of a line). A tag that holds a version of another channel, such as a `next` left on an rc, is taken over. When npm cannot be read, the release fails; only a package that is not on npm yet has no tags.
- **Peer ranges.** A prerelease satisfies only a range that names a prerelease of the same `YY.minor.patch`: `@afora/core@27.1.0-rc.1` does not satisfy `>=27.0.0`. So every package of a prerelease needs `@afora/core >=<that version>`. A stable `YY.minor.patch` gets `^<that version>`, which stays within the major, so a package of 27 never accepts a core of 28; `0.0.<n>` gets `>=0.0.<n>`. `bun run release:version` writes the range. Install the packages of one channel together (`npm install @afora/core@rc @afora/hono@rc`).
- **Moving a tag.** A tag that points to the wrong version is moved by hand, package by package: `npm dist-tag add @afora/core@27.1.0 latest`, or removed with `npm dist-tag rm @afora/core beta`.

## Release candidates

A stable major or minor can go through release candidates, and the first stable release, 27.0.0, does. A version such as `27.0.0-rc.1` is published to the `rc` dist-tag and marked as a prerelease on GitHub; `latest` does not move.

1. `27.0.0-rc.1` is published once the blocking issues of the 27.0 milestone are closed.
2. During the rc, only fixes land. No new exports, and no change to the contract, except to fix a blocking issue.
3. Only a [blocking](#what-blocks-a-release) fix makes a new candidate (`27.0.0-rc.2`, and so on). Any other fix is merged into `dev` as usual and ships in the first patch (`27.0.1`), or rides along with the next candidate if a blocking fix makes one.
4. The rc stays open for at least two weeks after the last candidate. A fix that does not block does not restart that time.
5. It ends when no blocking issue is open. Then `27.0.0` is published to `latest`, with the code of the last candidate: it is prepared on the branch that holds that candidate (the version and the dated changelog only), not from `dev` once `dev` holds the next minor: see [A release candidate on its own branch](#a-release-candidate-on-its-own-branch).

### What blocks a release

Finding more issues does not, by itself, keep the rc open. An issue or a finding blocks the stable release only when one of these holds:

- Its fix is a change listed under [Breaking changes](#breaking-changes). After the stable release it would have to wait for the next year's major, so it lands before.
- It is a vulnerability of high or critical severity with no documented mitigation.
- It loses or corrupts data stored through afora.

Anything else does not block: a vulnerability of medium or low severity, a bug with a workaround, a fix of performance or of the docs. It goes to the milestone of the first patch (`27.0.1`) and ships after the stable release. A security fix there follows the same steps as one in a candidate: a `SEC-<n>` test, a draft advisory, published with the patch.

Later majors can use the same flow (`28.0.0-rc.1`).

### A release candidate on its own branch

While the rc of `27.0.0` stays open, the work on `27.1` does not wait. The line moves to its own branch, and `dev` takes the next minor:

| Branch         | Holds                                 | Publishes                                  |
| -------------- | ------------------------------------- | ------------------------------------------ |
| `release/27.0` | the last candidate, then only fixes   | `27.0.0-rc.<n>` to `rc`, `27.0.0` to `latest`, then the patches `27.0.<p>` |
| `dev`          | the features of `27.1`                | `27.1.0-alpha.<n>` to `next` on every push   |
| `main`         | what `dev` prepared for `27.1`          | `27.1.0-beta.<n>` to `beta`, later `27.1.0-rc.<n>` and `27.1.0` |

1. Open the branch from `main` once the last candidate is published and tagged (a push of a candidate that has no tag yet would publish it from the new branch): `git switch -c release/27.0 v27.0.0-rc.<n> && git push -u origin release/27.0`.
2. A blocking fix goes in a pull request against `release/27.0`. A new candidate is prepared on that branch: `prepare --channel rc` gives `27.0.0-rc.<n+1>`, and merging its bump publishes it to `rc`. `prepare --channel stable` gives `27.0.0`, which goes to `latest`. Every fix is carried to `dev` in its own pull request (`git cherry-pick -x`), without its CHANGELOG entry, and after each release of the line its dated section is copied into the CHANGELOG of `dev`, below `## Unreleased`.
3. On `dev`, `prepare --channel beta` gives `27.1.0-beta.1`; the pull request `dev` → `main` publishes it to `beta`. `main` never takes the 27.0 line again: `dev` refuses to prepare a version of a line that has its branch.

## Releasing

Releases are automatic. All the `@afora/*` packages share one version. [CONTRIBUTING.md](CONTRIBUTING.md#releases) has the steps. Where `release.yml` runs `scripts/publishers.ts`, a stable version is published only when each package on npm lists every name of [`scripts/publishers.ts`](scripts/publishers.ts), two people at least ([why](GOVERNANCE.md#continuity)).

`gh workflow run prepare-release.yml -f channel=rc` (or `beta`, `stable`, `patch`) prepares a release up to the pull request that publishes it: see [Prepare a release in one command](CONTRIBUTING.md#prepare-a-release-in-one-command).

1. In a pull request, run `bun run release:version <version>`: it sets the version in `package.json` and in every `packages/*/package.json` (and, for a prerelease, the peer ranges on `@afora/core`), then runs `bun install` to update `bun.lock`. Date the release in `CHANGELOG.md`.
2. Merge it to `main` (or to `release/<YY>.<minor>` for a patch of an older line). `.github/workflows/release.yml` reads the version and refuses one that is not `0.0.<n>` (before 27.0) or `<YY>.<minor>.<patch>` with an optional `-alpha.<n>`, `-beta.<n>` or `-rc.<n>`, with `YY` at 27 or more. If the version has no tag, it runs CI, publishes the packages to npm with provenance under the dist-tag of its [channel](#channels), then creates the `v<version>` tag and the GitHub release.

`main` publishes stable, beta and rc versions; beta and rc are marked as prereleases. A `release/<YY>.<minor>` branch publishes only stable and rc versions of its line, including `<YY>.<minor>.0` and its candidates once the line has moved there. The Next is published from `dev` without a pull request. A stable version behind the `latest` on npm (from `main`), packages at different versions, a peer range on `@afora/core` that does not accept the version, or a version of another line on a release branch fail the release. Running the workflow by hand with `dry-run` prints what it would publish and publishes nothing.

**Reference application.** Once the [memberships example](examples/memberships/README.md#in-a-container) is deployed, each release candidate runs there for 7 days with no regression before the stable release; a new candidate restarts the count. It is not deployed yet, so this step does not apply and does not block a release.

If a release fails halfway, run the workflow again from the Actions tab (`workflow_dispatch`). What is already on npm is skipped.

Publishing uses npm trusted publishing: each package names the workflow `release.yml` and the environment `npm` as its trusted publisher. The workflow publishes through OIDC only, with no token, so a package always goes out with provenance and its trusted publisher gets validated. npm cannot create a package through OIDC, so a new package under `packages/` is added to `DIRS` in `scripts/release-setup.sh` and the script is run once by hand: it publishes the first version from a login and registers the trusted publisher. npm marks that trusted publisher as pending until a publish through OIDC, which has to happen within its validation window (about two days): the next release after the hand-made publish validates it.
