/**
 * `@afora/vector-sqlite`: a vector store of `@afora/rag` in a SQLite file,
 * with the `sqlite-vec` extension. Experimental.
 */
export { InvalidVectorStore, VectorStoreUnavailable } from "./exceptions";
export {
	type SqliteVectorStore,
	type SqliteVectorStoreOptions,
	sqliteVectorStore,
} from "./store";
