/** The thread and the message of the repository a use case is made for. */
import { type AnyRepository, hasPlugin } from "@afora/core";
import { formulaPlanOf, useCaseTargetOf } from "@afora/core/experimental";

/** What `compile` of a use case plugin gets of its repository. */
export type Target = ReturnType<typeof useCaseTargetOf>;

/** Refuses an entity that requires a key no call of the chat gives. */
function checkOwnKeys(target: Target, plugin: string, given: string[]): void {
	const asked = target.fields.find(
		(field) =>
			!field.identity &&
			field.plugin !== plugin &&
			!field.optional &&
			field.key !== target.scope?.key &&
			!given.includes(field.key),
	);
	if (asked) {
		target.unavailable(
			`the key "${asked.key}" of ${target.entityName} is required, and the chat gives no value for it: make it optional`,
		);
	}
}

/** The parts of a formula that reach rows: what runs, or what shows them. */
const REACHES: readonly string[] = ["useCase", "job", "subscription", "view"];

/**
 * Refuses what another formula gives over a thread or a message and the chat
 * cannot hold to its owner: it is closed to any formula it does not know. A
 * thread takes the standard use cases `conversation` adds its owner to; a
 * message takes none, since its owner is that of its thread.
 */
function checkFormulas(target: Target, own: "conversation" | "message"): void {
	const parts = formulaPlanOf(target.entity)?.parts ?? [];
	// The standard use cases `conversation` gives options to, the owner among
	// them: a use case of one of these names, made by that standard one, has it.
	const guarded = new Set(
		parts.flatMap(({ kind, name, origin }) =>
			own === "conversation" && kind === "operation" && origin.formula === own
				? [name]
				: [],
		),
	);
	const open = parts.find(
		(part) =>
			REACHES.includes(part.kind) &&
			part.origin.formula !== own &&
			!(
				part.kind === "useCase" &&
				guarded.has(part.name) &&
				(part.value as { readonly plugin?: unknown }).plugin === part.name
			),
	);
	if (open === undefined) return;
	const owner =
		own === "conversation" ? "its owner" : "the owner of its thread";
	target.unavailable(
		`the formula "${open.origin.formula}" gives ${target.entityName} the ${open.kind} "${open.name}", which the chat cannot hold to ${owner}: it would reach a row whoever it belongs to, so ${target.entityName} takes no such formula`,
	);
}

/**
 * Refuses soft deletion: a deleted message keeps its place in the thread,
 * which no call would see, and a deleted thread would be restored without its
 * messages.
 */
function checkHardDeletion(target: Target): void {
	if (target.deletion === "soft") {
		target.unavailable(
			`the chat takes no soft deletion: give the repository of ${target.entityName} hard deletion`,
		);
	}
}

/** The threads behind the key `thread` of a message, with the `actions` needed. */
export function threadsOf(
	target: Target,
	actions: readonly string[],
): { readonly repository: AnyRepository; readonly thread: Target } {
	checkFormulas(target, "message");
	checkHardDeletion(target);
	const repository = target.relation("thread", actions);
	const thread = useCaseTargetOf(repository, "chat");
	if (!hasPlugin(thread.entity, "conversation")) {
		thread.unavailable(
			`${thread.entityName}, the entity of "thread", needs the formula "conversation"`,
		);
	}
	if (thread.scope?.context !== target.scope?.context) {
		target.unavailable(
			`the repository of ${thread.entityName} and that of ${target.entityName} must have the same scope, or none: the tenants of one would not be those of the other`,
		);
	}
	checkFormulas(thread, "conversation");
	checkHardDeletion(thread);
	checkOwnKeys(thread, "conversation", []);
	checkOwnKeys(target, "message", ["thread"]);
	return { repository, thread };
}

/** The key of the tenant of what a use case makes, from the context its repository takes it from. */
export const tenantOf = ({ scope }: Target): Record<string, string> =>
	scope === undefined ? {} : { [scope.key]: `$context.${scope.context}` };
