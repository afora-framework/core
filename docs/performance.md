# Performance

How fast afora validates, how that is measured, and what CI does to keep it from getting slower. The numbers below are generated from the committed run (`bench/results/latest.json`). They change with the machine, so read the ratios, and read [bench/RESULTS.md](../bench/RESULTS.md) for the full tables. Performance numbers are not part of the [contract](../VERSIONING.md).

## What is measured

`bun run bench` times afora next to TypeBox (compiled), Ajv, Typia, Zod 4, Valibot, ArkType, Effect Schema, Yup and Joi, on seven scenarios, each with a valid and an invalid input (fourteen cases):

| Scenario       | Shape                                                             |
| -------------- | ----------------------------------------------------------------- |
| `flat`         | A small object with three fields, trimmed and lowercased.         |
| `nested`       | The flat user plus an address, a list of tags and ten addresses.  |
| `api-payload`  | The body of a request: an order with five items, an enum, a uuid. |
| `large-list`   | One object that holds 1,000 small items.                          |
| `union`        | Twelve events, each one of four variants told apart by `type`.    |
| `deep`         | Six objects, one inside the other.                                |
| `no-transform` | The flat object with nothing to transform.                        |

Every library declares the same rules, rejects undeclared keys and collects every error instead of stopping at the first, which is what afora always does. A contender that accepts the invalid input, rejects the valid one or lets an undeclared key through stops the run, so no row is fast for skipping a rule. Each row is timed in a process of its own, after a warm-up, in three rounds, and the best round counts. The method, the fairness rules and how to contest a row are in [bench/README.md](../bench/README.md).

It also measures bundle size (minified and gzipped, each library validating the flat object) and cold start (the time a new process takes to import that bundle, median of 15 processes).

## What the numbers say

afora does more per value than a checker: it normalizes, collects every issue, and returns a new value (records freeze theirs). TypeBox, Ajv and Typia only check, so they are faster on valid input and are marked "no transforms" in the tables.

<!-- bench:start -->

![Validations per second on the body of an API request, Node v24.22.3](../bench/results/chart.svg)

Time of each library as a multiple of afora `blueprint.safeParse` on the same case: above 1.00x it is slower than afora, below it is faster. TypeBox, Ajv and Typia only check, they do not transform. afora 27.1.0-rc.1, Bun 1.4.4, Node v22.23.5 and Node v24.22.3, Intel(R) Xeon(R) 6975P-C; generated from `bench/results/latest.json`.

| Node 24                                                  |    afora | TypeBox |   Ajv | Typia |   Zod | Valibot | ArkType | Effect Schema |    Yup |    Joi |
| -------------------------------------------------------- | -------: | ------: | ----: | ----: | ----: | ------: | ------: | ------------: | -----: | -----: |
| Small flat object, valid                                 | 304.4 ns |   0.20x | 0.21x | 0.21x | 1.35x |   2.20x |   0.71x |         2.16x | 10.98x |  8.23x |
| Small flat object, invalid                               | 563.6 ns |   7.57x | 0.15x | 0.62x | 2.37x |   2.38x |   0.52x |         2.93x | 68.50x |  6.47x |
| Nested user (address, 5 tags max, 10 addresses), valid   |  2114 ns |   0.15x | 0.30x | 0.15x | 1.43x |   1.27x |   0.55x |         2.51x | 21.77x |  6.32x |
| Nested user (address, 5 tags max, 10 addresses), invalid |  2949 ns |   8.99x | 0.23x | 0.83x | 1.86x |   1.32x |   0.39x |         2.63x | 40.96x |  6.13x |
| API request body (an order with 5 items), valid          |  2095 ns |   0.42x | 0.49x | 0.30x | 1.58x |   1.61x |   0.63x |         2.32x | 22.54x |  7.05x |
| API request body (an order with 5 items), invalid        |  3419 ns |   5.31x | 0.19x | 0.98x | 2.04x |   1.19x |   0.33x |         2.20x | 36.72x |  5.52x |
| List of 1,000 items, valid                               | 157.1 µs |   0.06x | 0.13x | 0.06x | 0.72x |   3.22x |   0.56x |         2.81x | 30.92x |  7.70x |
| List of 1,000 items, invalid                             | 159.2 µs |  19.48x | 0.15x | 0.19x | 0.80x |   3.29x |   0.57x |         2.83x | 31.86x |  7.90x |
| Union of 4 variants (12 events), valid                   | 742.2 ns |   0.49x | 0.72x | 0.48x | 3.43x |  13.38x |   0.31x |         7.24x | 81.65x | 77.07x |
| Union of 4 variants (12 events), invalid                 |  2904 ns |  12.66x | 0.19x | 0.65x | 1.65x |   4.26x |   0.01x |         2.26x | 31.54x | 33.10x |
| 6 levels of nesting, valid                               | 962.7 ns |   0.06x | 0.11x | 0.07x | 0.78x |   1.17x |   0.61x |         2.65x | 18.18x |  5.20x |
| 6 levels of nesting, invalid                             |  1311 ns |  15.90x | 0.10x | 1.37x | 1.82x |   1.51x |   0.52x |         3.31x | 46.20x |  5.98x |
| Small flat object, checks only, valid                    | 170.8 ns |   0.35x | 0.38x | 0.37x | 1.13x |   3.20x |   0.19x |         2.12x | 18.29x | 13.00x |
| Small flat object, checks only, invalid                  | 546.7 ns |   7.86x | 0.15x | 0.64x | 2.09x |   2.34x |   0.03x |         2.62x | 69.52x |  6.47x |

| Bun                                                      |    afora | TypeBox |   Ajv | Typia |   Zod | Valibot | ArkType | Effect Schema |     Yup |    Joi |
| -------------------------------------------------------- | -------: | ------: | ----: | ----: | ----: | ------: | ------: | ------------: | ------: | -----: |
| Small flat object, valid                                 | 221.2 ns |   0.19x | 0.24x | 0.20x | 1.73x |   1.01x |   0.88x |         2.30x |  20.15x |  8.95x |
| Small flat object, invalid                               | 515.8 ns |   5.38x | 0.20x | 1.09x | 1.31x |   0.84x |   0.64x |         1.91x |  35.12x |  6.88x |
| Nested user (address, 5 tags max, 10 addresses), valid   |  1437 ns |   0.15x | 0.27x | 0.10x | 2.09x |   1.05x |   0.88x |         3.23x |  39.53x |  7.79x |
| Nested user (address, 5 tags max, 10 addresses), invalid |  2152 ns |   8.17x | 0.24x | 1.01x | 1.75x |   1.08x |   0.54x |         2.87x |  43.47x |  7.84x |
| API request body (an order with 5 items), valid          |  1339 ns |   0.44x | 0.50x | 0.39x | 2.40x |   1.33x |   0.90x |         3.30x |  41.93x |  8.86x |
| API request body (an order with 5 items), invalid        |  2450 ns |   4.65x | 0.18x | 0.97x | 2.05x |   1.03x |   0.45x |         2.37x |  39.33x |  7.60x |
| List of 1,000 items, valid                               |  75.8 µs |   0.07x | 0.20x | 0.08x | 2.86x |   1.35x |   1.56x |         4.36x |  77.92x | 11.91x |
| List of 1,000 items, invalid                             |  78.0 µs |  25.26x | 0.22x | 0.60x | 2.86x |   1.34x |   0.75x |         4.14x |  81.57x | 12.28x |
| Union of 4 variants (12 events), valid                   | 468.1 ns |   0.50x | 0.78x | 0.76x | 6.20x |   7.54x |   0.50x |         8.62x | 141.78x | 93.18x |
| Union of 4 variants (12 events), invalid                 |  2084 ns |  11.74x | 0.20x | 0.84x | 1.85x |   2.09x |   0.01x |         2.42x |  39.40x | 41.07x |
| 6 levels of nesting, valid                               | 535.1 ns |   0.03x | 0.14x | 0.07x | 2.25x |   1.41x |   0.79x |         3.48x |  40.41x |  7.54x |
| 6 levels of nesting, invalid                             | 893.6 ns |  14.95x | 0.11x | 1.23x | 1.78x |   1.56x |   0.66x |         3.14x |  51.71x |  7.82x |
| Small flat object, checks only, valid                    |  80.9 ns |   0.53x | 0.65x | 0.56x | 3.16x |   1.46x |   0.48x |         3.00x |  48.78x | 18.13x |
| Small flat object, checks only, invalid                  | 494.6 ns |   5.61x | 0.21x | 1.13x | 1.23x |   0.81x |   0.04x |         1.58x |  36.25x |  6.20x |

| Node 22                                                  |    afora | TypeBox |   Ajv | Typia |   Zod | Valibot | ArkType | Effect Schema |     Yup |    Joi |
| -------------------------------------------------------- | -------: | ------: | ----: | ----: | ----: | ------: | ------: | ------------: | ------: | -----: |
| Small flat object, valid                                 | 293.2 ns |   0.20x | 0.22x | 0.22x | 1.45x |   1.20x |   0.77x |         2.26x |  13.18x |  8.88x |
| Small flat object, invalid                               | 567.1 ns |   7.80x | 0.16x | 0.73x | 2.39x |   0.97x |   0.53x |         3.07x | 123.19x |  6.61x |
| Nested user (address, 5 tags max, 10 addresses), valid   |  2120 ns |   0.15x | 0.30x | 0.16x | 1.40x |   1.29x |   0.56x |         2.60x |  27.20x |  6.39x |
| Nested user (address, 5 tags max, 10 addresses), invalid |  2856 ns |   9.36x | 0.26x | 0.98x | 1.80x |   1.36x |   0.42x |         2.81x |  65.94x |  6.43x |
| API request body (an order with 5 items), valid          |  2102 ns |   0.39x | 0.51x | 0.29x | 1.65x |   1.52x |   0.62x |         2.40x |  27.12x |  7.17x |
| API request body (an order with 5 items), invalid        |  3387 ns |   5.56x | 0.20x | 1.05x | 1.91x |   1.24x |   0.35x |         2.38x |  58.24x |  5.60x |
| List of 1,000 items, valid                               | 161.0 µs |   0.06x | 0.13x | 0.06x | 0.74x |   1.36x |   0.51x |         2.81x |  37.60x |  7.51x |
| List of 1,000 items, invalid                             | 160.4 µs |  20.32x | 0.19x | 0.21x | 0.80x |   1.37x |   0.52x |         2.97x |  41.55x |  7.84x |
| Union of 4 variants (12 events), valid                   | 722.9 ns |   0.50x | 0.72x | 0.53x | 3.47x |   7.63x |   0.35x |         7.60x | 103.22x | 79.08x |
| Union of 4 variants (12 events), invalid                 |  2922 ns |  12.48x | 0.19x | 0.73x | 1.65x |   2.31x |   0.01x |         2.47x |  44.61x | 33.56x |
| 6 levels of nesting, valid                               | 952.7 ns |   0.05x | 0.11x | 0.07x | 0.80x |   1.28x |   0.63x |         2.79x |  21.98x |  5.37x |
| 6 levels of nesting, invalid                             |  1271 ns |  16.49x | 0.11x | 1.72x | 1.73x |   1.65x |   0.55x |         3.53x |  80.99x |  6.19x |
| Small flat object, checks only, valid                    | 164.1 ns |   0.37x | 0.39x | 0.38x | 1.16x |   1.47x |   0.24x |         2.32x |  21.48x | 14.37x |
| Small flat object, checks only, invalid                  | 539.3 ns |   8.19x | 0.17x | 0.78x | 2.15x |   0.91x |   0.03x |         2.71x | 124.07x |  6.72x |

<!-- bench:end -->

What the tables say, for `blueprint.safeParse` of afora 0.0.11, on a GitHub runner (AMD EPYC, Linux, Bun 1.4.4, Node 22 and Node 24).

- **Against Zod 4.** On Bun, faster in all 14 cases, by 1.04x (the valid nested object) to 2.55x. On Node, faster in 10 of the 14, by 1.15x to 5.35x; Zod 4 is ahead on the list of 1,000 items (1.4x to 1.5x), on the valid flat object with nothing to transform (1.2x to 1.3x) and on the valid deep object (1.15x to 1.2x). A rejected value of a discriminated union is told by the variant it names, without TypeBox `Errors`: 1.5x to 2x faster than Zod 4.
- **Against Valibot.** On Node 24 afora is faster in all 14 cases, by 1.08x to 3.7x outside the valid union (15x); on Node 22 in 12 of them, Valibot being ahead by 4% to 9% on the invalid flat objects. On Bun it is the other way: Valibot is ahead in 10 of them, by 3% to 27% on the small objects and the invalid inputs, by 1.4x on the valid API body and by 2x on the valid nested object and the valid list; afora is ahead on the deep object (1.4x to 1.5x) and the union (2.2x to 3x).
- **Against Effect Schema, Joi and Yup.** Faster in every case: 1.7x to 5.1x Effect Schema, 4.2x to 15x Joi and 11x to 122x Yup outside the union, and up to 14x, 109x and 137x on the union.
- **Against ArkType.** Faster wherever a value is transformed or rejected, by 4.2x to 26x, because its morphs and its errors take a slower path. With nothing to transform and a valid value, ArkType is 1.9x to 2.8x faster than afora, and 2.8x on the valid union on Bun.
- **Floor.** The checkers that compile and do not transform (TypeBox, Ajv, Typia) are 3x to 7x faster than afora on a valid small object (down to 1.3x on the valid union on Node), and 5x to 50x on the larger ones. afora builds on TypeBox. On invalid input afora is 4.3x to 19x faster than TypeBox `Errors`, and Ajv stays 5x to 11x ahead.
- **Records and entities.** `Record.safeParse`, which also creates the instance, takes 1.0x to 1.9x the time of `blueprint.safeParse` on Bun and up to 3.7x on Node. `Entity.safeParse` also makes an id and the time stamps, only once the rest of the value is valid: 1.0x to 1.7x `blueprint.safeParse` on the larger objects on Bun (up to 3.1x on Node), and 2.3x to 3.9x on the small ones (up to 5.7x on Node), where making them is most of its time. `Entity.safeParse (a stored row)` is an entity read back from a repository, with its `id` and `createdAt` given and checked. A `date-time` or `date` string in the form `toISOString` writes is checked without TypeBox's regular expressions (anything else is left to TypeBox, so the same strings are accepted), which is most of what a stored row used to cost. A blueprint whose fields only check their value against a schema, with no handler, is checked by one compiled check of the whole value once it has parsed a few values. `new Record(value)` throws on invalid input, which costs an exception with its trace (up to 6x `blueprint.safeParse` on Bun and 17.5x on Node); use `safeParse` where invalid input is expected.
- **Bundle and cold start.** Validating one object bundles to 190 kB minified and 54 kB gzipped (Zod 4: 87 kB and 25 kB, Valibot: 1.7 kB gzipped) and takes 15 ms to load, build and run once in a new Node process (18 ms on Bun; Zod 4: about 9 ms). Most of it is TypeBox, its schemas and its formats, and the properties of the Std catalog: a bundler that drops unused modules already leaves out records, entities, repositories and use cases. The same file importing from `@afora/core/client`, the entry for interfaces that reaches none of those modules, is no smaller: both measured 209 kB minified and 60.0 kB gzipped in November 2026, on a newer version than the numbers above.
- **A plain blueprint.** `blueprintOf((ctx) => ({ name: ctx.string }))` and one `safeParse`, bundled for the browser (minified, `NODE_ENV=production`), weighs 190 kB minified and 57.4 kB gzipped (December 2026; 210 kB and 60.4 kB before #235). Every Std member is still in `ctx`, so its classes are in the bundle, but two costs are gone: `Slug` makes its slugs itself, with slugify's character map reduced to what its strict mode keeps (2.8 kB minified, where slugify took 8.3 kB; a test compares the two on every character of the BMP), and `ctx.schema` and `jsonOf` hold the one meta-schema they check against, JSON Schema draft 2020-12, instead of TypeBox's `Meta`, which brings six (6.2 kB minified, where `Meta` took 20.4 kB). The rest is mostly TypeBox, and part of it any compiled validator takes, whatever afora does: the compiler imports TypeBox's `schema` index, which lists the meta-schemas (they are tree-shaken to 0 bytes), and its format registry, which registers every format as it loads, the URI and IDNA checks included (about 10 kB minified). An entry of only `typebox/compile` and one `Type.Object` weighs 125 kB minified and 34.5 kB gzipped. `bun run bench:guard` holds the plain blueprint and `@afora/core/client` under 60 kB gzipped (59.5 kB measured; `SIZE_LIMITS` in `bench/guard.limits.ts`), and `tests/bundle-size` checks on `dist/` that the browser bundle stays under 60.5 kB, that slugify and TypeBox's meta-schemas put no byte in it, and that the URI and IDNA formats do not grow.

What afora does that the fast rows do not all do: a pipeline per property (`preHandle`, schema check, `afterHandle`), where a property with a handler has the shape of the value checked first, so handlers only see the right types; objects walked key by key instead of one compiled function; a new value made for each call (frozen in a record); every issue with `code`, `path` and `source`; and, for `Record.safeParse` and `new Record`, creating the instance. If you validate bulk data in a hot path and need none of that, a compiled checker alone is an order of magnitude faster.

CI keeps it there: `bun run bench:guard` times `blueprint.safeParse` and Zod 4 `safeParse` on the fourteen cases and fails when afora is over the limit of a case as a multiple of Zod 4 (1.15x unless `bench/guard.limits.ts` states another, with the reason); `Entity.safeParse` is held the same way, to the limits of `ENTITY_LIMITS`.

## Against other validators

A rough guide, not a verdict. "Partial" means it is possible but not what the library is for.

|                             | afora                                         | Zod 4         | Valibot        | Effect Schema                      |
| --------------------------- | --------------------------------------------- | ------------- | -------------- | ---------------------------------- |
| Standard Schema V1          | yes, on every field                           | yes           | yes            | yes                                |
| Transforms                  | yes (`preHandle`, `afterHandle`)              | yes           | yes            | yes                                |
| Domain entities / classes   | yes (records with change methods and effects) | no            | no             | partial (`Schema.Class`)           |
| Sensitive masking           | yes (`sensitive`, in `toJSON`)                | no            | no             | partial (`Redacted`)               |
| Layered errors with a trace | yes (`ExceptionLayers`, `trace`)              | no            | no             | partial (tagged errors, no layers) |
| Runtime speed               | ahead of Zod 4 on most cases; see above       | see above     | see above      | slower than afora in every case    |
| Bundle size                 | 54 kB gzipped (carries TypeBox)               | 25 kB gzipped | small, modular | larger                             |
| Ecosystem and maturity      | new, small                                    | very large    | large          | large, in the Effect ecosystem     |

Where the others win: compiled checkers are faster on valid input, Valibot is ahead on several cases on Bun, Zod and Valibot have far larger ecosystems and documentation, and have integrations and code generators for most tools; Valibot is modular and small; Effect Schema fits a codebase already built on Effect. afora gives up those to model entities, masking and layers in the type you already validate with.

## Under load

[`examples/memberships`](../examples/memberships/README.md#under-load) is run with its database, sockets, jobs and schedules under traffic. A run first checks what has to be right: nothing lost, nothing twice, every answer the expected one. Then it holds wide times, the heap and the cost against three of its routes written by hand, with a limit that is provisional until it is set from runs of the CI runner. The CI runs it short on every pull request, and a scheduled workflow runs it for 30 minutes. It measures one process, with a payment gateway, a mailer and a WebSocket hub in memory, and a database on the same machine.

<!-- load:start -->

No run has been recorded on an idle machine yet, so there are no numbers here.

<!-- load:end -->

## Running it

```bash
bun run bench                      # everything, on Bun and Node; about half an hour
bun run bench -- --only flat,union # some scenarios; prints and writes nothing
bun run bench -- --only flat --rounds 1   # a quick look
bun run bench:guard                # afora against Zod 4, fails over a limit (what CI runs)
bun run bench:check                # README and this page's blocks, RESULTS.md and the chart match latest.json
```

`bun run bench` rewrites `bench/results/latest.json` and `bench/RESULTS.md`, and the chart of the README and the tables of this page are generated from the same file (`bun run bench -- --render` regenerates them without measuring; `bench:check` fails when they are edited by hand). Run it on an idle machine. Node is the `node` on the `PATH`, or each binary in `BENCH_NODE_BINS` (paths separated by `:`):

```bash
BENCH_NODE_BINS="$(mise where node@22)/bin/node:$(mise where node@24)/bin/node" bun run bench -- --only flat
```

## What CI holds

**The guard.** `bun run bench:guard` times `blueprint.safeParse` and Zod 4 `safeParse` on each of the fourteen cases, taking turns in one process, and fails when afora is over the limit of a case, as a multiple of Zod 4. It compares a ratio measured in one process, so it does not depend on the machine, and it takes about 75 seconds. The limit is in `bench/guard.limits.ts`:

| Case       | Limit | Why                                                                        |
| ---------- | ----: | -------------------------------------------------------------------------- |
| every case | 1.15x | afora is at or below Zod 4 there, and 15% is the noise of a shared runner. |

A limit is where afora is plus room for noise, never room for a regression. It is raised only for a cost that is wanted, with the reason written next to it, and the pull request says why. When the guard fails, run it again to rule out noise, then find what the change costs. Run it when you touch `src/core/parse`, `src/core/property`, `src/core/schema` or the constructor of a record.

**Against the base.** A pull request is also timed against its base (`.github/workflows/bench-compare.yml`): `blueprint.safeParse`, `Record.safeParse` and `Entity.safeParse` of both checkouts on every case, and a `blueprint.safeParse` row over 1.1x its base fails. It runs on Linux x64 and on macOS ARM64, each held to the same limit; what each platform checks and how to read a macOS failure is in [bench/README.md](../bench/README.md#validation-speed-against-the-base-per-platform). Locally: `bun run bench -- --compare <checkout of the base>`.

**Editor cost.** `bun run test:type-perf` budgets the type instantiations per edit, which is the speed of the editor rather than of the runtime. See [CONTRIBUTING.md](../CONTRIBUTING.md#checks).

## Adding a scenario or a library

Follow [bench/README.md](../bench/README.md): one file per shape in `bench/scenarios/`, the schema of every library side by side, and an adapter in `bench/contenders.ts`. The Typia validators are generated with `bun run typia` in `bench/`, which needs Go.
