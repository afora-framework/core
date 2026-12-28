/**
 * `@afora/embed-local/ollama`: an embedder over a server of Ollama. Experimental.
 */
import type { Embedder } from "@afora/rag/experimental";
import { EmbeddingRequestFailed, InvalidEmbedder } from "./exceptions";

const SOURCE = "ollamaEmbedder";
const BATCH = 32;
const DEFAULT_URL = "http://127.0.0.1:11434";
const DEFAULT_TIMEOUT_MS = 120_000;
/** Far past 32 vectors of any model. */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

/** What {@link ollamaEmbedder} takes. */
export interface OllamaEmbedderOptions {
	/** The model, as `ollama pull` names it. */
	readonly model: string;
	/** The numbers of a vector of that model: a store asks before any text. */
	readonly dimensions: number;
	/** `http://127.0.0.1:11434` by default. */
	readonly baseUrl?: string;
	/** What goes before a text that is asked (`as: "query"`); empty by default. */
	readonly queryPrefix?: string;
	/** What goes before a text that is indexed; empty by default. */
	readonly documentPrefix?: string;
	/** How long a request may take, 120,000 by default. */
	readonly timeoutMs?: number;
}

const invalid = (reason: string) =>
	new InvalidEmbedder({ source: SOURCE, details: { reason } });

const failed = (reason: string, cause?: unknown) =>
	new EmbeddingRequestFailed({ source: SOURCE, details: { reason }, cause });

const positive = (value: number) => Number.isSafeInteger(value) && value > 0;

function endpointOf(baseUrl: string): string {
	let url: URL | undefined;
	try {
		url = new URL(baseUrl);
	} catch {
		url = undefined;
	}
	if (
		!url ||
		!["http:", "https:"].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.search ||
		url.hash
	) {
		throw invalid(
			"baseUrl must be an http or https URL, with no user, query or fragment",
		);
	}
	return `${url.origin}${url.pathname.replace(/\/*$/, "")}/api/embed`;
}

async function bodyOf(response: Response): Promise<string> {
	const decoder = new TextDecoder();
	let received = 0;
	let body = "";
	for await (const chunk of response.body ?? []) {
		received += chunk.length;
		if (received > MAX_BODY_BYTES) {
			throw failed(`the answer is larger than ${MAX_BODY_BYTES} bytes`);
		}
		body += decoder.decode(chunk, { stream: true });
	}
	return body + decoder.decode();
}

/**
 * An embedder over a server of Ollama, one you run. Its `name` is
 * `ollama:<model>`, followed by the two prefixes when one is given: a model
 * pulled again under the same name is taken for the same one, so rebuild the
 * index after you change it.
 *
 * The texts are sent with their prefix, 32 to a request, to
 * `<baseUrl>/api/embed`; a redirect is refused.
 *
 * @experimental
 */
export function ollamaEmbedder({
	model,
	dimensions,
	baseUrl = DEFAULT_URL,
	timeoutMs = DEFAULT_TIMEOUT_MS,
	queryPrefix = "",
	documentPrefix = "",
}: OllamaEmbedderOptions): Embedder {
	if (typeof model !== "string" || !model) {
		throw invalid("model must be the name of a model");
	}
	if (!positive(dimensions)) {
		throw invalid("dimensions must be a positive integer");
	}
	if (!positive(timeoutMs)) {
		throw invalid("timeoutMs must be a positive integer");
	}
	if (typeof queryPrefix !== "string" || typeof documentPrefix !== "string") {
		throw invalid("queryPrefix and documentPrefix must be strings");
	}
	const prefixes = { query: queryPrefix, document: documentPrefix };
	const scheme =
		queryPrefix || documentPrefix
			? `:prefixes=${JSON.stringify([queryPrefix, documentPrefix])}`
			: "";
	const endpoint = endpointOf(baseUrl);

	async function request(input: string[]): Promise<number[][]> {
		let body: string;
		try {
			const response = await fetch(endpoint, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ model, input }),
				redirect: "error",
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (!response.ok) {
				await response.body?.cancel();
				throw failed(`${endpoint} answered ${response.status}`);
			}
			body = await bodyOf(response);
		} catch (error) {
			if (error instanceof EmbeddingRequestFailed) throw error;
			throw failed(
				`${endpoint} was not reached (${error instanceof Error ? error.message : error})`,
				error,
			);
		}
		let embeddings: unknown;
		try {
			embeddings = (JSON.parse(body) as { embeddings?: unknown }).embeddings;
		} catch (error) {
			throw failed("the answer is not JSON", error);
		}
		if (
			!Array.isArray(embeddings) ||
			embeddings.length !== input.length ||
			!embeddings.every(
				(vector) =>
					Array.isArray(vector) &&
					vector.length === dimensions &&
					vector.every((value) => Number.isFinite(value)),
			)
		) {
			throw failed(
				`expected ${input.length} vectors of ${dimensions} numbers: check the model and its dimensions`,
			);
		}
		return embeddings as number[][];
	}

	return {
		name: `ollama:${model}${scheme}`,
		dimensions,
		async embed(texts, { as = "document" } = {}) {
			const sent = texts.map((text) => prefixes[as] + text);
			const vectors: number[][] = [];
			for (let from = 0; from < sent.length; from += BATCH) {
				vectors.push(...(await request(sent.slice(from, from + BATCH))));
			}
			return vectors;
		},
	};
}
