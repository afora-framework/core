/**
 * `@afora/mvc/experimental`: what may still change before it is promoted to
 * `@afora/mvc`. Each export says when it is promoted.
 */

// promote when: one view host outside this repository (over React, Vue or
// Svelte, say) passes `viewHostContract` from `@afora/mvc/testing`. `mount`
// and `ViewHost` are promoted together: `mount` takes a `ViewHost`.
export { mount } from "./mount";
// promote when: with `mount`, above.
export type { ViewHost } from "./types";
