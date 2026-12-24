// The most `blueprint.safeParse` may take in a case, as a multiple of Zod 4
// `safeParse` on the same case. A limit is where afora is, plus room for the
// noise of a shared CI runner; it is not room for a regression. It is only
// raised for a cost that is wanted, and the reason is written next to it.

/** For a case with no entry below: afora is at or below Zod 4, and 15% is noise. */
export const GUARD_DEFAULT = 1.15;

export const GUARD_LIMITS: Record<string, { limit: number; why: string }> = {};

/**
 * The same for `Entity.safeParse` (a class extending `entityOf(...)`, which
 * also makes an id and a time stamp for a value that has none), as a multiple
 * of Zod 4 `safeParse` on the same case. Its own default, since it does more.
 */
export const ENTITY_DEFAULT = 2;

export const ENTITY_LIMITS: Record<string, { limit: number; why: string }> = {
	"flat valid": {
		limit: 2.91,
		why: "A valid entity makes a UUID v7 and a time stamp and keeps four more keys than the record, a cost that does not follow the speed of the CPU, so the ratio depends on the kind of runner. In 289 jobs on GitHub runners (December 2026), the first timing of each job: AMD EPYC 7763 1.71x-2.0x (68 jobs), EPYC 9V74 1.87x-2.14x (67), EPYC 9V45 2.0x-2.52x (63, 34 of them over the former limit of 2.2x), Intel Xeon 6975P-C 1.72x-2.02x (36), Xeon Platinum 8573C 1.81x-2.01x (30), Xeon 6973P-C 1.77x-2.08x (15), Xeon Platinum 8370C 1.71x-1.99x (10); 1.81x on an Apple M2. The limit is the highest of all timings, 2.53x (EPYC 9V45), plus 15% for noise. It lets through a slowdown of 1.15x-1.45x on the EPYC 9V45 and of 1.36x-1.7x elsewhere: the comparison with the base is what holds `Entity.safeParse` to 1.2x (`COMPARE_LIMITS`).",
	},
	"no-transform valid": {
		limit: 3.5,
		why: "Zod 4 is at its fastest here (250 to 400 ns) while the entity pays a fixed cost for its identity (two reads of the clock, a UUID v7) and its four keys, and that cost does not follow the speed of the CPU: on GitHub runners it is about 720-790 ns whether Zod 4 takes 255 ns or 330 ns, and about 1,000 ns where Zod 4 takes 400 ns. So the ratio depends on the kind of runner, each steady within a job: 2.1x-2.3x, 2.4x-2.65x and 2.75x-3.0x (nine jobs, November 2026; 2.1x-2.3x on an Apple M2). The limit is the highest, 3.0x, plus 15% for noise. What it lets through: a slowdown of up to 1.5x-1.6x on the runners at 2.1x-2.3x, 1.3x-1.45x at 2.4x-2.65x, 1.15x-1.25x at 2.75x-3.0x. Its ratio to `blueprint.safeParse` would not hold it closer, since the blueprint follows the CPU and the entity's identity does not (4.2x to 5.6x across the same runners), and nor would its ratio to `Record.safeParse` (2.5x to 2.8x).",
	},
	"no-transform invalid": {
		limit: 2.3,
		why: "A small object that fails: the cost is the exception-free rejection both pay, with the entity's four extra keys (about 1.6x).",
	},
};

/**
 * The rows of the comparison with the base (`compare.ts`) that fail it, each
 * with the most it may take as a multiple of the same row on the base. Both
 * sides run on one machine, so what a runner adds to a ratio against Zod 4
 * does not move these.
 */
export const COMPARE_LIMITS: Record<string, number> = {
	"afora blueprint.safeParse": 1.1,
	// In 255 jobs on Linux x64 (3,570 rows, December 2026) a row was at 1.23x
	// once and at 1.15x or less otherwise; 1.2x still fails a slowdown of 1.3x.
	"afora Entity.safeParse": 1.2,
};

/**
 * The limit that holds the row `name` on `platform` (`process.platform`), or
 * `undefined` for a row that is only shown. `Entity.safeParse` is held on
 * Linux alone: in 217 jobs on macOS ARM64, 23 had a row of it over 1.2x.
 */
export const compareLimitOf = (
	name: string,
	platform: string,
): number | undefined =>
	name === "afora Entity.safeParse" && platform !== "linux"
		? undefined
		: COMPARE_LIMITS[name];

/**
 * The most a bundle of `entries/` may weigh, gzipped, in bytes (`size.ts`
 * bundles it minified, by itself). A limit is where the bundle is, plus room
 * for small changes; it is raised only for code that is wanted, with the
 * reason written next to it.
 */
export const SIZE_LIMITS: Record<string, { gzip: number; why: string }> = {
	"afora-client": {
		gzip: 60_000,
		why: "`@afora/core/client` validating the flat object: 57.4 kB gzipped (December 2026, from 60.0 kB once `Slug` stopped using slugify and `ctx.schema` held only the draft 2020-12 meta-schema, #235), most of it TypeBox and its formats; the limit is that plus about 1.6 kB. A module only a server runs (records, entities, repositories, use cases, outputs) is kept out by `src/client.test.ts`, not by this limit. Raised from 59 kB for the host check of `Url.with({ hosts: \"public\" })`, which is part of `Url` (about 0.8 kB, #275): 59.6 kB measured.",
	},
	"afora-aot": {
		gzip: 8_000,
		why: "A validator `afora-codegen validators` writes for the flat object, with the runtime it shares (`bench/aot/generated`, from `bench/aot/afora.json`): 7.2 kB gzipped (December 2026, #301), with no byte of TypeBox or of `@afora/core`. The runtime is about 7 kB of that and is paid once: every step and format of the Std properties is in it, the character map of `toSlug` most of it, since a validator names its steps in data, not in code. Each validator adds about 0.2 kB (this one, three fields) to 1.1 kB (`afora-aot-realistic`). The limit is the measure plus about 0.8 kB.",
	},
	"afora-aot-realistic": {
		gzip: 10_000,
		why: "The validator of a realistic form, `Everything` of the codegen fixtures (forty fields: every Std property, money, files, enums, lists with bounds, a nested blueprint, a variant and a list of variants; `bench/aot/realistic`), with the runtime: 8.3 kB gzipped (December 2026, #301), the runtime's 7 kB and 1.1 kB for the validator. The limit is the 10 kB #301 sets for a client entry.",
	},
	"afora-blueprint": {
		gzip: 60_000,
		why: "`blueprintOf` from `@afora/core` with `ctx.string` and nothing else: 57.4 kB gzipped (December 2026, from 60.4 kB), with no byte of slugify or of TypeBox's six meta-schemas (#235); the limit is that plus about 1.1 kB. What is left is mostly TypeBox's compiler and the formats its registry loads with it (the URI and IDNA ones included), which any compiled validator takes. `tests/bundle-size` checks the same on `dist/`, for the browser. Raised from 58.5 kB for the demo value `Property.with` brings within the new constraints (about 0.6 kB, #381): 58.7 kB measured. Raised from 59 kB for the host check of `Url.with({ hosts: \"public\" })` (about 0.8 kB, #275): 59.5 kB measured.",
	},
};
