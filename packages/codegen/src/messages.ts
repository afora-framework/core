import { type MessagesOptions, messages } from "@afora/core/experimental";
import { sensitiveInputOf } from "./input-keys";
import { fieldsOfRef, isRequired, jobsInScope, specsOf } from "./jobs";
import {
	checkValues,
	holdsConstant,
	isTaken,
	type Path,
	type Report,
} from "./message-values";
import type { Field } from "./model";
import { checkImport, isImportObject } from "./provider";
import { unhandedContextKeys } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { isGeneric, isLiteralEscape } from "./use-case";

type Json = Readonly<Record<string, unknown>>;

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

/**
 * Checks who the messages run as by the `access` of the use case: refused when
 * the operation lets that principal in for no message.
 */
function checkPrincipal(
	id: string,
	access: Json,
	principal: unknown,
	context: Json,
	contexts: Readonly<Record<string, Field>> | undefined,
	scope: Scope,
	report: Report,
): void {
	if (access.public === true) return;
	const refuse = (message: string) =>
		report(["principal"], "missing_principal", message);
	if (!isObject(principal)) {
		refuse(
			`"${id}" has an access, and a message has no user: say who its messages run as, "principal": { "subject": "orders-queue", "scopes": [...] }.`,
		);
		return;
	}
	const claims = isObject(principal.claims) ? principal.claims : {};
	/** What `subject`, `scopes` or `claims.<name>` is of the principal. */
	const saidOf = (path: string): unknown => {
		if (path === "subject") return principal.subject;
		if (path === "scopes") return principal.scopes ?? [];
		const claim = path.slice("claims.".length);
		return Object.hasOwn(claims, claim) ? claims[claim] : undefined;
	};
	if (access.secondFactor === true) {
		refuse(
			`"${id}" is for a caller who signed in with a second factor, and a message is nobody who typed a code: take "access.secondFactor" off it, or receive the messages with another use case.`,
		);
	}
	if (access.verified === true && principal.emailVerified !== true) {
		refuse(
			`"${id}" is for a caller whose email is verified: say "emailVerified": true.`,
		);
	}
	const { owner, tenant } = access;
	if (
		isObject(owner) &&
		typeof owner.claim === "string" &&
		!["string", "number", "boolean"].includes(
			typeof saidOf(`claims.${owner.claim}`),
		)
	) {
		refuse(
			`"${id}" compares the owner with the claim "${owner.claim}", which the principal does not have.`,
		);
	}
	const fills = isObject(access.context) ? access.context : {};
	for (const [key, path] of Object.entries(fills)) {
		const field =
			contexts !== undefined && Object.hasOwn(contexts, key)
				? contexts[key]
				: undefined;
		if (field === undefined || typeof path !== "string") continue;
		const value = saidOf(path);
		let fits = value !== undefined || !isRequired(field, scope);
		// A text is read as what the key takes.
		if (value !== undefined && typeof value !== "string") {
			checkValues(
				"context",
				{ [key]: { literal: value } },
				{ [key]: field },
				{},
				scope,
				(_at, code) => {
					// It says who calls: a sensitive one is shown on purpose.
					if (code !== "sensitive_message_value") fits = false;
				},
			);
		}
		if (!fits) {
			refuse(
				`The access of "${id}" fills the context key "${key}" from "${path}", which the principal does not give it.`,
			);
		}
	}
	if (!Array.isArray(access.scopes)) return;
	const everywhere = Array.isArray(principal.scopes) ? principal.scopes : [];
	const missing = access.scopes.filter((scope) => !everywhere.includes(scope));
	if (missing.length === 0) return;
	const names = missing.map((scope) => `"${scope}"`).join(", ");
	if (!isObject(tenant) || typeof tenant.context !== "string") {
		refuse(`"${id}" asks for ${names}, which the principal does not have.`);
		return;
	}
	const key = tenant.context;
	const held = isObject(principal.tenants) ? principal.tenants : {};
	const holds = (scopes: unknown) =>
		Array.isArray(scopes) && missing.every((scope) => scopes.includes(scope));
	const given = Object.hasOwn(fills, key)
		? saidOf(String(fills[key]))
		: context[key];
	const value = isLiteralEscape(given)
		? (given as { literal: unknown }).literal
		: given;
	const inOne =
		given === value && !Object.hasOwn(fills, key) && isTaken(given)
			? Object.values(held).some(holds)
			: Object.hasOwn(held, String(value)) && holds(held[String(value)]);
	if (!inOne) {
		refuse(
			`"${id}" asks for ${names} in the tenant "${key}" of the context names, where the principal does not have it.`,
		);
	}
}

/** Refuses a constant where the input of a standard use case takes a secret. */
function checkSecrets(
	useCase: Decl,
	mapping: Json,
	scope: Scope,
	report: Report,
): void {
	for (const path of sensitiveInputOf(useCase.spec, scope).values()) {
		let value: unknown = mapping;
		for (const key of path.split(".")) {
			if (isLiteralEscape(value)) break;
			value =
				typeof value === "object" && value !== null && Object.hasOwn(value, key)
					? (value as Json)[key]
					: undefined;
		}
		if (!holdsConstant(value)) continue;
		report(
			["input", ...path.split(".")],
			"sensitive_message_value",
			`"${path}" is sensitive, and the spec would hold its value: take it from the message.`,
		);
	}
}

/** The operation `id` of a command `output` serves, with its use case. */
export function operationOf(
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
		const declaredContext = command.spec.context ?? useCase.spec.context;
		const contexts = fieldsOfRef(declaredContext, scope);
		const givenContext = isObject(context) ? context : {};
		if (useCase.spec.access !== undefined) {
			checkPrincipal(
				id,
				access,
				principal,
				givenContext,
				contexts,
				scope,
				report,
			);
		}
		if (isObject(mapping) && !isImportObject(mapping)) {
			const inputs = isGeneric(useCase.spec)
				? undefined
				: fieldsOfRef(useCase.spec.input, scope);
			if (inputs !== undefined) {
				const needed = isObject(access.owner)
					? [String(access.owner.input)]
					: [];
				checkValues("input", mapping, inputs, { needed }, scope, report);
			} else if (isGeneric(useCase.spec)) {
				checkSecrets(useCase, mapping, scope, report);
			}
		}
		if (declaredContext === undefined) {
			// The context of a standard use case follows its options.
			if (context !== undefined && !isGeneric(useCase.spec)) {
				report(
					["context"],
					"invalid_stage_options",
					`"context" is not used: "${command.name}" declares none.`,
				);
			}
			continue;
		}
		if (contexts === undefined) continue;
		const filled = isObject(access.context) ? Object.keys(access.context) : [];
		const needed = isObject(access.tenant)
			? [String(access.tenant.context)]
			: [];
		checkValues(
			"context",
			givenContext,
			contexts,
			{ filled, needed },
			scope,
			report,
		);
		// The command hands its use case only the keys both declare.
		const ofUseCase =
			command.spec.context === undefined || isGeneric(useCase.spec)
				? undefined
				: fieldsOfRef(useCase.spec.context, scope);
		if (ofUseCase === undefined) continue;
		const handed = {
			...givenContext,
			...Object.fromEntries(filled.map((key) => [key, true])),
		};
		for (const key of unhandedContextKeys(ofUseCase, contexts, handed, scope)) {
			report(
				["context"],
				"missing_message_context",
				`"${useCase.name}" requires the context key "${key}", which "${command.name}" does not give it: declare "${key}" as a required key of the context of "${command.name}".`,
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
