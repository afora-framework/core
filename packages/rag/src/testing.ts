/** `@afora/rag/testing`: what tests of retrieval use in place of a model. */

// promote when: tests outside this repository use it, and the vectors it
// gives have not changed for one minor release.
export { fakeEmbedder } from "./fake-embedder";
