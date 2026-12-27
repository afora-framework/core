type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** What an output that ends in the `messages` sink reads, and what each message runs. */
export interface MessagesView {
	readonly queue?: string;
	readonly operation?: string;
	/** From where in the message each key of the input comes; `"function"` when code makes it. */
	readonly input?: Json | "function";
	readonly context?: Json;
}

/** The view of the options of a `messages` sink, the same from a spec and from an application. */
export function messagesViewOf(options: Json, hooks: boolean): MessagesView {
	const { queue, operation, input, context } = options;
	const converted =
		hooks ||
		(isObject(input) &&
			Object.keys(input).length === 1 &&
			typeof input.import === "string" &&
			input.import.includes("#"));
	return {
		...(typeof queue === "string" ? { queue } : {}),
		...(typeof operation === "string" ? { operation } : {}),
		...(converted
			? { input: "function" as const }
			: isObject(input)
				? { input }
				: {}),
		...(isObject(context) ? { context } : {}),
	};
}

/** Who the messages run as, in the words of `authentication`. */
export function messagesCallerOf({ principal }: Json): string {
	if (!isObject(principal)) return "none: a message has no user";
	const scopes = Array.isArray(principal.scopes) ? principal.scopes : [];
	return `every message runs as "${String(principal.subject)}"${scopes.length > 0 ? `, with ${scopes.join(", ")}` : ""}`;
}
