/**
 * `@afora/embed-local`: an embedder of `@afora/rag` that runs on the machine.
 * Experimental. The one for Ollama is in `@afora/embed-local/ollama`.
 */
export {
	EmbedderUnavailable,
	EmbeddingRequestFailed,
	InvalidEmbedder,
	ModelDownloadFailed,
	ModelFileMismatch,
	ModelNotDownloaded,
} from "./exceptions";
export {
	type LocalEmbedder,
	type LocalEmbedderOptions,
	localEmbedder,
} from "./local";
