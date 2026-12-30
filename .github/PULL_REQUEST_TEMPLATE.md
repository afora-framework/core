## Context

<!-- The problem or motivation behind this change. -->

## What changed

<!-- A short summary of the changes. -->

## How to test

<!-- Commands or steps to validate, e.g. `bun test src/core/record/record.test.ts`. -->

## Breaking changes

<!-- What breaks and how to migrate, or "None". -->

## Related issue

<!-- e.g. Closes #123 -->

## Checklist

- [ ] Commits follow Conventional Commits
- [ ] `CHANGELOG.md` updated under `## Unreleased`, if the change is public
- [ ] README updated, if behavior changed
- [ ] New public exports go through `src/index.ts`
- [ ] `bun run test:types` run, if public types changed
- [ ] `docs/threat-model.md` updated, if this adds an output, a provider or a stored secret
- [ ] Stable release only: the candidate was deployed to the reference application for 7 days with no regression (starts when the deploy exists; does not block until then)
