/** The thread and the message of the repository a use case is made for. */
import { type AnyRepository, hasPlugin } from "@afora/core";
import { useCaseTargetOf } from "@afora/core/experimental";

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

/** The threads behind the key `thread` of a message, with the `actions` needed. */
export function threadsOf(
	target: Target,
	actions: readonly string[],
): { readonly repository: AnyRepository; readonly thread: Target } {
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
	checkOwnKeys(thread, "conversation", []);
	checkOwnKeys(target, "message", ["thread"]);
	return { repository, thread };
}

/** The key of the tenant of what a use case makes, from the context its repository takes it from. */
export const tenantOf = ({ scope }: Target): Record<string, string> =>
	scope === undefined ? {} : { [scope.key]: `$context.${scope.context}` };
