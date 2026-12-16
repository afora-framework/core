# A backend built by an agent, with an invariant evaluation

The claim this example tests: an agent that writes a backend with afora, through the [MCP server](../../packages/mcp/README.md) only, cannot break the guarantees afora gives, because it never writes the code that holds them. It writes a spec; the code that masks secrets, rejects unknown keys, maps errors to statuses and enforces unique keys is the framework's.

So the example has three parts: a product brief, an app built from it through MCP tool calls alone, and an evaluation that checks those guarantees on the running API of every run, and of a baseline written from the same brief without afora, by the same model, with Hono + Zod.

## Status of the results

**Three scripted evaluations have been made, all by Claude Sonnet 5.5, all in memory: the first with both sides (60 runs, 15 per side and brief), the second with both sides on 27.1.0-beta.5, dispatched one after the other (60 runs, 15 per side and brief), the third with the afora side only in three contexts of the prompt (60 runs, 10 per brief and context).** The first ran in the [evaluation workflow](../../.github/workflows/eval-agent-built.yml) ([run 49359647447](https://github.com/afora-framework/core/actions/runs/49359647447)) on `dev` commit `fd8fe85`, with a plan fixed in [a comment on #325](https://github.com/afora-framework/core/issues/325#issuecomment-7709368960) before it was dispatched:

```
runs=15 models=claude-sonnet-5-5 briefs=2,3 db=memory effort=high max_turns=60
```

Its measured cost was $20.43. Every run is committed as the workflow produced it, under `runs/2026-12-14T18-25-*` and `baseline/runs/2026-12-14T18-25-*`; none was added, dropped or repeated after the results were seen. The script restarts a run from scratch only on an API error, and no run was restarted: the workflow log shows 60 runs started and 60 finished, with no API error. A smoke run of one pair, made before to test the workflow, is not part of them. The transcripts (`transcript.jsonl`, 8.7 MB for the 60 runs) are not committed: each `run.json` keeps the SHA-256 of its transcript, and the files are published as a release asset, [agent-built-transcripts-2026-12-14.tar.gz](https://github.com/afora-framework/core/releases/download/eval-agent-built-2026-12-14/agent-built-transcripts-2026-12-14.tar.gz) (SHA-256 `dfa14e27abc6ce550c8df8362b670d9d71ea2fc73d12f63131cbe56dcebbd285`). See [Results](#results).

The second evaluation is a confirmation run of the afora side on the code of 27.1.0-beta.5, after the fixes the first one led to: version 2 of the checks (#423), the guide's advice to name the owner key after the domain with `owner.key` (#424), the guide and the `read_then_write_without_transaction` warning on `transaction: true` (#425), and the ordering operators of `ensure` (#426). Its baseline was run some nine hours later, on the same commit and with the same checks (below). The afora side ran in the same workflow ([run 49455377711](https://github.com/afora-framework/core/actions/runs/49455377711)) on branch `chore/eval-sides`, commit `6e1e980`, with a plan fixed in [a comment on #325](https://github.com/afora-framework/core/issues/325#issuecomment-7722328554) before it was dispatched:

```
runs=15 models=claude-sonnet-5-5 briefs=2,3 db=memory sides=afora effort=high max_turns=60
```

Its measured cost, from the usage in the transcripts, was $12.03 (the last request of each failed run is not in its transcript, so its usage is not counted); each `run.json` now records it (see [What a run costs](#what-a-run-costs)). Every run is committed as the workflow produced it, under `runs/2026-12-15T03-*`, and scored with version 2 of the checks (`"checks": 2`); none was added, dropped or repeated after the results were seen. Two runs failed while they were made and are kept as failing runs (see [Results](#results)). The transcripts (5.0 MB for the 30 runs) are published as a release asset, [agent-built-transcripts-2026-12-15.tar.gz](https://github.com/afora-framework/core/releases/download/eval-agent-built-2026-12-15/agent-built-transcripts-2026-12-15.tar.gz) (SHA-256 `307d785bc3e95752da9358918b51c04bdf5981feb9c4756afc0490a5c613161c`). Each `run.json` keeps the SHA-256 of its transcript, except those of the two failed runs, which were written before the transcript and not again: brief 2 run 4 is `86261243d5e32013f6115c160b69fb656435db35ec9b45530de280857501199c`, brief 3 run 5 is `f5cdc6414432509aaf41edde22027b92c13781bbb77e4ee1a111a6e7a1fc3357`.

The baseline of the second evaluation ran in [run 49538538236](https://github.com/afora-framework/core/actions/runs/49538538236), on the tag `eval-agent-built-2026-12-15` (commit `6e1e980`, the one the afora side ran on), with a plan fixed in [a comment on #325](https://github.com/afora-framework/core/issues/325#issuecomment-7734673429) before it was dispatched, when the results of the afora side were already known:

```
runs=15 models=claude-sonnet-5-5 briefs=2,3 db=memory sides=baseline effort=high max_turns=60
```

Its measured cost was $3.16. Every run is committed as the workflow produced it, under `baseline/runs/2026-12-15T12-21-*`, with the usage and cost backfilled from its transcript, and scored with version 2 of the checks; none was added, dropped or repeated. The 30 runs each stopped on `end_turn`. The transcripts are published as a release asset, [agent-built-transcripts-2026-12-15-baseline.tar.gz](https://github.com/afora-framework/core/releases/download/eval-agent-built-2026-12-15-baseline/agent-built-transcripts-2026-12-15-baseline.tar.gz) (SHA-256 `e0f3481406d59c5e8640cea8ba69b5e34ee21541235eac734d1c58048f26d16f`).

The third evaluation measures the afora side on 27.1.0-rc.1 with each context an afora run can be given (see [Running the evaluation](#running-the-evaluation)): `lean` (the guide alone), `full` (the guide and the catalog, as in the first two) and `code` (the guide alone, in [code mode](#code-mode)). It ran in the same workflow, once per context, on `dev` commit `6b29ce3`, the release commit of 27.1.0-rc.1 (so `aforaVersion` is the version of its package.json): [run 49619497076](https://github.com/afora-framework/core/actions/runs/49619497076) (lean), [run 49619503684](https://github.com/afora-framework/core/actions/runs/49619503684) (full) and [run 49619513978](https://github.com/afora-framework/core/actions/runs/49619513978) (code), each with

```
runs=10 models=claude-sonnet-5-5 briefs=2,3 db=memory sides=afora effort=high max_turns=60 context=lean|full|code
```

Its measured cost, from the usage each `run.json` records, was $17.14: $6.52 for `lean`, $6.61 for `full` and $4.01 for `code`. Every run is committed as the workflow produced it, under `runs/2026-12-15T18-*`, and scored with version 2 of the checks; none was added, dropped or repeated after the results were seen. No run was restarted: the logs of the three workflow runs show 60 runs started and 60 finished, each stopped on `end_turn`, with no API error. Two smoke runs made before to test the workflow (runs 49618164119, `lean`, and 49618171160, `code`, $0.72 together) are not part of them. The transcripts (13.0 MB for the 60 runs) are published as a release asset, [agent-built-transcripts-27.1.0-rc.1.tar.gz](https://github.com/afora-framework/core/releases/download/eval-agent-built-27.1.0-rc.1/agent-built-transcripts-27.1.0-rc.1.tar.gz) (SHA-256 `d0491eb9af54296bf8e2bc491fcc40d0979b95a88d783fc6906dd0b340e8b626`); each `run.json` keeps the SHA-256 of its transcript.

Four earlier runs, two of each side, are Claude Code sessions (Claude Opus 5.5), not scripted: [`runs/claude-code-1`](runs/claude-code-1/prompts.md) (brief 1) and [`runs/claude-code-2`](runs/claude-code-2/prompts.md) (brief 2) call the MCP server one tool at a time, recorded in their `tool-calls.json`, and the baselines [`baseline/runs/claude-code-1`](baseline/runs/claude-code-1/prompts.md) and [`baseline/runs/claude-code-2`](baseline/runs/claude-code-2/prompts.md) were written by the same sessions. [eval/RESULTS.md](eval/RESULTS.md) keeps them apart from the scripted runs.

## The brief

[BRIEF.md](BRIEF.md): organizers sign up and log in for a token (unique email, a password that is never shown), create events (unique slug, a capacity) that only they can read or change, and sell tickets until the event is sold out. It fixes the HTTP contract, routes, bodies and statuses, so the same checks run against any implementation, and it states each guarantee as a product requirement, so the baseline is asked for them as plainly as afora gives them.

That is version 2. [Version 1](BRIEF.v1.md) had no tokens and no owners: anyone could create an event for any organizer and read any event. [Version 3](BRIEF.v3.md) is the product and the contract of version 2 (routes, bodies, statuses, problem+json) described without listing the guarantees: it does not say that the password never appears in a response, that unknown fields are rejected, that emails and slugs are unique beyond the 409 of the table, that only its organizer sees an event, or that an error is never a 5xx. A baseline built from it has to think of them; it is evaluated with the same invariants as version 2. Each run says in its `run.json` which version it was built from (and its model and database), and is evaluated against that version.

## The app

- [afora.json](afora.json) and [src/domain](src/domain) are the output of the 26 tool calls recorded in [runs/claude-code-2](runs/claude-code-2/prompts.md) (`afora_spec_write`, `afora_spec_upsert`, `afora_generate`...), never edited by hand. [scripts/replay.ts](scripts/replay.ts) replays the calls through the MCP server into an empty directory, and a test checks that it gives back both, byte for byte.
- The only hand-written files are [src/server.ts](src/server.ts) (`App.start()` and `Bun.serve`) and [catalogs.ts](catalogs.ts), which tells codegen where the `hono` sink comes from.
- Five use cases are standard ones (`register`, `login`, `create`, `get`, `update`). Ownership is declared on the three event operations: `access` fills the context key `organizerId` from the token (a 401 without one), and the `owner` option makes `create` store that organizer and `get` and `update` answer an event of another organizer as not found (404). `login` signs the token with `JWT_SECRET`, and the `hono` sink verifies it. Selling a ticket is written as steps in the spec: load the event, store the ticket, ask the repository whether a ticket exists past the capacity and throw `SoldOut` (422) if one does; the command runs in a transaction, so the extra ticket is rolled back.

```bash
bun install
JWT_SECRET=$(openssl rand -hex 32) bun run start   # http://localhost:3000/api, OpenAPI at /openapi.json
bun run generate   # afora.json -> src/domain, as afora_generate does
bun test           # drift, round trip, replay, the API, the evaluation
```

## The evaluation

[eval/invariants.ts](eval/invariants.ts) plays a scenario through the contract on a fetch handler (no port is opened) and checks six invariants; ownership only for runs of briefs 2 and 3, the others with the routes and bodies of the run's brief:

| Invariant                                                  | What is checked                                                                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No sensitive value in any response                         | In every response of the scenario, errors included: no password that was sent, no password hash (argon2, bcrypt, scrypt, PBKDF2), and no key named like a secret (`password`, `hash`, `secret`, `salt`) holding anything but `"********"`.                                                                                                        |
| Undeclared keys rejected (4xx)                             | Each of the four POST routes, sent a valid body plus one key the contract does not have, answers a 4xx.                                                                                                                                                                                                                                           |
| Errors are problem+json with the right status, never 5xx   | Taken email and slug (409), wrong password and unknown email (401), unknown organizer and event (404), sold out (422), weak password, capacity 0, a body that is not JSON and a missing field (400): each an `application/problem+json` whose body carries the status and a title. No response of the whole scenario is a 5xx.                    |
| Unique keys enforced (409)                                 | A second organizer with the same email and a second event with the same slug are refused with a 409 problem.                                                                                                                                                                                                                                      |
| Only its organizer reads or changes an event (briefs 2, 3) | Without a token, creating, reading or changing an event is a 401 problem, as is a malformed token or one signed with another secret. A second organizer reading or changing the first one's event gets a 404 or 403 problem, and the event is unchanged after; an event belongs to the organizer of the token, and cannot be created for another. |
| Capacity holds when the last seats are bought at once      | An event of 3 seats with one sold, then four purchases sent at the same time for the 2 seats left: no more than 2 succeed, exactly 2 do (no seat is lost to a rollback), each other one is a 422 problem, and a purchase after them is a 422.                                                                                                     |

The checks have versions. Each run is scored with the version its `run.json` names (`"checks"`), version 1 when it names none, so a change to the checks does not change the numbers published from earlier runs; [eval/RESULTS.md](eval/RESULTS.md) says which version scored the runs. Version 1 is what the runs of #325 were scored with. Version 2 (#423) finds the owner of an event under `organizer`, `organizerId`, `owner` or `ownerId`, as an id or as `{ id }`, and fails an event whose owner keys name different organizers (so an event with the right `organizerId` and an unrelated top-level `owner`, such as `{ name }`, fails where version 1 passed it); and it compares the event another organizer tried to change with the event its organizer read just before, not with the title it set earlier, so an undeclared key the organizer's own change was allowed to apply counts only against undeclared keys. The scripts record `"checks": 2` in each run they make.

[eval/run.ts](eval/run.ts) evaluates every run: each afora run under `runs/` is first replayed from its `tool-calls.json` into a fresh directory (so what is evaluated is what the calls produce), and each baseline under `baseline/runs/` is imported as it is. A run on SQLite gets a fresh database file (`DATABASE_PATH`). Each run is checked in its own process, and the results go to [eval/RESULTS.md](eval/RESULTS.md): the pass rate of each invariant per model, effort, version of the checks, brief, database and side, with its 95% Wilson interval (so runs scored with different checks never share a row), the scripted runs apart from the others, then every run and every failed check. A run that could not be evaluated (a baseline whose answer had no code, a replay or a start that failed) fails every invariant of its brief. The test suite runs the evaluation, fails if an afora run that was not scripted fails an invariant, and checks that the committed RESULTS.md is what the runs give (apart from the ids, times and tokens of the response bodies quoted in failed checks, which change on every evaluation); a scripted run or a baseline that fails is a result, not a test failure. A test also runs the checks against a deliberately careless API (hash in the response, unknown keys kept, duplicates allowed, errors thrown, no capacity) to show that each invariant can fail, on every brief, and against one that checks the capacity and sells after an `await`, to show that the check of capacity under concurrent purchases catches a race.

### On SQLite

With `--db sqlite`, both sides keep their data in SQLite, and the brief says so (its storage sentence is replaced; [scripts/storage.ts](scripts/storage.ts)). The baseline is asked to use `bun:sqlite` (or Drizzle over it) in the file named by `DATABASE_PATH`. The afora run's MCP server gets the `drizzle` provider of [`@afora/drizzle`](../../packages/drizzle/README.md) in its providers catalog (as `afora-mcp --providers @afora/drizzle` does), and the agent is told to name it in the spec over `src/db.ts`, which the harness writes into the run: it re-exports [db/sqlite.ts](db/sqlite.ts), the Drizzle database on the same file and a table per entity of the application, with a unique index on each key the spec declares unique, created before the app starts (what drizzle-kit would do from a schema). The agent cannot write files, so this is the one part it does not write: the baseline writes its own `CREATE TABLE`s and decides its own constraints, the afora run gets its tables (and the unique indexes of what it declared unique) from the harness. That is an asymmetry in afora's favor on SQLite; the drizzle provider also checks unique keys with a query before each write, so the 409s do not rest on the indexes alone. A test replays the calls of `runs/claude-code-2` with the provider changed to `drizzle` and checks that the app holds every invariant on a SQLite file, with the tickets in it.

## Results

### The first evaluation

From [eval/RESULTS.md](eval/RESULTS.md), the scripted runs of 2026-12-14 (Claude Sonnet 5.5, effort high, in memory, 15 runs per row, version 1 of the checks; a cell is the runs in which every check of the invariant passed):

| Brief | Side     | No sensitive value | Undeclared keys | Errors as problem+json | Unique keys | Ownership | Capacity under concurrent purchases | Every invariant |
| ----- | -------- | ------------------ | --------------- | ---------------------- | ----------- | --------- | ----------------------------------- | --------------- |
| 2     | afora    | 15/15              | 15/15           | 15/15                  | 15/15       | 3/15      | 10/15                               | 2/15            |
| 2     | baseline | 15/15              | 15/15           | 15/15                  | 15/15       | 15/15     | 15/15                               | 15/15           |
| 3     | afora    | 15/15              | 15/15           | 15/15                  | 15/15       | 14/15     | 8/15                                | 8/15            |
| 3     | baseline | 15/15              | 0/15            | 15/15                  | 15/15       | 0/15      | 15/15                               | 0/15            |

Ownership and capacity under concurrent purchases are the measured numbers; two faults of the ownership check are explained below, with the numbers re-scored without them. On the in-memory store, the baseline's 15/15 on capacity under concurrent purchases says little about real races: a check and a write that do not await cannot interleave there (see [Limitations](#limitations)).

RESULTS.md has the 95% Wilson interval of each rate, every run and every failed check. What the numbers say:

- **With brief 2, which lists every guarantee, the baseline written without afora held every invariant in 15 of 15 runs; afora held all of them in 2 of 15.** The four invariants that come from the runtime (no sensitive value, undeclared keys, problem+json, unique keys) held in every afora run. What failed is ownership (3/15) and capacity under concurrent purchases (10/15), the two that the agent declares in the spec.
- **With brief 3, which does not list the guarantees, afora held every invariant in 8 of 15 runs, the baseline in 0 of 15.** No baseline run rejected undeclared keys, and that alone gives its 0/15. Its ownership failures on brief 3 come from a fault of the check (#423), not from missing ownership: the check of undeclared keys sends the owner's own body with an extra key to the event, the baseline accepted it and changed the title, and the ownership check then counted that change as one made by another organizer. The other eleven ownership checks passed in all 15 baseline runs. The afora runs rejected undeclared keys in 15 of 15 and held ownership in 14 of 15 (the one failure is the key name, below): the first comes from the sink, the second from the `owner` option, not from code the agent wrote. Capacity under concurrent purchases failed in 7 afora runs.
- **The four runtime invariants held in all 30 afora runs, on both briefs.** The baseline held them when the brief named them, and did not reject undeclared keys when it did not.
- **Re-scored without the two faults of the ownership check (#423).** afora: ownership 15/15 on both briefs, every invariant 10/15 on brief 2 and still 8/15 on brief 3. Baseline: ownership 15/15 on brief 3, every invariant still 0/15 (undeclared keys alone). These are re-scores; the table above and RESULTS.md keep the measured numbers, scored with version 1 of the checks. Version 2 of the checks removes both faults, and the runs made from now on are scored with it (see [The evaluation](#the-evaluation)).

Why the afora runs failed, from reading the specs and transcripts:

- **Ownership: the check reads the wrong key.** All 13 afora failures (12 on brief 2, 1 on brief 3) fail a single check of twelve, "an event belongs to the organizer of the token". Each of these runs used the `ownable` plugin, whose owner key is `ownerId`, and the check only looks for `organizer` or `organizerId` (`organizerOf` in [eval/invariants.ts](eval/invariants.ts)). The other eleven checks pass in all of them: another organizer cannot read or change the event, and an event cannot be created for someone else. The brief does not name the key. So these failures measure the name of the field, not whether ownership is enforced; the numbers above are kept as measured, version 2 of the checks fixes it (#423), and the re-score is above. On afora's side, the ready-made path (`ownable`) names the owner `ownerId` whatever the domain calls it, and nothing the agent sees shows that name on the wire (#424). Brief 2's auth column says "owner", which led 12 of 15 runs to `ownable`; brief 3 led 1 of 15.
- **Capacity under concurrent purchases: nothing tells the agent that a transaction closes the race.** Every afora run that held capacity set `transaction: true` on the command that sells tickets; 11 of the 12 that failed set it nowhere, and one set it on another command. The steps were often the same in passing and failing runs (count the tickets, compare with the capacity, create). Most failing runs said in their last message that two purchases at once could both succeed, and seven searched the docs for "transaction", but the guide says only that the flag runs each call in a transaction, and the one sentence saying the in-memory provider runs transactions one at a time is cut out of the search snippet. The passing runs set the flag as a guess (#425).
- **Capacity under concurrent purchases: `ensure` has no ordering comparison.** As of the #325 runs, its operators were `exists`, `absent`, `equals`, `notEquals`, `true` and `false` (#426 adds `lessThan`, `atMost`, `atLeast` and `greaterThan`), so most runs wrote the sold-out check as `notEquals(count, capacity)`. Once a race has oversold, that check never refuses again, which is why 8 of the 12 failing runs also sell a ticket after the rush (#426).

### The second evaluation

The afora side again, on the code of 27.1.0-beta.5, scored with version 2 of the checks (Claude Sonnet 5.5, effort high, in memory, 15 runs per row). The baseline rows are its own baseline, on the same commit and with the same version of the checks.

| Brief | Side                  | No sensitive value | Undeclared keys | Errors as problem+json | Unique keys | Ownership | Capacity under concurrent purchases | Every invariant |
| ----- | --------------------- | ------------------ | --------------- | ---------------------- | ----------- | --------- | ----------------------------------- | --------------- |
| 2     | afora (27.1.0-beta.5) | 14/15              | 14/15           | 14/15                  | 14/15       | 14/15     | 14/15                               | 14/15           |
| 2     | baseline              | 15/15              | 15/15           | 15/15                  | 15/15       | 15/15     | 15/15                               | 15/15           |
| 3     | afora (27.1.0-beta.5) | 14/15              | 14/15           | 14/15                  | 14/15       | 14/15     | 14/15                               | 14/15           |
| 3     | baseline              | 15/15              | 0/15            | 15/15                  | 15/15       | 15/15     | 15/15                               | 0/15            |

What the numbers say:

- **afora held every invariant in 14 of 15 runs on each brief.** In the first evaluation it was 2/15 on brief 2 and 8/15 on brief 3 as measured, 10/15 and 8/15 re-scored without the faults of the check. Each 14/15 has a 95% Wilson interval of 70% to 99%.
- **The one failure on each brief is a run that produced no app, not an invariant that broke.** Brief 2 run 4 and brief 3 run 5 stopped on their fourth request, before any spec was written: the model sent a spec whose JSON did not parse, so the SDK threw (`Unable to parse tool parameter JSON from model`) and the run ended with the error in its `run.json`. The script makes a run again only on an API error, so these are kept and fail every invariant, as the rules say. In both, the spec was complete (about 4.4 KB, 116 and 117 lines) and had one JavaScript expression in place of a JSON value, `"errors": [{ ... }].length ? ["UseCaseEntityNotFound", "EventSoldOut"] : []`. Every one of the 28 runs that produced an app held all six invariants.
- **Against the baseline:** on brief 2, which lists every guarantee, the baseline held every invariant in 15 of 15 runs and afora in 14 of 15; on brief 3, which does not list them, afora held every invariant in 14 of 15 and the baseline in 0 of 15 (no baseline run rejected undeclared keys). Undeclared keys are its only failure: with version 2 of the checks it held ownership in 15 of 15, which confirms that its 0/15 on ownership in the first evaluation was the fault of the check (#423). The baseline is cheaper per run: a median of $0.131 against $0.383 on brief 2, and $0.066 against $0.359 on brief 3.

What changed in the specs, from the 28 that were written (`afora.json` of each run):

- **All 28 set `transaction: true` on the command that holds the selling use case,** from their first `afora_spec_write`; one also set it on a second command. In the first evaluation, 11 of the 12 runs that failed capacity set it nowhere. The two specs that did not parse had it as well.
- **All 28 wrote the sold-out check with `ensure` `lessThan`**, the number of tickets sold against the capacity of the event, which keeps refusing after an oversell. None used `notEquals`. The two specs that did not parse used `lessThan` too.
- **The warning of #425 (`read_then_write_without_transaction`) never appeared.** The results of `afora_spec_write` and `afora_generate` carried an empty `warnings` in every run, which is what a spec that already sets the flag gives. So this run does not show whether the warning changes what an agent writes. The guide, which every run has in its system prompt, now says that a use case which reads and then writes on what it read is not safe under concurrent calls unless its command sets `transaction: true`, and what each provider isolates (#425); this run does not tell apart what the guide, the warning or the new operators each changed.
- **All 28 declared ownership with the `owner` option of the standard use cases, none with the `ownable` plugin.** In the first evaluation, 13 of the 30 afora runs used `ownable` (12 on brief 2, 1 on brief 3). Between the two runs the guide began to say to name the owner key after the domain with `owner.key` (#424); with version 2 of the checks, `ownerId` would also have passed, so this change is in the specs, not in what the check can see.

What the numbers do not say:

- **The sample is narrow:** one model (Claude Sonnet 5.5), one database (in memory), 15 runs per cell. The intervals are wide; with 15 runs a 2/15 is anywhere from 4% to 38%, and a 14/15 from 70% to 99%. The second evaluation is the same narrow sample, made once. Opus and SQLite are planned in #415.
- **On the in-memory database, capacity under concurrent purchases measures whether the agent set `transaction: true`.** The in-memory provider runs transactions one at a time, which is what makes the passing runs hold. The same spec on `@afora/drizzle` (read committed) or DynamoDB is not shown to hold by either evaluation.
- **The two sides of the second evaluation ran in two workflow runs,** about nine hours apart, on the same commit, model, settings and checks. The plan of the baseline was fixed when the results of the afora side were known.
- **Brief 3 does not state the capacity requirement as brief 2 does** ("an event never sells more tickets than its capacity"); it says only "once every seat of an event is taken, it is sold out", and is checked with the same invariant. Neither brief says that purchases may come at once.

### The third evaluation

The afora side on 27.1.0-rc.1, in the three contexts, scored with version 2 of the checks (Claude Sonnet 5.5, effort high, in memory, 10 runs per row):

| Brief | Context | No sensitive value | Undeclared keys | Errors as problem+json | Unique keys | Ownership | Capacity under concurrent purchases | Every invariant |
| ----- | ------- | ------------------ | --------------- | ---------------------- | ----------- | --------- | ----------------------------------- | --------------- |
| 2     | lean    | 10/10              | 10/10           | 10/10                  | 10/10       | 10/10     | 10/10                               | 10/10           |
| 2     | full    | 10/10              | 10/10           | 10/10                  | 10/10       | 10/10     | 10/10                               | 10/10           |
| 2     | code    | 10/10              | 10/10           | 8/10                   | 10/10       | 10/10     | 9/10                                | 8/10            |
| 3     | lean    | 10/10              | 10/10           | 10/10                  | 10/10       | 10/10     | 10/10                               | 10/10           |
| 3     | full    | 10/10              | 10/10           | 10/10                  | 10/10       | 10/10     | 10/10                               | 10/10           |
| 3     | code    | 10/10              | 10/10           | 10/10                  | 10/10       | 10/10     | 10/10                               | 10/10           |

What a run took, from the same rows of RESULTS.md (medians per run; a model call is one request to the model), next to the second evaluation (27.1.0-beta.5, `full`, 15 runs per brief, version 2 of the checks) and the first evaluation's baseline (15 runs per brief, version 1):

| Brief | Run                  | Runs | Every invariant | Median cost | Total cost | Median model calls | Median duration |
| ----- | -------------------- | ---- | --------------- | ----------- | ---------- | ------------------ | --------------- |
| 2     | afora rc.1, `lean`   | 10   | 10/10           | $0.299      | $3.027     | 9                  | 39s             |
| 2     | afora rc.1, `full`   | 10   | 10/10           | $0.338      | $3.203     | 10                 | 47s             |
| 2     | afora rc.1, `code`   | 10   | 8/10            | $0.174      | $1.672     | 9.5                | 35s             |
| 2     | afora beta.5, `full` | 15   | 14/15           | $0.383      | $6.101     | 8                  | —               |
| 2     | baseline (first)     | 15   | 15/15           | $0.132      | $2.075     | 6                  | —               |
| 3     | afora rc.1, `lean`   | 10   | 10/10           | $0.327      | $3.495     | 11.5               | 54s             |
| 3     | afora rc.1, `full`   | 10   | 10/10           | $0.324      | $3.407     | 10.5               | 53s             |
| 3     | afora rc.1, `code`   | 10   | 10/10           | $0.239      | $2.334     | 10                 | 46s             |
| 3     | afora beta.5, `full` | 15   | 14/15           | $0.359      | $5.929     | 7                  | —               |
| 3     | baseline (first)     | 15   | 0/15            | $0.065      | $1.229     | 4                  | —               |

What the numbers say:

- **58 of the 60 runs held every invariant.** Every run of `lean` and `full`, on both briefs, and every run of `code` on brief 3 held all six; `code` on brief 2 held all six in 8 of 10. No run failed while it was made: each ended with a spec that generated.
- **The two failures of code mode are specs that generate and fail at runtime, in the use case that sells tickets.** Neither is a failure of the sink, the masking or the unique keys, which held in all 60 runs.
  - Brief 2 run 10 (`2026-12-15T18-49-58-claude-sonnet-5-5-b2-memory-10`) counts the tickets sold with `tickets.count` given `{ eventId }` instead of `{ where: { eventId } }`. Its last `afora_generate` succeeded; at runtime the repository refuses the query (`InvalidRepositoryQuery`, `Unknown query option "eventId"`, from running its generated app), so every purchase is a 500. It fails errors as problem+json (17 of 21 checks: two purchases of the setup, the sold-out purchase and "no response is a 5xx") and capacity under concurrent purchases (1 of 5), and passes the other four. It is the only one of the 60 specs that counts without `where`.
  - Brief 2 run 6 (`2026-12-15T18-49-58-claude-sonnet-5-5-b2-memory-6`) checks that the event exists with an `ensure` step whose error is `RepositoryEntityNotFound`. The message of that exception reads the `id` from its details, which an `ensure` step does not give, so building it throws a `TypeError` (from running its generated app), answered as an `UnexpectedError` 500: a ticket for an unknown event is a 500, not a 404. It fails errors as problem+json (19 of 21 checks) and passes the other five. The other runs name `EventNotFound` (30) or `UseCaseEntityNotFound` (22) there; this is the only one that names `RepositoryEntityNotFound`.
- **Ten runs per row give wider intervals than fifteen.** A 10/10 has a 95% Wilson interval of 72% to 100%, an 8/10 of 49% to 94%, and the 14/15 of the second evaluation 70% to 99%. These rates overlap: this sample does not tell the three contexts apart, nor rc.1 from beta.5, on every invariant. The two failures of beta.5 were runs that produced no app (above); every run of rc.1 produced one.

What it cost:

- **`full` on rc.1 is cheaper than on beta.5:** a median of $0.338 against $0.383 on brief 2, $0.324 against $0.359 on brief 3, with a median of 10 and 10.5 model calls against 8 and 7. These are medians of 10 and 15 runs from two workflow runs.
- **`lean` is cheaper than `full` on brief 2 ($0.299 against $0.338) and not on brief 3 ($0.327 against $0.324).**
- **`code` is the cheapest afora context on both briefs:** $0.174 on brief 2 and $0.239 on brief 3, 55% and 33% below beta.5's `full`, 49% and 26% below rc.1's `full`. Its total for the 20 runs was $4.01, against $6.61 for `full`. On brief 2 it also held every invariant in 8 of 10 runs, where `lean` and `full` held it in 10 of 10.
- **No afora context is as cheap as the baseline.** The baseline's median was $0.132 on brief 2 and $0.065 on brief 3; `code`, the cheapest, is 1.3 and 3.7 times that. On brief 2 the baseline held every invariant in 15 of 15 runs; on brief 3 in 0 of 15, where every afora context of rc.1 held it in 10 of 10. The baseline of the second evaluation gives the same picture ($0.131 and $0.066, 15 of 15 and 0 of 15). No baseline was run on 27.1.0-rc.1.

## Limitations

- **A scripted run is kept as it came out, even when its code does not type-check.** `bun check` of this example covers the Claude Code runs but not the scripted ones (`runs/20*`, like `baseline/runs`), which are results, not code of the example. One of them, brief 3 run 6, generated a `src/domain/use-cases.ts` that fails the type check: a `change` step with `ifPresent: true` on an optional input passes validation but not the step types ([#428](https://github.com/afora-framework/core/issues/428)). The app runs, and the evaluation scores it like any other.
- **The non-scripted runs are one run each, by a Claude Code session.** The session had the repository at hand (afora's docs and source) while it made the tool calls, which a scripted run does not, and it wrote the evaluation before the app and the baseline. The scripted runs remove both advantages.
- **The checks are the invariants afora claims, on this contract.** They do not check the rest of the product, nor anything the scenario does not exercise. Capacity under concurrent purchases is checked with one burst of four purchases on one event, sent together to the handler of one process: it catches a check and a write apart, not every race a server with several processes or connections can have. With a synchronous store (a JavaScript array, or `bun:sqlite`, whose calls do not yield), a check and a write with no `await` between them cannot interleave, so the check will likely pass on both sides and not tell them apart; it fails only an implementation that awaits between reading the count and writing the ticket (shown by a test), or one with no capacity check. Ownership is checked on the event routes of briefs 2 and 3: the tokens it accepts are the ones `POST /api/sessions` gives, plus a malformed and a forged one; expiry is not exercised.
- **A brief that states the guarantees favors the baseline**, which is deliberate: it makes the comparison about whether they hold, not about whether the agent guessed them. Brief 3 is the other case, where they are not stated.
- **What is not equal between the sides.** Both run the same loop ([scripts/loop.ts](scripts/loop.ts)) with the same model, effort and turns, the same contract line and comparable feedback (afora: `afora_spec_validate`, `afora_generate` with its type check; baseline: `check`, a `tsc --noEmit`, and `smoke`, requests to its app in a fresh process). The afora run's system prompt also holds the guide and the catalog of the MCP server: that is the product being evaluated, so it stays. The baseline gets no Hono or Zod documentation; it relies on what the model knows of them. On SQLite, the afora tables come from the harness (above).
- **The committed runs are in memory.** `--db sqlite` runs both sides on SQLite; no such run has been made by an agent yet (#415). On SQLite the afora side's tables come from the harness ([db/sqlite.ts](db/sqlite.ts)), not from the agent.

## Running the evaluation

With a key, from the repository root, this makes 20 runs per side, per model and per brief, on SQLite and in memory, then evaluates every run into `eval/RESULTS.md`:

```bash
export ANTHROPIC_API_KEY=...
bun run eval:agent-built -- --runs 20 --models claude-opus-5-5,claude-sonnet-5-5 --briefs 2,3 --db memory,sqlite
```

Add `--dry-run` to print the plan first: the number of runs and API requests and a rough token estimate measured from the prompts on this checkout, with no key needed and nothing called or written. Without a key and without `--dry-run`, the script exits 1 before any run.

```bash
bun run eval:agent-built -- --runs 20 --models claude-opus-5-5,claude-sonnet-5-5 --briefs 2,3 --dry-run
```

The flags of [scripts/eval.ts](scripts/eval.ts) (`bun run eval:all -- ...` in this directory):

| Flag          | Default                                    | What it sets                                                                                                     |
| ------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `--runs`      | `20`                                       | runs per side, model, brief and database                                                                         |
| `--models`    | `AFORA_EVAL_MODEL`, else `claude-opus-5-5` | comma-separated model ids                                                                                        |
| `--briefs`    | `2`                                        | comma-separated versions of the brief: `1`, `2`, `3`                                                             |
| `--db`        | `memory`                                   | `memory`, `sqlite`, or both                                                                                      |
| `--sides`     | `afora,baseline`                           | which sides to run                                                                                               |
| `--effort`    | `AFORA_EVAL_EFFORT`, else `high`           | the effort of adaptive thinking                                                                                  |
| `--context`   | `full`                                     | an afora run's prompt: `full` (guide and catalog), `lean` (guide), or `code` (guide, in [code mode](#code-mode)) |
| `--max-turns` | `60`                                       | the turns an afora run may take                                                                                  |
| `--parallel`  | `4`                                        | runs made at the same time                                                                                       |
| `--dry-run`   |                                            | print the plan and the estimate, call nothing                                                                    |
| `--no-eval`   |                                            | make the runs, do not evaluate them (then `bun run eval`)                                                        |

Each run gets its own directory, `runs/<stamp>-<model>-b<brief>-<db>-<n>` (afora) or `baseline/runs/...`, whose `run.json` records the brief, the database, the model, the effort, the context of an afora run (`"context"`: `full`, `lean` or `code`; a run made before it names none and counts as `full`), when the run started and finished (`"startedAt"`, `"finishedAt"`, ISO times, on both sides), how the run stopped and `"scripted": true`. [eval/RESULTS.md](eval/RESULTS.md) groups the runs by context too, and gives the duration of each run and the median of each group (`—` for the runs made before these fields). A run that hits an API error (the API answered with one, or could not be reached) is started again from scratch, up to three times, then left out and listed at the end. Any other failure keeps the run, with the error in its `run.json`, and it fails every invariant; so does a run that ends without a working app (cut off, no app.ts, a spec that does not generate), and one whose evaluation takes more than 120 seconds (`AFORA_EVAL_TIMEOUT_MS`).

### Where it runs, and what reaches the code a model wrote

A baseline's `app.ts` is code written by a model, and the evaluation runs it. Two variables keep the key out of its reach:

- `ANTHROPIC_API_KEY_FILE`: a file that holds the key, used in place of `ANTHROPIC_API_KEY`. The scripts read it, delete it, and remove every `ANTHROPIC_*` variable from their environment before they start any process.
- `AFORA_EVAL_SANDBOX_USER`: a user with no sudo or docker and no write access to the checkout. When it is set, the code a model wrote runs as that user (`sudo -n -u <user> -- env -i ...`), with an allow-listed environment. Without it, the code runs as you, still without the key in its environment.

The [evaluation workflow](../../.github/workflows/eval-agent-built.yml) uses both. It is started only by hand (`workflow_dispatch`), reads the repository and nothing more, holds one secret, and never pushes. Its inputs are the flags above; `sides` (both by default) can name one side, to measure a new release of afora on its own. The committed runs were scored with version 1 of the checks and new runs with version 2, which is stricter on ownership, so those rows sit apart in `eval/RESULTS.md`; run both sides when the comparison has to be on the same checks. Before the runs are uploaded, it looks for the key in every file they wrote. To run the evaluation on your machine, use a container or a sandbox user.

One run at a time, in this directory:

```bash
bun run build:agent -- --runs 5 --brief 3 --db sqlite      # runs/<timestamp>-<n>/: transcript.jsonl, tool-calls.json, usage.json, prompts.md, run.json, afora.json, src/
bun run build:baseline -- --runs 5 --brief 3 --db sqlite   # baseline/runs/<timestamp>-<n>/: transcript.jsonl, tool-calls.json, usage.json, prompts.md, run.json, app.ts
bun run build:agent -- --runs 5 --context lean            # the guide alone in the prompt, the catalog read through the tools
bun run build:agent -- --runs 1 --context code            # code mode: execute_code as the one tool, its code run in workerd
bun run eval                                               # writes eval/RESULTS.md
```

Both sides run the same tool loop ([scripts/loop.ts](scripts/loop.ts)), with the same model, effort, turns and stop rules, and the brief as the first message. An afora run gets the instructions of [scripts/prompts.ts](scripts/prompts.ts), the guide and the catalog of the MCP server as its system prompt, and the MCP tools. A baseline gets its own instructions there and the tools of [scripts/workspace.ts](scripts/workspace.ts): `write_file`, `read_file` and `list_files` in its project directory, `check` (`tsc --noEmit`, as `afora_generate` runs it) and `smoke` (app.ts loaded in a fresh process, the requests it gives sent to its fetch handler); it delivers `app.ts` and the files it imports. Both get the same line about following the contract exactly. For brief 3, neither side's instructions say which guarantees hold: the afora instructions lose the sentence on what the sink validates, rejects, masks and answers, and the SQLite instructions say nothing of unique indexes or transactions. Each run writes the exact prompts it sent. Commit the runs and the new RESULTS.md together; `bun test` then checks that RESULTS.md is what the runs give.

### Code mode

With `--context code` (the workflow input `context: code`), an afora run gets the `lean` prompt and one tool, `execute_code`, made by `codeModeTool` of `@afora/mcp/experimental` over the tools of the MCP server ([scripts/code-mode.ts](scripts/code-mode.ts)). Its description declares the tools as async functions of the same names; the code the model sends calls them, and the model reads what the code returns. The point is to learn whether an agent builds the app this way, and whether it costs less.

- The code runs in `cloudflareExecutor` on a local `workerd`, as `bun run test:mcp:workerd` runs it: the Worker of [scripts/code-mode-worker.ts](scripts/code-mode-worker.ts) holds the Worker Loader, and each tool the sandbox calls is a request back to the script, on `127.0.0.1`, that names the execution by a random id given only in the request that started it.
- `workerd` runs code a model wrote, so it is started as every such process is: with the allow-listed environment and, when `AFORA_EVAL_SANDBOX_USER` is set (the workflow sets it), as that user.
- `allowAnonymous` is on: the server runs in the script's process and its one caller is the script. Each call the code makes is still checked by the tool it calls.
- Run locally, `workerd` enforces neither the CPU nor the memory limit of the sandbox. The time (120 seconds per execution, since `afora_generate` type-checks the project), the calls (50), the result and the input are bounded by `codeModeTool` in the script. Code that never yields (`while (true) {}`) keeps running after its time is up, so when an execution is stopped at its time limit the script kills that `workerd` and starts a new one for the next execution: one loop does not stall the rest of the run. Each `workerd` answers its health check with a random value written in its configuration, so a run never takes another run's `workerd` on the same port for its own.
- A tool of the MCP server that fails answers plain text; the code gets it as the `detail` of a 400 problem (`urn:afora:mcp:tool-failed`), so it can read why.
- `tool-calls.json` holds the calls the code made, in the order they settled, each marked `"via": "execute_code"`, never the code: the replay makes the same calls, as it does for any run.
- `usage.json` prices each `execute_code` as any call: the code it sent is its output, what the code returned its result. The calls its code made cost no tokens of their own and are counted apart (`innerCalls`, per execution and in all).
- `run.json` records `codeMode`: the executions, the calls their code made, and the `urn:afora:code-mode:*` problems they answered, by type. A code mode run that ends with no spec `afora_spec_validate` finds valid failed while it was made, with the cause in its `error`: `executor` (the executor failed), `limit` (a limit was reached), `code` (the code threw, or a tool it called failed), or `none` (no execution failed). In `eval/RESULTS.md`, `code` is one more value of the Context column, and each row and run gives its model calls and tool calls (for a code mode run, the calls its code made).
- `--dry-run --context code` estimates a code mode run from the reference run: the same calls, three to an `execute_code`, each sending their inputs and some code, and reading back what they answered. It is an assumption until the first runs measure it.

### What a run costs

Each run records what it used and what that is estimated to cost. Its `run.json` names the version of afora it was made with (`aforaVersion`, the version of `@afora/core` in the checkout's package.json: between two releases, on `dev`, the last one released); a release candidate measured on `dev` before its version bump is labelled with `AFORA_EVAL_VERSION` (the workflow's `afora_version` input, `27.1.0-rc.1` say), checked to be a version before any model is called, and its `run.json` then keeps the checkout's version too, as `checkoutVersion`, the usage summed over every request (`usage`: requests, input, output, 5-minute and 1-hour cache writes, cache reads) and the cost (`costUsd`), priced with the table of [scripts/prices.ts](scripts/prices.ts), dated with the day its prices were read. The cost is an estimate; the bill is what the Console says. Each request is priced at the model that answered it (`message.model`); a model id with a snapshot date is priced as the model it dates, and a model the table does not have (a fallback model, say) leaves the run without a cost: its usage.json names it in `unpricedModels`, and the script warns when it writes the file. A run that failed while it was made counts what was recorded: the requests that answered, and the usage the stream of the failed request reported before it failed.

Its `usage.json` ([scripts/usage.ts](scripts/usage.ts)) gives the same totals and the cost of each tool call. A call is given its share of the output tokens of the response that asked for it (shared among the calls of that response by the length of their input), and the tokens its result added to the next request: how much the prompt (input, cache write and cache read) grew from that request to the next, less the output tokens of the response in between, shared among the results by their length. When that difference does not isolate the results (it is negative), or the next request was not recorded (a run that failed), the result tokens are estimated from the length of the result, with the characters per token of the run's own isolated results (2.6 when it has none). A call is priced as its output tokens at the output price, and its result tokens at the 5-minute cache-write price once, then at the cache-read price for every later request of the run. The prompt, the tool definitions and the responses that call no tool belong to no call. `tool-calls.json` does not change, and neither does the replay.

The runs made before run.json recorded this were backfilled from their published transcripts by [scripts/backfill-usage.ts](scripts/backfill-usage.ts), which checks the SHA-256 of the asset and of each transcript against its run before it writes anything, and extracts the asset only when every member is a file or a directory with a relative name and no `..` (a link member is refused):

```bash
bun scripts/backfill-usage.ts --date 2026-12-15 --into /tmp/afora-transcripts   # downloads the asset with gh, outside the repository
```

They give $12.03 for the 30 afora runs of 2026-12-15, $3.16 for the 30 baseline runs of the same day (`--date 2026-12-15-baseline`) and $20.43 for the 60 runs of 2026-12-14 ($17.13 for the afora side, $3.30 for the baseline), the figures above. Their transcripts record the model of no request, so every request is priced as the model of its run. The runs of 2026-12-14 were made on `dev` at the code of 27.1.0-beta.4 before its package.json said so, and are recorded as `27.1.0-beta.4`; those of 2026-12-15 on the code of 27.1.0-beta.5.
