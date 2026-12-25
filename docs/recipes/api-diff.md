# Refuse weaker access in CI

A change to `afora.json` can open an operation that was closed: a scope dropped, an `owner` removed, a repository that lost its `scope`. [`afora diff`](../cli.md#afora-diff) lists what changed in the API, and with `--fail-on weaker` the build stops on such a change, and on one that cannot be ranked.

## With a spec

The older spec is the one of the base branch:

```yaml
jobs:
  api:
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0
      - uses: oven-sh/setup-bun@v2
      - run: bun install --frozen-lockfile
      - run: git show "origin/$GITHUB_BASE_REF:afora.json" > "$RUNNER_TEMP/base.json"
      - run: bunx afora diff "$RUNNER_TEMP/base.json" afora.json --fail-on weaker
```

A spec that `extends` another is read with it from the directory of the file, so write the older spec and what it extends in a checkout of the base, such as `git worktree add "$RUNNER_TEMP/base" "origin/$GITHUB_BASE_REF"`, and compare the file there.

## With an application written in code

Write the `describe()` output of each version and compare the two:

```bash
bun -e 'import { App } from "./src/app"; await Bun.write("api.json", JSON.stringify(App.describe()))'
bunx afora diff base-api.json api.json --fail-on weaker
```

`describe()` shows the declarations, not the code: a use case with its own `execute` is named in a note, since a check written in it may have changed.

## When the change is meant

The command reports; it does not know what you intend. To accept a weaker access, say so in the pull request and let that run of the job be overridden, or give that one pull request a label that skips the step. Do not drop `--fail-on`: the next change would pass too.
