import type { JsonValue } from "../../json";

/**
 * What an audit entry says of one key of the entity that was written.
 *
 * @experimental
 */
export interface AuditChange {
	/** The key of the entity. */
	readonly key: string;
	/** What it held, without what is sensitive in it. Left out when it held nothing, or is not known (`AuditEntry.previous`). */
	readonly before?: JsonValue;
	/** What it holds since, without what is sensitive in it. Left out when it holds nothing. */
	readonly after?: JsonValue;
	/** What an increment added. */
	readonly by?: number;
	/**
	 * The paths that changed and are told without a value: the key itself when
	 * it is sensitive or encrypted, `"profile.token"` for one below it.
	 */
	readonly hidden?: readonly string[];
	/**
	 * The key changed, and its values were left out: they are deeper than an
	 * entry holds, or the values of the entry take more than it does.
	 */
	readonly tooLarge?: true;
}

/** What a write did to the entity. @experimental */
export type AuditAction = "create" | "update" | "delete" | "restore";

/**
 * How the values before a write are known: `held`, the row was read while
 * nothing else could write it; `read`, it was read just before, and another
 * write may have come between; `none`, it was not read.
 *
 * @experimental
 */
export type AuditPrevious = "held" | "read" | "none";

/** What the scope of a call tells the entries of what it writes. @internal */
export interface AuditedCall {
	/** The operation, as `"posts.update"`. */
	readonly operation?: string;
	/** The use case that writes. */
	readonly useCase?: string;
	/** The name given to a write outside of a call (`auditedAs`). */
	readonly name?: string;
}
