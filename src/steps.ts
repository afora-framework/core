/**
 * `@afora/core/steps`: runs the steps of a use case on a step engine,
 * `@esteira/core`. It is the only entry that loads the engine, so an
 * application that does not import it does not ship it. See "Running on the
 * step engine" in `docs/use-cases.md`.
 */
export { stepsOf } from "./core/steps-engine/steps-of";
