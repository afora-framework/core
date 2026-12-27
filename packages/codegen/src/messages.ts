import { type MessagesOptions, messages } from "@afora/core/experimental";
import { flagOf } from "./graph";
import { fieldsOfRef, isRequired, jobsInScope, specsOf } from "./jobs";
import type { Field } from "./model";
import { checkImport, isImportObject } from "./provider";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { isGeneric, walkValue } from "./use-case";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
type Report = (at: Path, code: string, message: string) => void;

/** The options of the `messages` sink an output of a spec ends in, with their place. */
function messagesOf({
	name,
	spec,
}: Decl): { readonly options: unknown; readonly path: Path } | undefined {
	if (!Array.isArray(spec.pipe)) return undefined;
	const index = spec.pipe.length - 1;
	const entry: unknown = spec.pipe[index];
	return isObject(entry) && entry.sink === "messages"
		? {
				options: entry.options,
				path: ["outputs", name, "pipe", index, "options"],
			}
		: undefined;
}

/** Whether `pipe` ends in the `messages` sink. */
export const readsMessages = (pipe: unknown): boolean => {
	const last: unknown = Array.isArray(pipe) ? pipe.at(-1) : undefined;
	return isObject(last) && last.sink === "messages";
};

/** What the sink says of its options alone, or `undefined`. */
function shapeProblem(options: Json): string | undefined {
	// The function of a spec is not an option of the sink.
	const { input, ...rest } = options;
	try {
		messages(
			(isImportObject(input) ? rest : options) as unknown as MessagesOptions,
		);
		return undefined;
	} catch (error) {
		const { details } = error as { details?: { reason?: string } };
		return details?.reason ?? "The options are not valid.";
	}
}

/** Checks a mapping by the fields it fills; `filled` are those something else gives. */
function checkMapping(
	what: "input" | "context",
	mapping: Json,
	fields: Readonly<Record<string, Field>>,
	filled: readonly string[],
	scope: Scope,
	report: Report,
): void {
	for (const [key, value] of Object.entries(mapping)) {
		const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
		if (field === undefined) {
			report(
				[what, key],
				"unknown_key",
				`"${key}" is not a key of the ${what} of the operation.`,
			);
			continue;
		}
		let taken = false;
		walkValue(
			value,
			() => {
				taken = true;
			},
			() => {},
		);
		if (!taken && flagOf(field, "sensitive", scope)) {
			report(
				[what, key],
				"sensitive_message_value",
				`"${key}" is sensitive, and the spec would hold its value: take it from the message.`,
			);
		}
	}
	const missing = Object.entries(fields)
		.filter(
			([key, field]) =>
				isRequired(field, scope) &&
				!Object.hasOwn(mapping, key) &&
				!filled.includes(key),
		)
		.map(([key]) => `"${key}"`);
	if (missing.length > 0) {
		report(
			[what],
			what === "input" ? "missing_message_input" : "missing_message_context",
			`The operation requires ${missing.join(", ")} in its ${what}: set it to "$message.<path>", or to a constant.`,
		);
	}
}

/** Checks who the messages run as by the `access` of the use case. */
function checkPrincipal(
	id: string,
	access: Json,
	principal: unknown,
	report: Report,
): void {
	if (access.public === true) return;
	if (!isObject(principal)) {
		report(
			["principal"],
			"missing_principal",
			`"${id}" has an access, and a message has no user: say who its messages run as, "principal": { "subject": "orders-queue", "scopes": [...] }.`,
		);
		return;
	}
	if (access.tenant !== undefined || !Array.isArray(access.scopes)) return;
	const held = Array.isArray(principal.scopes) ? principal.scopes : [];
	const missing = access.scopes.filter((scope) => !held.includes(scope));
	if (missing.length > 0) {
		report(
			["principal"],
			"missing_principal",
			`"${id}" asks for ${missing.map((scope) => `"${scope}"`).join(", ")}, which the principal does not have.`,
		);
	}
}

/** The operation `id` of a command `output` serves, with its use case. */
function operationOf(
	id: string,
	output: Decl,
	scope: Scope,
): { readonly command: Decl; readonly useCase: Decl } | undefined {
	const [name = "", operation = ""] = id.split(".");
	const { commands } = output.spec;
	const command = scope.decls.get(name);
	if (command?.kind !== "command") return undefined;
	if (!Array.isArray(commands) || !commands.includes(name)) return undefined;
	const { useCases } = command.spec;
	const held =
		isObject(useCases) && Object.hasOwn(useCases, operation)
			? useCases[operation]
			: undefined;
	const useCase = typeof held === "string" ? scope.decls.get(held) : undefined;
	return useCase?.kind === "useCase" ? { command, useCase } : undefined;
}

/**
 * Checks the outputs that end in the `messages` sink: that the queue is one
 * another system may write to, and is read by nothing else, and that the
 * mapping, the context and the principal are what the operation takes. What
 * the spec does not tell (the input of a standard use case, whether a value
 * fits) is checked when the application is declared.
 */
export function checkMessages(
	input: Json,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const queues = new Map<string, unknown>();
	for (const { spec } of [...specsOf(scope.extended), { spec: input }]) {
		if (!isObject(spec.queues)) continue;
		for (const entry of Object.entries(spec.queues)) queues.set(...entry);
	}
	const readers = new Map<string, string>();
	for (const output of scope.decls.values()) {
		if (output.kind !== "output") continue;
		const found = messagesOf(output);
		if (found === undefined) continue;
		const { options, path } = found;
		const own = output.via === undefined;
		const report: Report = (at, code, message) => {
			if (own) issues.push(issue([...path, ...at], code, message));
		};
		if (options !== undefined && !isObject(options)) continue;
		const given: Json = options ?? {};
		const { queue, operation, input: mapping, context, principal } = given;
		if (isImportObject(mapping)) {
			checkImport(mapping as Json, [...path, "input"], own ? issues : []);
		}
		const problem = shapeProblem(given);
		if (problem !== undefined) {
			report([], "invalid_stage_options", problem);
			// Without who they run as, or with one of the message, say it all.
			if (typeof operation !== "string" || typeof queue !== "string") continue;
		}
		const name = queue as string;
		const declared = queues.get(name);
		if (declared === undefined) {
			report(
				["queue"],
				"unknown_queue",
				`"${name}" is not in "queues": declare it with the backend another system writes to, { "backend": { "use": "sqs", "options": {...} } }.`,
			);
		} else if (!isObject(declared) || declared.backend === undefined) {
			report(
				["queue"],
				"queue_without_backend",
				`The queue "${name}" is the database's, which another system cannot write to: give it a "backend".`,
			);
		}
		for (const [job, { spec }] of jobsInScope(input, scope.extended)) {
			if (!isObject(spec) || spec.queue !== name) continue;
			report(
				["queue"],
				"queue_conflict",
				`The job "${job}" waits in "${name}": whoever writes the messages could run it. Give each a queue of its own.`,
			);
		}
		const other = readers.get(name);
		if (other !== undefined) {
			report(
				["queue"],
				"queue_conflict",
				`The output "${other}" reads "${name}" too, and only one gets each message: give each a queue of its own.`,
			);
		}
		readers.set(name, output.name);

		const id = operation as string;
		const target = operationOf(id, output, scope);
		if (target === undefined) {
			report(
				["operation"],
				"unknown_operation",
				`"${id}" is not an operation of the commands of the output: name one as "<Command>.<operation>".`,
			);
			continue;
		}
		if (problem !== undefined) continue;
		const { command, useCase } = target;
		const access = isObject(useCase.spec.access) ? useCase.spec.access : {};
		if (useCase.spec.access !== undefined) {
			checkPrincipal(id, access, principal, report);
		}
		const inputs = isGeneric(useCase.spec)
			? undefined
			: fieldsOfRef(useCase.spec.input, scope);
		if (isObject(mapping) && !isImportObject(mapping) && inputs) {
			checkMapping("input", mapping, inputs, [], scope, report);
		}
		const contexts = fieldsOfRef(command.spec.context, scope);
		if (contexts !== undefined) {
			const filled = isObject(access.context)
				? Object.keys(access.context)
				: [];
			checkMapping(
				"context",
				isObject(context) ? context : {},
				contexts,
				filled,
				scope,
				report,
			);
		} else if (command.spec.context === undefined && context !== undefined) {
			report(
				["context"],
				"invalid_stage_options",
				`"context" is not used: "${command.name}" declares none.`,
			);
		}
	}
}

/** The options of a `messages` stage apart from the function that makes its input, when it is one. */
export function messagesOptionsOf(entry: Json): {
	readonly options: Json;
	readonly convert?: { readonly import: string };
} {
	const options = isObject(entry.options) ? entry.options : {};
	const { input, ...rest } = options;
	return entry.sink === "messages" && isImportObject(input)
		? { options: rest, convert: input as unknown as { import: string } }
		: { options };
}
