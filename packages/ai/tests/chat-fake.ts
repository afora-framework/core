/**
 * Exchanges in the chat completions format, written from the documented
 * shapes of OpenRouter: they are simulated, not recorded from a service.
 */
export const KEY = "sk-or-marked-key-0000";
export const MODEL = "vendor/model-small";

/** A request as it left the adapter. */
interface Sent {
	readonly url: string;
	readonly headers: Readonly<Record<string, string>>;
	readonly redirect: string | undefined;
	// biome-ignore lint/suspicious/noExplicitAny: the body of a request, read by the tests
	readonly body: any;
	readonly signal: AbortSignal | undefined;
}

export type Answer = (sent: Sent, at: number) => Response | Promise<Response>;

/** A `fetch` that answers from `answers`, one per request, and keeps each request. */
export function fakeFetch(...answers: (Answer | Response)[]) {
	const sent: Sent[] = [];
	const fetch = async (url: string, init: RequestInit) => {
		const request: Sent = {
			url,
			headers: init.headers as Record<string, string>,
			redirect: init.redirect,
			body: JSON.parse(init.body as string),
			signal: init.signal ?? undefined,
		};
		sent.push(request);
		const answer = answers[sent.length - 1];
		if (answer === undefined) throw new Error("The script ran out.");
		return typeof answer === "function"
			? answer(request, sent.length - 1)
			: answer;
	};
	return { fetch, sent };
}

export const USAGE = { prompt_tokens: 10, completion_tokens: 5, cost: 0.0012 };

export const call = (id: string, name: string, args: string) => ({
	id,
	type: "function",
	function: { name, arguments: args },
});

/** A completion without a stream. */
export function completion(
	message: object,
	finishReason = "stop",
	usage: object = USAGE,
	model = MODEL,
): Response {
	return Response.json({
		id: "gen-01",
		object: "chat.completion",
		model,
		choices: [
			{
				index: 0,
				finish_reason: finishReason,
				message: { role: "assistant", content: null, ...message },
			},
		],
		usage,
	});
}

export const chunk = (
	delta: object,
	finishReason: string | null = null,
	more: object = {},
) => ({
	id: "gen-01",
	object: "chat.completion.chunk",
	model: MODEL,
	choices: [{ index: 0, delta, finish_reason: finishReason }],
	...more,
});

/** The last chunks: why it ended, then the usage. */
export const end = (finishReason = "stop", usage: object = USAGE) => [
	chunk({}, finishReason),
	{ id: "gen-01", model: MODEL, choices: [], usage },
];

/** The events of `chunks`, with a comment to keep the connection, and `[DONE]`. */
export const sseOf = (chunks: readonly object[], done = true) =>
	[
		": OPENROUTER PROCESSING\n\n",
		...chunks.map((data) => `data: ${JSON.stringify(data)}\n\n`),
		done ? "data: [DONE]\n\n" : "",
	].join("");

/** A stream of `body`, in pieces of `size` bytes. */
export function streamed(body: string, size = 64): Response {
	const bytes = new TextEncoder().encode(body);
	let at = 0;
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(controller) {
				if (at >= bytes.length) return controller.close();
				controller.enqueue(bytes.slice(at, at + size));
				at += size;
			},
		}),
		{ headers: { "content-type": "text/event-stream" } },
	);
}

/** An error of the API, with the status of HTTP. */
export function apiError(
	status: number,
	type: string,
	headers: Record<string, string> = {},
): Response {
	return Response.json(
		{
			error: {
				code: status,
				message: "A message that quotes the request.",
				metadata: { error_type: type },
			},
		},
		{ status, headers },
	);
}

/** The documented chunk of an error in the middle of a stream. */
export const errorChunk = (code: number, type: string) => ({
	...chunk({ content: "" }, "error"),
	error: {
		code,
		message: "A message that quotes the request.",
		metadata: { error_type: type },
	},
});
