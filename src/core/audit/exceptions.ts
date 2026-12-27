import { ExceptionLayers } from "../exception/enums/exception-layers";
import { exceptionOf } from "../exception/exception";

/**
 * A repository with `audit: true` was asked to write and has nowhere to keep
 * the entry, as no application bound it to its `audit`; it wrote nothing.
 * `source` is the repository name.
 *
 * @experimental
 */
export const AuditLogRequired = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "AuditLogRequired",
	message: (_details: undefined, source) =>
		`"${source}" has audit: true, and no application gave it a log, so it wrote nothing: register it in an application with audit: { repository }, and write through that application.`,
});

/**
 * Something tried to change or remove an entry of the audit log, or to add
 * one by hand; `source` is the repository name.
 *
 * @experimental
 */
export const AuditLogAppendOnly = exceptionOf({
	layer: ExceptionLayers.Repository,
	name: "AuditLogAppendOnly",
	message: ({ operation }: { readonly operation: string }, source) =>
		`"${source}" holds the audit log, which only the writes it tells of add to: it does not ${operation}.`,
});
