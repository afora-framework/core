import { InvalidModelDeclaration } from "./exceptions";
import { modelOf, ownErrors } from "./model";
import type {
	ModelBudget,
	ModelCaller,
	ModelCallerLimits,
	ModelReply,
	ModelRequest,
	ModelService,
	ModelToolCall,
	ModelUsage,
} from "./types";

/**
 * What the fake model does with one request: a text, a value sent as JSON
 * text, tools it asks for, a refusal, an answer cut at its limit, an error of
 * the transport, or `hang`, which gives its text and then nothing until the
 * call is aborted. `usage` is 10 input and 5 output tokens when left out.
 */
export type FakeReply = { readonly usage?: ModelUsage } & (
	| { readonly text: string; readonly hang?: undefined }
	| { readonly output: unknown }
	| {
			readonly toolCalls: readonly ModelToolCall[];
			readonly text?: string;
	  }
	| { readonly refusal: true }
	| { readonly cut: true; readonly text?: string }
	| { readonly error: unknown }
	| { readonly hang: true; readonly text?: string }
);

/** The replies of a fake model, one per request, or what makes each of them. */
export type FakeScript<Alias extends string = string> =
	| readonly FakeReply[]
	| ((request: ModelRequest<Alias>) => FakeReply | Promise<FakeReply>);

/** What `fakeModel` takes besides its script. */
export interface FakeModelOptions<Alias extends string = string> {
	/** The aliases it has. `fast` and `careful` by default. */
	readonly models?: readonly Alias[];
	/** As in `modelOf`. */
	readonly limits?: ModelCallerLimits;
	readonly budget?: ModelBudget;
	readonly scope?: ModelCaller;
}

/** A fake model, with what was asked of it. */
export interface FakeModel<Alias extends string = string>
	extends ModelService<Alias> {
	/** Every request, in order. `entry` is the alias. */
	readonly requests: readonly ModelRequest<Alias>[];
}

const USAGE: ModelUsage = { inputTokens: 10, outputTokens: 5 };
const PIECES = 4;

/** An error of the script itself, which the model lets through as it is. */
function scriptError(reason: string) {
	const error = new InvalidModelDeclaration({
		source: "fakeModel",
		details: { reason },
	});
	ownErrors.add(error);
	return error;
}

/** `text` in about four pieces, never inside a character. */
function piecesOf(text: string): string[] {
	const characters = Array.from(text);
	const size = Math.max(1, Math.ceil(characters.length / PIECES));
	const pieces: string[] = [];
	for (let at = 0; at < characters.length; at += size) {
		pieces.push(characters.slice(at, at + size).join(""));
	}
	return pieces;
}

/** Rejects when `signal` aborts, and never settles otherwise. */
const hung = (signal: AbortSignal | undefined) =>
	new Promise<never>((_, reject) => {
		if (signal?.aborted) return reject(signal.reason);
		signal?.addEventListener("abort", () => reject(signal.reason), {
			once: true,
		});
	});

function replyOf(given: FakeReply, model: string): ModelReply {
	const base = {
		text: "",
		toolCalls: [],
		model,
		usage: given?.usage ?? USAGE,
		end: "stop" as const,
	};
	if ("error" in (given ?? {})) throw (given as { error: unknown }).error;
	if ("toolCalls" in given) {
		const { toolCalls, text = "" } = given;
		return { ...base, text, toolCalls, end: "tools" };
	}
	if ("refusal" in given) return { ...base, end: "refusal" };
	if ("cut" in given) {
		return { ...base, text: given.text ?? "", end: "length" };
	}
	if ("output" in given) {
		return { ...base, text: JSON.stringify(given.output) };
	}
	return { ...base, text: "text" in given ? (given.text ?? "") : "" };
}

const KINDS = [
	"text",
	"output",
	"toolCalls",
	"refusal",
	"cut",
	"error",
	"hang",
];

/**
 * A model that answers from a script, for tests without a network. It is a
 * backend of `modelOf`, so what a call may ask and how it ends are those of a
 * real model. A script that runs out fails the call, and says so.
 *
 * @example
 * ```ts
 * import { fakeModel } from "@afora/ai/testing";
 *
 * const model = fakeModel([{ text: "Paris." }]);
 * const { text } = await model.generate({
 * 	model: "fast",
 * 	messages: [{ role: "user", content: "Capital of France?" }],
 * });
 * model.requests.length; // 1
 * ```
 *
 * @experimental
 */
export function fakeModel<Alias extends string = "fast" | "careful">(
	script: FakeScript<Alias>,
	options: FakeModelOptions<Alias> = {},
): FakeModel<Alias> {
	const aliases = options.models ?? (["fast", "careful"] as Alias[]);
	const requests: ModelRequest<Alias>[] = [];

	/** The reply of the script to `request`. */
	async function next(request: ModelRequest<Alias>): Promise<FakeReply> {
		requests.push({ ...request, messages: [...request.messages] });
		const at = requests.length;
		const given =
			typeof script === "function" ? await script(request) : script[at - 1];
		if (given === undefined && typeof script !== "function") {
			const count = `${script.length} ${script.length === 1 ? "reply" : "replies"}`;
			throw scriptError(
				`The script of fakeModel has ${count} and ran out at request ${at}.`,
			);
		}
		if (!KINDS.some((kind) => kind in Object(given))) {
			throw scriptError(
				`What the script of fakeModel gave for request ${at} is not a reply.`,
			);
		}
		return given as FakeReply;
	}

	const { limits, budget, scope } = options;
	const model = modelOf<Alias, Alias>({
		name: "fake",
		...(limits === undefined ? {} : { limits }),
		...(budget === undefined ? {} : { budget }),
		...(scope === undefined ? {} : { scope }),
		models: Object.fromEntries(
			aliases.map((alias) => [alias, alias]),
		) as Record<Alias, Alias>,
		backend: {
			async request(request) {
				const given = await next(request);
				if ("hang" in given && given.hang) return hung(request.signal);
				return replyOf(given, `fake-${request.entry}`);
			},
			async *stream(request) {
				const given = await next(request);
				if ("hang" in given && given.hang) {
					for (const text of piecesOf(given.text ?? "")) yield { text };
					await hung(request.signal);
				}
				const reply = replyOf(given, `fake-${request.entry}`);
				for (const text of piecesOf(reply.text)) yield { text };
				yield { reply };
			},
		},
	});
	return Object.freeze({ ...model, requests });
}
