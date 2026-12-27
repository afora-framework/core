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

/** The topics after whose events a client that follows a query reads it again. */
export interface LiveView {
	readonly topics: readonly unknown[];
	/** Derived by the application: not in its `afora.json`. */
	readonly derived?: true;
}

/** The `live` of a use case; nothing when it has none. */
export function liveViewOf(useCase: { readonly live?: unknown } | undefined): {
	readonly live?: LiveView;
} {
	const live = useCase?.live as Json | null | undefined;
	return Array.isArray(live?.topics)
		? {
				live: {
					topics: live.topics,
					...(live.derived === true ? { derived: true as const } : {}),
				},
			}
		: {};
}
