import { ExceptionLayers, exceptionOf } from "@afora/core";

interface Reason {
	readonly reason: string;
}

/** Options an embedder cannot be made with; `reason` says which. */
export const InvalidEmbedder = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidEmbedder",
	message: ({ reason }: Reason) => `Invalid embedder: ${reason}`,
});

/** The files of the model are not in the cache, and nothing was downloaded. */
export const ModelNotDownloaded = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelNotDownloaded",
	message: ({
		model,
		folder,
		command,
	}: {
		readonly model: string;
		readonly folder: string;
		readonly command: string;
	}) =>
		`The model "${model}" is not in "${folder}". Call download() on the embedder, or run: ${command}`,
});

/** A download that did not end: no network, or the server refused. */
export const ModelDownloadFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelDownloadFailed",
	message: ({ reason }: Reason) =>
		`The model could not be downloaded: ${reason}`,
});

/** A file that is not the one expected, by its size or its hash. */
export const ModelFileMismatch = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "ModelFileMismatch",
	message: ({ file }: { readonly file: string }) =>
		`"${file}" is not the file expected: its size or its hash differs. Delete it and download again.`,
});

/** The package that runs the model is missing, or cannot load it. */
export const EmbedderUnavailable = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "EmbedderUnavailable",
	message: ({ reason }: Reason) => `The embedder cannot run: ${reason}`,
});

/** A server of embeddings that did not answer with the vectors asked for. */
export const EmbeddingRequestFailed = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "EmbeddingRequestFailed",
	message: ({ reason }: Reason) => `The embeddings request failed: ${reason}`,
});
