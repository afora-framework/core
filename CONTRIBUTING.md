# Contributing to afora

Thanks for helping. This page covers the setup, what a change has to pass, and how a release happens. Questions and ideas go to [Discussions](https://github.com/afora-framework/core/discussions); a security issue goes through [SECURITY.md](SECURITY.md), never a public issue.

## Setup

afora uses [Bun](https://bun.sh) for everything (install, tests, type check, build). The version is pinned in `mise.toml`.

```bash
git clone https://github.com/afora-framework/core.git
cd core
bun run setup
```

`setup` installs the dependencies, with the Husky hooks, and runs the unit tests of `src/`. It needs Bun and no service or account. CI runs the same command on a clean clone, with no cache (the job `Setup on a clean clone`), where it takes about 2 minutes (1m46 on GitHub's `ubuntu-latest` runner). `bun check` runs the type check.

The tests of a package under `packages/` import the built packages, so build them first:

```bash
bun run build:packages
bun test --cwd packages/storage tests/key.test.ts   # one file of one package
```

## A first contribution

Issues labelled [`good first issue`](https://github.com/afora-framework/core/labels/good%20first%20issue) name the file to start from, the test to write first and the command that checks it. Not every front has one open at a time. Work of these kinds is also a place to start:

- **A recipe** with tested code: a page of [docs/recipes/](docs/recipes), and its example under `examples/interop/`.
- **A case in a contract kit**, the tests every implementation of a kind passes (`src/testing/*-contract.ts`, and the kits of the packages).
- **A provider capability**: something a provider could do and its kit does not yet ask.
- **A formula**, or a provider, sink, service or property in a package of its own ([Writing a package](docs/writing-a-package.md)). These commands start one with a passing contract test:

  ```bash
  bun run build:packages
  bun packages/cli/dist/bin.js new package <name> --kind provider   # or sink, service, property, formula
  ```

- **A translation**: the words of the `afora` command line are in `packages/cli/src/i18n.ts`, in English and Portuguese. Open an issue before adding a language, since every new command then has to keep it.

A pull request from outside the maintainers, not a draft and not a bot's, gets a first answer from a maintainer within **7 calendar days**. It is a promise of an answer, not of a merge.

The library ships to Bun **and** Node >= 22 and must load in browsers and Workers, so source under `src/` does not import `node:crypto`, `Buffer` or Bun-only APIs at module load (runtime-specific code lives in `src/std/runtime.ts`). Tests may use Bun APIs freely.

## Where things live

- `src/core/`: the generic machinery (builders, records, entities, repositories, use cases, exceptions, parsing). It never imports from `src/std/`, which `src/core/layers.test.ts` enforces.
- `src/std/`: concrete properties (`Id`, `Email`, `Password`…), `blueprintOf`, `entityOf` and the standard use cases.
- `src/index.ts`, `src/client.ts`, `src/adapters.ts`, `src/experimental.ts`, `src/steps.ts` and `src/testing/index.ts`: the six public entry points (`@afora/core`, `/client`, `/adapters`, `/experimental`, `/steps`, `/testing`; see [docs/api-tiers.md](docs/api-tiers.md)). Anything exported goes through one of them.
- `docs/`: the spec of behavior, one file per concept ([index](docs/README.md)).
- `packages/*`: `@afora/codegen`, `@afora/mcp`, `@afora/hono`, `@afora/fastify`, `@afora/express`, `@afora/elysia`, `@afora/ws`, `@afora/drizzle`, `@afora/dynamodb`, `@afora/otel`, `@afora/mvc`, `@afora/payments`, `@afora/store`, `@afora/mail`, `@afora/storage`, `@afora/sqs`, `@afora/cache`, `@afora/lambda`, `@afora/workers`, `@afora/ai`, `@afora/rag`, `@afora/embed-local`, `@afora/vector-sqlite`, `@afora/content`, `@afora/notifications`, `@afora/cli` and `create-afora`, each with its own build and tests.
- `examples/`, `tests/types-compat`, `tests/type-perf`, `bench/`: interop, type compatibility, editor performance and benchmarks, each with its own scripts.

## Making a change

1. Open an issue first for anything larger than a fix, so the design can be discussed. Read [Scope](docs/scope.md) first: it says what belongs in afora, and the questions an addition answers.
2. Branch from `dev` and open the pull request against `dev`.
3. Keep behavior and docs together: a change in behavior updates the matching `docs/*.md`, and a public change gets an entry under `## Unreleased` in [CHANGELOG.md](CHANGELOG.md).
4. Fill in the [pull request template](.github/PULL_REQUEST_TEMPLATE.md).

Commits follow [Conventional Commits](https://www.conventionalcommits.org) with an optional scope (`feat(repository): …`, `fix(use-case): …`, `docs: …`), checked by commitlint in the `commit-msg` hook. The `pre-commit` hook runs Biome and Knip.

## JSDoc

The JSDoc of an export is what a user reads in the editor, so it is part of the public contract.

- **Every export of the six entry points has JSDoc.** `tests/api-surface/jsdoc.test.ts` fails when one does not, so a new export is documented in the same pull request.
- **Prose first.** Open with a noun phrase that says what the thing is ("A record of `blueprint`: ..."), then how it behaves, in one short paragraph; inline code for names. Read the implementation and the matching `docs/*.md` before writing, and never describe behavior the code does not have. See `recordOf` and `repositoryOf` for the tone.
- **`@example` on the main builders and entry points** (`propertyOf`, `blueprintOf`, `recordOf`, `entityOf`, `eventOf`, `repositoryOf`, `useCaseOf`, `environmentOf`, `exceptionOf`, `guard`, `applicationOf`). An example is a short (about 15 lines), self-contained TypeScript module in a `ts` fence that imports from `"@afora/core"` (or `"@afora/core/adapters"`...), and it agrees with `docs/` and the README. Examples are type-checked against `dist/` by the tests, so a stale one fails the build; a types-only export does not need one.
- **`@throws {@link ExceptionName} when ...`** on a function or constructor that throws on declaration or use (`ReservedRecordKey`, `ReservedBlueprintKey`, `UseCaseAlreadyExecuted`...), one tag per exception, naming the condition. Verify it in the code.
- **`@default value`** on an optional setting that has a default, with the value as the code uses it, instead of "by default" in the prose.
- **`{@link Name}`** where a doc mentions another export, so the editor links to it.
- A change to a doc shows in the hovers, so `bun run test:type-perf` reports it: update its snapshot with `-u` only when the diff is the documentation you wrote.

## Checks

CI runs all of these on every push and pull request; run the ones your change touches before pushing.

```bash
bun run lint            # Biome lint
bun run fmt             # Biome format + fix (tabs, double quotes, organized imports)
bun run knip            # unused files, exports and dependencies
bun test                # unit tests
bun check               # type check
bun run test:api        # snapshot of the public surface and of afora.schema.json
bun run test:types      # the packed package on TypeScript 5.5, latest 5.x and 7
bun run test:type-perf  # editor cost per edit, hovers, completions and errors
bun run test:interop    # Hono, tRPC, TanStack Form and the README quick start
bun run docs:links      # every relative link and anchor in the docs resolves
bun run smoke           # the build, run on plain Node
```

- A change to public types runs `test:types` and `test:type-perf`, not only `bun check`.
- A snapshot (`test:api`, `test:type-perf`) is updated with `-u` only on purpose, and the pull request says why.
- A change to a check in `src/testing/guarantees` runs `bun run docs:guarantees --all`, with Postgres 17 at `AFORA_POSTGRES_URL` and DynamoDB Local at `DYNAMODB_ENDPOINT`, and commits `docs/guarantees.md` and `tests/guarantees/results.json`; without it, `docs:guarantees:check` fails in CI.
- The quick start in `README.md` must stay equal to `examples/interop/quickstart.ts` and `quickstart.afora.json`; `test:interop` checks it.
- Parsing and validation are performance-sensitive, valid and invalid input alike. `bun run bench:guard` (the `bench` job in CI) times `blueprint.safeParse` against Zod 4 `safeParse` on the fourteen cases of `bench/` (seven scenarios, valid and invalid input) and fails when afora is over the limit of a case; it compares a ratio measured in one process, so it does not depend on the machine. A case over its limit is timed twice more before the guard fails, to rule out the noise of a shared runner. Run it when you touch `src/core/parse`, `src/core/property`, `src/core/schema` or the constructor of a record. When it fails, find what the change costs; a limit (`bench/guard.limits.ts`, 1.15x unless stated) is only raised for a cost that is wanted, with the reason next to it, and the pull request says why. `bun run bench` runs every contender on Bun and Node and rewrites `bench/results/latest.json` and `bench/RESULTS.md` (about half an hour; `bun run bench -- --only flat,union` runs some scenarios and writes nothing); run it on an idle machine, when a change moves them; the table and the chart of the Performance section of `README.md` are generated with it (`bun run bench:check` fails when they are edited by hand), and the prose under them is updated by hand. A pull request is also timed against its base and fails when `blueprint.safeParse` takes more than 1.1x its base on a case, or, on Linux, `Entity.safeParse` more than 1.2x (`bun run bench -- --compare <checkout of the base>` runs it locally). A new scenario or library follows [bench/README.md](bench/README.md); the Typia validators are regenerated with `bun run typia` in `bench/`, which needs Go.

## Reviewing a change

A pull request from someone who is not a maintainer is reviewed by a maintainer before it is merged. A maintainer's own pull request is merged by its author after the checks pass. Once the second maintainer is confirmed and set up ([Continuity](GOVERNANCE.md#continuity)), a maintainer's pull request that changes `.github/` or how releases are made is reviewed by the other maintainer first; until then the lead's own changes do not wait for a review.

The reviewer checks that:

- CI is green.
- The docs and the CHANGELOG are updated: a change in behavior updates the matching `docs/*.md`, and a public change has an entry under the section of the next release.
- A snapshot update (`test:api`, `test:type-perf`) is intended and the pull request says why.
- A breaking change is marked **Breaking.** and has a Migration block (before and after), as [VERSIONING.md](VERSIONING.md) asks.
- The bench guard passes, or a raised limit has its reason next to it.

On the pull request, choose "Review changes". Choose "Approve" when the checks above hold, or "Request changes" with what has to change; the author pushes the fix and asks for another look. After the approval, a maintainer merges.

## Becoming an owner

A front of the work, and later the role of maintainer, can be taken by a contributor who has worked in it. [GOVERNANCE.md](GOVERNANCE.md#becoming-an-owner-or-a-maintainer) has the roles, the open fronts and the path.

## Listing a package in the ecosystem check

A package outside this repository is added to `ecosystem.json` by a pull request. `bun run test:ecosystem` checks the shape of the entry; the reviewer checks by hand that

- the repository is public and licensed, and its tests run without secrets;
- `ref` is on a branch or a tag of that repository: GitHub also serves the commits of its forks under its address.

```json
{
	"name": "afora-provider-audit",
	"repository": "https://github.com/owner/repository",
	"ref": "0123456789abcdef0123456789abcdef01234567",
	"test": "bun test"
}
```

`ref` is a full commit, preferred since a tag can be moved, or `refs/tags/<tag>`. Optional: `directory` when the package is a folder of the repository, `uses` for `@afora/*` packages it needs and does not declare, and `control`, the published version to compare with (npm `latest` when absent).

The check installs the package with Bun, once with the control version and once with the packages built here, and runs `test` in a container without network. A failing test is run once more.

| Outcome | What happened | What it does |
| ------- | ------------- | ------------ |
| `pass` | Both runs passed | Nothing |
| `regression` | The control passed and the new core failed, to install or to test | Turns the check red, which blocks a release pull request once the maintainers require `ecosystem / Ecosystem`; the weekly run opens an issue |
| `control-failed` | The pinned `ref` could not be fetched, or it fails with the published core | A warning; blocks nothing |
| `untestable` | It passes with the published core and needs an `@afora/*` package that is not built from this repository: it cannot be tested here | A warning, named in the report; blocks nothing |

A listed project can turn the check red through no fault of the core: a pinned `ref` does not pin what its install fetches, and its test can tell the two cores apart. Any maintainer of this repository may remove an entry, without waiting for the project's answer, when its failure is not shown to be the core's; a release may go on once the entry is removed from the branch being released.

A job with no result (cancelled or timed out) fails the check, as does a problem of the runner itself (Docker, the image, npm).

The runner is `scripts/ecosystem.ts`. `bun scripts/ecosystem.ts selftest` (needs Docker) tries it on `tests/ecosystem/fixture`, and runs on GitHub with the check.

## Releases

Versions follow [VERSIONING.md](VERSIONING.md). A maintainer makes a release, not necessarily the author of the changes; the publish job waits for a reviewer of the `npm` environment ([Continuity](GOVERNANCE.md#continuity)). All the `@afora/*` packages share one version.

### Prepare a release in one command

```bash
gh workflow run prepare-release.yml -f channel=rc        # or beta, stable
gh workflow run prepare-release.yml -f channel=patch -f base=release/27.0
gh workflow run prepare-release.yml -f channel=rc -f base=release/27.0   # or stable, for a line in its own branch
```

`.github/workflows/prepare-release.yml` runs `bun scripts/release-channel.ts prepare` on the base (`dev` by default), which computes the version of the channel and checks it: `rc` gives the next candidate (`27.0.0-rc.1` → `27.0.0-rc.2`, or `<target>-rc.1`, where the target is the version without its prerelease, or the next minor when that one is released), `beta` the same with `-beta.<n>` (refused after an rc of the same version), `stable` strips the prerelease (`27.0.0-rc.3` → `27.0.0`), and `patch`, on `release/<YY>.<minor>` only, raises the patch. `beta` is prepared on `dev` only; `rc` and `stable` on `dev` or on the release branch of their line, where the target never leaves the line (`27.0.0` released gives `27.0.1-rc.1`). Once a line has its release branch, `dev` raises the minor of the target past it and refuses any version of that line. `-f version=<v>` replaces the computed version, with the same checks: the scheme, the rules of the branch that publishes it, never behind `package.json`, a tag or a dist-tag. It then writes the version (as `bun run release:version` does) and turns `## Unreleased` into `## <version> — <date>` in `CHANGELOG.md` and in each `packages/*/CHANGELOG.md` (a changelog without one gets a short section). The workflow commits that as `chore: release <version>` on `chore/release-<version>` and opens the bump pull request against the base, with the CHANGELOG section as its body; it refuses when that branch or an open pull request for it already exists. If the run fails after pushing the branch and before the pull request is opened, it deletes the branch, so a new run can start over. The version of the base must be released already (tagged, or on npm): a version that was bumped but never published is refused, so that no version is skipped, unless `-f version=<v>` is given. A stable version after candidates opens its section with a line that links to the sections of those candidates since the previous stable.

- The checkout keeps no credentials; the App token (or `RELEASE_TOKEN`) is used only to push and to call the API, and the actions are pinned to commit SHAs.
- `auto_merge_bump` (on by default) enables auto-merge on the bump pull request, which merges once CI passes.
- From `dev`, the workflow also opens (or updates) the pull request `dev` → `main`, titled `Release <version>`: merging it publishes to the dist-tag of the channel. That merge stays with a human, unless `auto_merge_release` is checked. Auto-merge on it is enabled only after the bump has landed in `dev`, so `main` is never merged without the version: the job waits for the bump pull request to merge (up to 45 minutes), and stops with an error, the link to it and the failed checks, as soon as a check fails. When it does not merge in time, or `auto_merge_bump` is off, the release pull request is still opened if `dev` is ahead of `main` (it follows `dev` as it moves), without auto-merge.
- On a release branch (a patch, or an rc or stable of a line in its own branch), the bump pull request targets `release/<YY>.<minor>`, and merging it publishes; there is no pull request to `main`.

The same command works locally, on a clean checkout of the base: `BRANCH=<base> bun scripts/release-channel.ts prepare --channel rc [--version <v>] [--date YYYY-MM-DD]` writes the files and prints `version=`, `dist-tag=` and `publish-branch=` (`TAGS`, `DIST_TAGS` and `RELEASE_LINES`, such as `27.0`, replace git and npm for a dry run, as for `detect`).

**One-time setup by the owner of the repository.** Pull requests opened with the default `GITHUB_TOKEN` do not run CI, so the workflow needs its own token:

1. Create a GitHub App (Settings → Developer settings → GitHub Apps → New GitHub App), with no webhook and the repository permissions **Contents: Read and write**, **Pull requests: Read and write** and **Workflows: Read and write** (without it, a pull request `dev` → `main` that changes `.github/workflows` cannot be merged by the App). Install it on this repository only.
2. Add two repository secrets (Settings → Secrets and variables → Actions): `RELEASE_APP_CLIENT_ID`, the Client ID shown on the page of the App (not the App ID), and `RELEASE_APP_PRIVATE_KEY`, a private key generated there (the whole `.pem`). Or, instead of an App, add `RELEASE_TOKEN`: a fine-grained personal access token on this repository with the same three permissions (Contents, Pull requests and Workflows: Read and write). The workflow fails with a clear message when neither is set.
3. Turn on **Allow auto-merge** (Settings → General → Pull Requests).
4. In the rulesets of `dev`, `main` and `release/*` (below), require the status checks of CI (`Lint, Knip and type check`, `Unit tests` and the others of `ci.yml`), so that auto-merge waits for them. Without required checks, auto-merge merges at once; with a required review, it waits for that review too.

### Before each release

[`scripts/publishers.ts`](scripts/publishers.ts) runs in the release and reads who owns each package on npm. What it cannot read is checked by hand, once the second maintainer is set up ([Continuity](GOVERNANCE.md#continuity)): that both maintainers are still in the GitHub organization, are reviewers of the `npm` environment and can publish a security advisory. A new name on npm goes into the list of the script, and gets each package with `npm owner add <user> <package>`.

Read [Built with afora](docs/built-with.md) too: an entry confirmed more than 12 months ago (`bun run test:packages` warns) is confirmed again or moved to its archive, and one whose link no longer answers is removed.

### Record what runs where

Before a release, record [`docs/support.md`](docs/support.md) again: the release pull request reruns it, and fails for a column older than the code. `--all` asks for the S3 and SMTP columns only when their variables are set. With Docker and Node 24.7 or later, and Postgres, MySQL, MariaDB and DynamoDB Local running:

```bash
docker run -d --name afora-minio -p 9000:9000 -e MINIO_ROOT_USER=afora-kit -e MINIO_ROOT_PASSWORD=afora-kit-secret \
  pgsty/minio@sha256:b6bfe7239bfc83fb90d31612d9704d86039dd714f7904b3f1ad68f211e602372 server /data

mailpit=axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721
settings="-e MP_SMTP_TLS_CERT=sans:localhost -e MP_SMTP_TLS_KEY=sans:localhost -e MP_SMTP_AUTH=afora:integration-only -e MP_SMTP_ALLOWED_RECIPIENTS=@example\\.com$"
docker run -d --name afora-mailpit -p 1025:1025 -p 8025:8025 $(echo $settings) -e MP_SMTP_REQUIRE_STARTTLS=true $mailpit
docker run -d --name afora-mailpit-tls -p 1465:1025 -p 8026:8025 $(echo $settings) -e MP_SMTP_REQUIRE_TLS=true $mailpit

export RUNNER_TEMP="$(mktemp -d)" && export GITHUB_ENV="$RUNNER_TEMP/mail.env"
bash scripts/mailpit-ca.sh 1025 starttls MAIL_INTEGRATION_CA
bash scripts/mailpit-ca.sh 1465 tls MAIL_INTEGRATION_TLS_CA
set -a && . "$GITHUB_ENV" && set +a

AFORA_POSTGRES_URL=postgres://postgres:afora@localhost:5432/postgres \
AFORA_MYSQL_URL=mysql://root:afora@127.0.0.1:3306/afora \
AFORA_MARIADB_URL=mysql://root:afora@127.0.0.1:3307/afora \
DYNAMODB_ENDPOINT=http://localhost:8000 \
STORAGE_INTEGRATION=1 AWS_ACCESS_KEY_ID=afora-kit AWS_SECRET_ACCESS_KEY=afora-kit-secret \
MAIL_INTEGRATION=1 MAIL_INTEGRATION_USER=afora MAIL_INTEGRATION_PASS=integration-only \
bun run docs:support --all

docker rm -f afora-minio afora-mailpit afora-mailpit-tls
```

Commit `tests/support/results.json`, `docs/support.md` and `packages/codegen/src/support-data.ts`.

### By hand

The manual way still works:

1. From `dev`, open a release pull request against `main`. In it, run `bun run release:version <version>` (for instance `27.1.0`, `27.1.0-rc.1` or `27.1.0-beta.1`): it sets the version in `package.json` and in every `packages/*/package.json`, writes the peer ranges on `@afora/core` that a prerelease needs, and runs `bun install` to update `bun.lock`. Turn `## Unreleased` into `## <version> — <date>` in `CHANGELOG.md`.
2. Have it reviewed as described above and merge `dev` into `main`.
3. `.github/workflows/release.yml` runs on the push to `main`. It reads the version and fails when it is outside the scheme, when a package is at another version or has a peer range that does not accept it, or when a stable version is behind the `latest` on npm. If the version has no tag yet, it runs CI, publishes every package to npm under the dist-tag of its channel (`latest`, `rc` or `beta`, see [Channels](VERSIONING.md#channels)), then creates the `v<version>` tag and the GitHub release, marked as a prerelease for beta and rc. The benchmark job runs last, for stable and rc versions. A release that npm now serves as `latest` also sets `coreVersion` in afora CMS's `site-values` entry, which rebuilds getafora.com with the new version; it needs the repository secret `CMS_TOKEN` (an afora CMS API token with write access, limited to the `site-values` type, at most 365 days: renew it when the job fails with `401`) and the variable `CMS_API_URL` (the CMS's origin). Without them the job only warns.
4. If a release fails halfway, run the workflow again from the Actions tab (`workflow_dispatch`, on the branch of the release). What is already on npm is skipped. With `dry-run` checked, the run only prints what it would publish.

**After a release is published,** record what it stores, once, so that later versions are held to it: add `tests/stored/recorders/<version>/` from the recorder of the version before, with its pins, run it outside the repository as its header says, commit `tests/stored/fixtures/<version>/`, and add the version to `VERSIONS` in `tests/stored/app/repositories.ts`, which `read.test.ts` iterates (a folder that is not in it fails the test). A recorded fixture is never changed (CI refuses it). 27.1.0 stable is the next one to record.

**The Next** needs no pull request: every push to `dev` that changes `src/`, `packages/*/src/` or `package.json` publishes `<base>-alpha.<run>` to the `next` dist-tag, after CI. The version is written in the run (`bun scripts/release-channel.ts set-version`) and never committed, and it gets no git tag and no GitHub release.

**Maintenance branches.** To patch a stable line that still [gets fixes](VERSIONING.md#supported-versions) while `dev` moves on, open `release/<YY>.<minor>` from the tag of its first release, once: `git switch -c release/27.0 v27.0.0 && git push -u origin release/27.0`. A line can also get its branch before its first release, from the tag of its last candidate, so that the rc closes there while `dev` starts the next minor; [A release candidate on its own branch](VERSIONING.md#a-release-candidate-on-its-own-branch) has the steps. A fix goes in a pull request against that branch, with `bun run release:version 27.0.<patch>`; the merge publishes it to `latest` if it is the newest version, and to the `release-27.0` dist-tag otherwise (its GitHub release is then not marked as the latest). The branch publishes only stable and rc versions of its line: the patches and their candidates `27.0.<patch>-rc.<n>`, which go to `release-27.0` too, and `27.0.0` and its candidates when the rc closes there (to `latest` and `rc`) (`npm install @afora/core@release-27.0`). Backport every fix to `dev` in its own pull request (`git cherry-pick -x <commit>`), so the next minor has it too. When a later `.0` has ended the line (the next minor, or the next major), copy its `## <version> — <date>` heading to the end of the line's `CHANGELOG.md` before preparing a patch, so that the table and `afora check` of that patch have the end date ([Supported versions](VERSIONING.md#supported-versions)).

**Moving a dist-tag by hand.** When a tag points to the wrong version, move it for each package, logged in to npm with 2FA: `npm dist-tag add @afora/<package>@<version> <tag>` (for instance after a release made before the channels, `npm dist-tag add @afora/core@27.0.0-rc.1 rc`), and `npm dist-tag ls @afora/core` to check.

Publishing uses npm trusted publishing (OIDC), with no token, and runs in the GitHub environment `npm`. A push to `main`, `dev` or `release/*` can publish, so the owner of the repository protects all three with a branch ruleset (Settings → Rules → Rulesets): changes only through a pull request with the checks of CI, no force push, no deletion. The rulesets do not require an approval; who reviews what is in [Reviewing a change](#reviewing-a-change). A maintainer who releases needs access to that environment; the owner of the repository grants it in the repository settings, under Environments, where the deployment branches of `npm` are `main`, `dev` and `release/*`. Without access, or from another branch, the publish job waits for or fails on the environment.

A new package under `packages/` is added to `DIRS` in `scripts/release-setup.sh`, and the script is run once by hand (`bash scripts/release-setup.sh`), since npm cannot create a package through OIDC.

The first stable release goes through release candidates; see [Release candidates](VERSIONING.md#release-candidates).

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
