type Json = Record<string, unknown>;

/** A route of an output that answers with a stream of events. */
export interface StreamView {
	readonly path: string;
	readonly topics: readonly unknown[];
	readonly publisher?: unknown;
	readonly access: unknown;
	/** Its `authorize` is code: given in the hooks of the stage. */
	readonly hooks?: true;
}

/** The `streams` of an output, from its `sse` stages; nothing when it has none. */
export function streamsViewOf(
	stages: readonly {
		readonly name?: string;
		readonly options?: Json;
		readonly hooks?: true;
	}[],
): { readonly streams?: readonly StreamView[] } {
	const streams = stages.flatMap(({ name, options = {}, hooks }) =>
		name === "sse" && typeof options.path === "string"
			? [
					{
						path: options.path,
						topics: Array.isArray(options.topics) ? options.topics : [],
						publisher: options.publisher,
						access: options.access ?? "any authenticated caller",
						...(hooks === true ? { hooks } : {}),
					},
				]
			: [],
	);
	return streams.length > 0 ? { streams } : {};
}
