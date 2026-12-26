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

![Validations per second on the body of an API request, Node v24.24.0](../bench/results/chart.svg)

Time of each library as a multiple of afora `blueprint.safeParse` on the same case: above 1.00x it is slower than afora, below it is faster. TypeBox, Ajv and Typia only check, they do not transform. afora 27.1.0-rc.4, Bun 1.4.4, Node v22.24.0 and Node v24.24.0, Intel(R) Xeon(R) 6975P-C; generated from `bench/results/latest.json`.

| Node 24                                                  |    afora | TypeBox |   Ajv | Typia |   Zod | Valibot | ArkType | Effect Schema |    Yup |    Joi |
| -------------------------------------------------------- | -------: | ------: | ----: | ----: | ----: | ------: | ------: | ------------: | -----: | -----: |
| Small flat object, valid                                 | 284.6 ns |   0.21x | 0.22x | 0.22x | 1.44x |   2.24x |   0.76x |         2.35x | 12.00x |  8.61x |
| Small flat object, invalid                               | 557.4 ns |   7.66x | 0.15x | 0.62x | 2.34x |   2.37x |   0.51x |         2.98x | 67.73x |  6.49x |
| Nested user (address, 5 tags max, 10 addresses), valid   |  2101 ns |   0.15x | 0.30x | 0.15x | 1.39x |   1.26x |   0.54x |         2.48x | 22.60x |  6.37x |
| Nested user (address, 5 tags max, 10 addresses), invalid |  2840 ns |   9.43x | 0.24x | 0.87x | 1.83x |   1.47x |   0.40x |         2.73x | 41.96x |  6.71x |
| API request body (an order with 5 items), valid          |  2115 ns |   0.42x | 0.48x | 0.30x | 1.53x |   1.42x |   0.60x |         2.31x | 21.97x |  6.94x |
| API request body (an order with 5 items), invalid        |  3460 ns |   5.20x | 0.19x | 0.98x | 1.96x |   1.15x |   0.32x |         2.20x | 35.50x |  5.39x |
| List of 1,000 items, valid                               | 151.8 µs |   0.06x | 0.14x | 0.06x | 0.75x |   3.42x |   0.60x |         2.94x | 30.15x |  8.19x |
| List of 1,000 items, invalid                             | 161.3 µs |  19.21x | 0.15x | 0.19x | 0.77x |   3.07x |   0.53x |         2.82x | 31.19x |  7.77x |
| Union of 4 variants (12 events), valid                   | 741.2 ns |   0.49x | 0.71x | 0.48x | 3.38x |  13.07x |   0.32x |         7.07x | 79.20x | 75.12x |
| Union of 4 variants (12 events), invalid                 |  2921 ns |  12.19x | 0.19x | 0.66x | 1.58x |   4.25x |   0.01x |         2.26x | 30.95x | 32.73x |
| 6 levels of nesting, valid                               | 951.6 ns |   0.06x | 0.11x | 0.07x | 0.79x |   1.21x |   0.60x |         2.70x | 18.08x |  5.30x |
| 6 levels of nesting, invalid                             |  1297 ns |  16.03x | 0.10x | 1.40x | 1.63x |   1.54x |   0.51x |         3.31x | 46.34x |  5.91x |
| Small flat object, checks only, valid                    | 168.7 ns |   0.35x | 0.38x | 0.37x | 1.14x |   3.06x |   0.20x |         2.14x | 17.99x | 13.08x |
| Small flat object, checks only, invalid                  | 530.3 ns |   8.04x | 0.15x | 0.66x | 2.10x |   2.30x |   0.03x |         2.66x | 70.80x |  6.60x |

| Bun                                                      |    afora | TypeBox |   Ajv | Typia |   Zod | Valibot | ArkType | Effect Schema |     Yup |    Joi |
| -------------------------------------------------------- | -------: | ------: | ----: | ----: | ----: | ------: | ------: | ------------: | ------: | -----: |
| Small flat object, valid                                 | 221.3 ns |   0.19x | 0.24x | 0.20x | 1.73x |   1.04x |   0.88x |         2.28x |  20.37x |  8.91x |
| Small flat object, invalid                               | 517.1 ns |   5.38x | 0.21x | 1.07x | 1.30x |   0.87x |   0.63x |         1.89x |  35.80x |  6.86x |
| Nested user (address, 5 tags max, 10 addresses), valid   |  1465 ns |   0.14x | 0.27x | 0.09x | 2.09x |   1.03x |   0.87x |         3.26x |  38.07x |  7.66x |
| Nested user (address, 5 tags max, 10 addresses), invalid |  2145 ns |   8.05x | 0.23x | 1.02x | 1.74x |   1.09x |   0.54x |         2.88x |  43.44x |  7.65x |
| API request body (an order with 5 items), valid          |  1314 ns |   0.45x | 0.49x | 0.40x | 2.42x |   1.36x |   0.89x |         3.32x |  42.35x |  8.99x |
| API request body (an order with 5 items), invalid        |  2355 ns |   4.82x | 0.19x | 0.99x | 2.12x |   1.07x |   0.47x |         2.44x |  41.43x |  7.75x |
| List of 1,000 items, valid                               |  75.9 µs |   0.07x | 0.20x | 0.12x | 2.91x |   1.30x |   1.53x |         4.18x |  76.94x | 11.88x |
| List of 1,000 items, invalid                             |  77.0 µs |  25.48x | 0.22x | 0.60x | 2.94x |   1.32x |   0.76x |         4.21x |  82.78x | 12.25x |
| Union of 4 variants (12 events), valid                   | 463.1 ns |   0.51x | 0.80x | 0.77x | 6.30x |   7.46x |   0.51x |         8.61x | 145.27x | 95.21x |
| Union of 4 variants (12 events), invalid                 |  2074 ns |  11.71x | 0.20x | 0.86x | 1.88x |   2.13x |   0.01x |         2.39x |  39.24x | 40.93x |
| 6 levels of nesting, valid                               | 528.9 ns |   0.03x | 0.14x | 0.07x | 2.26x |   1.39x |   0.83x |         3.40x |  41.34x |  7.75x |
| 6 levels of nesting, invalid                             | 885.4 ns |  15.13x | 0.12x | 1.25x | 1.75x |   1.58x |   0.67x |         3.18x |  51.78x |  7.69x |
| Small flat object, checks only, valid                    |  79.7 ns |   0.52x | 0.63x | 0.56x | 3.18x |   1.56x |   0.48x |         3.03x |  49.46x | 17.92x |
| Small flat object, checks only, invalid                  | 491.5 ns |   5.63x | 0.21x | 1.14x | 1.25x |   0.79x |   0.04x |         1.56x |  36.50x |  6.33x |

| Node 22                                                  |    afora | TypeBox |   Ajv | Typia |   Zod | Valibot | ArkType | Effect Schema |     Yup |    Joi |
| -------------------------------------------------------- | -------: | ------: | ----: | ----: | ----: | ------: | ------: | ------------: | ------: | -----: |
| Small flat object, valid                                 | 294.3 ns |   0.20x | 0.21x | 0.21x | 1.42x |   1.17x |   0.73x |         2.26x |  13.06x |  8.65x |
| Small flat object, invalid                               | 562.0 ns |   7.84x | 0.16x | 0.73x | 2.36x |   0.97x |   0.53x |         3.02x | 122.62x |  6.63x |
| Nested user (address, 5 tags max, 10 addresses), valid   |  2108 ns |   0.15x | 0.30x | 0.16x | 1.39x |   1.32x |   0.55x |         2.60x |  27.17x |  6.33x |
| Nested user (address, 5 tags max, 10 addresses), invalid |  2815 ns |   9.35x | 0.26x | 0.98x | 1.77x |   1.36x |   0.43x |         2.85x |  65.66x |  6.40x |
| API request body (an order with 5 items), valid          |  2060 ns |   0.40x | 0.51x | 0.29x | 1.64x |   1.53x |   0.61x |         2.46x |  27.41x |  7.39x |
| API request body (an order with 5 items), invalid        |  3383 ns |   5.32x | 0.20x | 1.03x | 1.87x |   1.23x |   0.34x |         2.31x |  57.24x |  5.51x |
| List of 1,000 items, valid                               | 157.8 µs |   0.06x | 0.13x | 0.06x | 0.75x |   1.34x |   0.51x |         2.91x |  37.82x |  7.64x |
| List of 1,000 items, invalid                             | 155.3 µs |  20.54x | 0.20x | 0.20x | 0.81x |   1.40x |   0.52x |         3.02x |  42.45x |  7.93x |
| Union of 4 variants (12 events), valid                   | 714.3 ns |   0.50x | 0.72x | 0.53x | 3.43x |   7.73x |   0.35x |         7.74x | 102.94x | 79.41x |
| Union of 4 variants (12 events), invalid                 |  2889 ns |  12.21x | 0.19x | 0.72x | 1.57x |   2.30x |   0.01x |         2.44x |  43.58x | 33.95x |
| 6 levels of nesting, valid                               | 951.2 ns |   0.05x | 0.11x | 0.07x | 0.80x |   1.28x |   0.62x |         2.78x |  21.89x |  5.37x |
| 6 levels of nesting, invalid                             |  1271 ns |  16.13x | 0.11x | 1.71x | 1.71x |   1.64x |   0.54x |         3.49x |  79.66x |  6.07x |
| Small flat object, checks only, valid                    | 163.6 ns |   0.35x | 0.39x | 0.39x | 1.17x |   1.44x |   0.22x |         2.29x |  21.53x | 14.07x |
| Small flat object, checks only, invalid                  | 539.7 ns |   8.09x | 0.17x | 0.77x | 2.08x |   0.92x |   0.03x |         2.73x | 122.63x |  6.65x |

<!-- bench:end -->

What the tables say, for `blueprint.safeParse` of afora 0.0.11, on a GitHub runner (AMD EPYC, Linux, Bun 1.4.4, Node 22 and Node 24).

- **Against Zod 4.** On Bun, faster in all 14 cases, by 1.04x (the valid nested object) to 2.55x. On Node, faster in 10 of the 14, by 1.15x to 5.35x; Zod 4 is ahead on the list of 1,000 items (1.4x to 1.5x), on the valid flat object with nothing to transform (1.2x to 1.3x) and on the valid deep object (1.15x to 1.2x). A rejected value of a discriminated union is told by the variant it names, without TypeBox `Errors`: 1.5x to 2x faster than Zod 4.
- **Against Valibot.** On Node 24 afora is faster in all 14 cases, by 1.08x to 3.7x outside the valid union (15x); on Node 22 in 12 of them, Valibot being ahead by 4% to 9% on the invalid flat objects. On Bun it is the other way: Valibot is ahead in 10 of them, by 3% to 27% on the small objects and the invalid inputs, by 1.4x on the valid API body and by 2x on the valid nested object and the valid list; afora is ahead on the deep object (1.4x to 1.5x) and the union (2.2x to 3x).
- **Against Effect Schema, Joi and Yup.** Faster in every case: 1.7x to 5.1x Effect Schema, 4.2x to 15x Joi and 11x to 122x Yup outside the union, and up to 14x, 109x and 137x on the union.
- **Against ArkType.** Faster wherever a value is transformed or rejected, by 4.2x to 26x, because its morphs and its errors take a slower path. With nothing to transform and a valid value, ArkType is 1.9x to 2.8x faster than afora, and 2.8x on the valid union on Bun.
- **Floor.** The checkers that compile and do not transform (TypeBox, Ajv, Typia) are 3x to 7x faster than afora on a valid small object (down to 1.3x on the valid union on Node), and 5x to 50x on the larger ones. afora builds on TypeBox. On invalid input afora is 4.3x to 19x faster than TypeBox `Errors`, and Ajv stays 5x to 11x ahead.
- **Records and entities.** `Record.safeParse`, which also creates the instance, takes 1.0x to 1.9x the time of `blueprint.safeParse` on Bun and up to 3.7x on Node. `Entity.safeParse` also makes an id and the time stamps, only once the rest of the value is valid: 1.0x to 1.7x `blueprint.safeParse` on the larger objects on Bun (up to 3.1x on Node), and 2.3x to 3.9x on the small ones (up to 5.7x on Node), where making them is most of its time. `Entity.safeParse (a stored row)` is an entity read back from a repository, with its `id` and `createdAt` given and checked. A `date-time` or `date` string in the form `toISOString` writes is checked without TypeBox's regular expressions (anything else is left to TypeBox, so the same strings are accepted), which is most of what a stored row used to cost. A blueprint whose fields only check their value against a schema, with no handler, is checked by one compiled check of the whole value once it has parsed a few values. `new Record(value)` throws on invalid input, which costs an exception with its trace (up to 6x `blueprint.safeParse` on Bun and 17.5x on Node); use `safeParse` where invalid input is expected.
- **Bundle and cold start.** Validating one object bundles to 190 kB minified and 54 kB gzipped (Zod 4: 87 kB and 25 kB, Valibot: 1.7 kB gzipped) and takes 15 ms to load, build and run once in a new Node process (18 ms on Bun; Zod 4: about 9 ms). Most of it is TypeBox, its schemas and its formats, and the properties of the Std catalog: a bundler that drops unused modules already leaves out records, entities, repositories and use cases. The same file importing from `@afora/core/client`, the entry for interfaces that reaches none of those modules, is no smaller: both measured 209 kB minified and 60.0 kB gzipped in November 2026, on a newer version than the numbers above.
- **A plain blueprint.** `blueprintOf((ctx) => ({ name: ctx.string }))` and one `safeParse`, bundled for the browser (minified, `NODE_ENV=production`), weighs 190 kB minified and 57.4 kB gzipped (December 2026; 210 kB and 60.4 kB before #235). Every Std member is still in `ctx`, so its classes are in the bundle, but two costs are gone: `Slug` makes its slugs itself, with slugify's character map reduced to what its strict mode keeps (2.8 kB minified, where slugify took 8.3 kB; a test compares the two on every character of the BMP), and `ctx.schema` and `jsonOf` hold the one meta-schema they check against, JSON Schema draft 2020-12, instead of TypeBox's `Meta`, which brings six (6.2 kB minified, where `Meta` took 20.4 kB). The rest is mostly TypeBox, and part of it any compiled validator takes, whatever afora does: the compiler imports TypeBox's `schema` index, which lists the meta-schemas (they are tree-shaken to 0 bytes), and its format registry, which registers every format as it loads, the URI and IDNA checks included (about 10 kB minified). An entry of only `typebox/compile` and one `Type.Object` weighs 125 kB minified and 34.5 kB gzipped. `bun run bench:guard` holds the plain blueprint under 58.5 kB gzipped and `@afora/core/client` under 59 kB (57.4 kB measured; `SIZE_LIMITS` in `bench/guard.limits.ts`), and `tests/bundle-size` checks on `dist/` that the browser bundle stays under 58.5 kB, that slugify and TypeBox's meta-schemas put no byte in it, and that the URI and IDNA formats do not grow.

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
