/**
 * `@afora/mvc/experimental`: what may still change before it is promoted to
 * `@afora/mvc`. Each export says when it is promoted.
 */

// promote when: one view host outside this repository (over React, Vue or
// Svelte, say) passes `viewHostContract` from `@afora/mvc/testing`.
export type { ViewHost } from "./types";
