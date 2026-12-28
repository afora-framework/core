import {
	type AnyBlueprint,
	type Issue,
	type IssueCode,
	toOpenAPI,
} from "@afora/core";
import type { ModelIssue, ModelMessage } from "./types";

/** How many issues are told to the model. */
const TOLD = 20;

const FENCE = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/;

/** What an error says of each code: never a message that may quote a value. */
const MESSAGES: Readonly<Record<IssueCode | "invalid_json", string>> = {
	invalid_json: "is not JSON",
	required: "is required",
	invalid_type: "has the wrong type",
	invalid_value: "is not a valid value",
	private_host: "must be a public address",
	undeclared_key: "is a key that is not declared",
	too_few_items: "has too few items",
	too_many_items: "has too many items",
	not_record: "is not a valid record",
};

/** An answer the output refused: as the model may be told, and as an error may keep it. */
interface Refused {
	readonly told: readonly ModelIssue[];
	readonly kept: readonly ModelIssue[];
}

/** An output blueprint, ready to ask for and to check. */
export interface OutputShape {
	/** The JSON Schema of what the blueprint takes. */
	readonly schema: object;
	/** The value of `text`, or why the blueprint refuses it. */
	read(text: string): { readonly value: unknown } | Refused;
}

/** The names of the properties of `schema`, at any depth. */
function namesOf(schema: unknown, names = new Set<string>()): Set<string> {
	if (typeof schema !== "object" || schema === null) return names;
	const { properties } = schema as { readonly properties?: unknown };
	if (typeof properties === "object" && properties !== null) {
		for (const name of Object.keys(properties)) names.add(name);
	}
	for (const item of Object.values(schema)) namesOf(item, names);
	return names;
}

/** `output` as a shape; `undefined` when it is not a blueprint. */
export function outputShapeOf(output: AnyBlueprint): OutputShape | undefined {
	if (typeof output?.safeParse !== "function") return undefined;
	const schema = toOpenAPI(output, { input: true }) as object;
	const names = namesOf(schema);

	/** `issue` without what the model wrote: its message, and a key of its own. */
	const keptOf = ({ path, code }: ModelIssue): ModelIssue => ({
		path: path.map((key) =>
			typeof key === "number" || names.has(key) ? key : "*",
		),
		code,
		message: MESSAGES[code as keyof typeof MESSAGES] ?? "is not valid",
	});
	const refused = (told: readonly ModelIssue[]): Refused => ({
		told,
		kept: told.map(keptOf),
	});

	return {
		schema,
		read(text) {
			const trimmed = text.trim();
			let given: unknown;
			try {
				given = JSON.parse(FENCE.exec(trimmed)?.[1] ?? trimmed);
			} catch {
				return refused([
					{ path: [], code: "invalid_json", message: "is not JSON" },
				]);
			}
			const result = output.safeParse(given);
			if (!result.issues) return { value: result.value };
			return refused(
				(result.issues as readonly Issue[]).map(({ path, code, message }) => ({
					path: path as (string | number)[],
					code,
					message,
				})),
			);
		},
	};
}

/** The two messages that ask the model to answer again: what it said, and why not. */
export function correctionOf(
	text: string,
	issues: readonly ModelIssue[],
): ModelMessage[] {
	const lines = issues
		.slice(0, TOLD)
		.map(
			({ path, code, message }) =>
				`- ${JSON.stringify(path)} ${code}: ${message}`,
		);
	return [
		// Providers refuse an empty message.
		{ role: "assistant", content: text || "(empty)" },
		{
			role: "user",
			content: `The answer does not pass the required output. Answer again with the JSON only.\n${lines.join("\n")}`,
		},
	];
}
