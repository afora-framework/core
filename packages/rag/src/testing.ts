/**
 * `@afora/rag/testing`: the fake embedder, and the contract kits that a vector
 * store or an embedder runs.
 */

// promote when: with `Embedder`: an embedder over a real model passes it.
export {
	type EmbedderContractOptions,
	embedderContract,
} from "./embedder-contract";
// promote when: tests outside this repository use it, and the vectors it
// gives have not changed for one minor release.
export { type FakeEmbedder, fakeEmbedder } from "./fake-embedder";
// promote when: with `VectorStore`: a store outside this package passes it.
export {
	type VectorStoreContractOptions,
	vectorStoreContract,
} from "./vector-store-contract";
