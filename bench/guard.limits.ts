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
		limit: 2.2,
		why: "A valid entity makes a UUID v7 and a time stamp and keeps four more keys than the record (about 1.5x to 1.9x here); the limit is that plus noise.",
	},
	"no-transform valid": {
		limit: 3.5,
		why: "Zod 4 is at its fastest here (250 to 400 ns) while the entity pays a fixed cost for its identity (two reads of the clock, a UUID v7) and its four keys, and that cost does not follow the speed of the CPU: on GitHub runners it is about 720-790 ns whether Zod 4 takes 255 ns or 330 ns, and about 1,000 ns where Zod 4 takes 400 ns. So the ratio depends on the kind of runner, each steady within a job: 2.1x-2.3x, 2.4x-2.65x and 2.75x-3.0x (nine jobs, November 2026; 2.1x-2.3x on an Apple M2). The limit is the highest, 3.0x, plus 15% for noise. What it lets through: a slowdown of up to 1.5x-1.6x on the runners at 2.1x-2.3x, 1.3x-1.45x at 2.4x-2.65x, 1.15x-1.25x at 2.75x-3.0x. Its ratio to `blueprint.safeParse` would not hold it closer, since the blueprint follows the CPU and the entity's identity does not (4.2x to 5.6x across the same runners), and nor would its ratio to `Record.safeParse` (2.5x to 2.8x).",
	},
	"no-transform invalid": {
		limit: 2.3,
		why: "A small object that fails: the cost is the exception-free rejection both pay, with the entity's four extra keys (about 1.6x).",
	},
	"afora-blueprint": {
		gzip: 45_000,
		why: "`blueprintOf` from `@afora/core` with `ctx.string` and nothing else: the heavy members of `Std` (slug, url, schema, the URI/IDNA formats, TypeBox's meta-schemas) load lazily, so they are not in it (#235). `tests/bundle-size` checks the same on `dist/`.",
	},
};

/**
 * The most a bundle of `entries/` may weigh, gzipped, in bytes (`size.ts`
 * bundles it minified, by itself). A limit is where the bundle is, plus room
 * for small changes; it is raised only for code that is wanted, with the
 * reason written next to it.
 */
export const SIZE_LIMITS: Record<string, { gzip: number; why: string }> = {
	"afora-client": {
		gzip: 62_000,
		why: "`@afora/core/client` validating the flat object: 209 kB minified and 60.0 kB gzipped (November 2026), about 154 kB of it TypeBox and its formats; the limit is that plus 2 kB. A module only a server runs (records, entities, repositories, use cases, outputs) is kept out by `src/client.test.ts`, not by this limit.",
	},
	"afora-blueprint": {
		gzip: 45_000,
		why: "`blueprintOf` from `@afora/core` with `ctx.string` and nothing else: the heavy members of `Std` (slug, url, schema, the URI/IDNA formats, TypeBox's meta-schemas) load lazily, so they are not in it (#235). `tests/bundle-size` checks the same on `dist/`.",
	},
};
