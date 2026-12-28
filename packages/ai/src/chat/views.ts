import { blueprintOf, enumOf, optionalOf } from "@afora/core";
import type { Target } from "./target";

/** A row as a repository gives it. */
export type Row = Readonly<Record<string, unknown>> & { readonly id: unknown };

/** A copy of `keys` of `row`, without those it lacks. */
function only(row: Row, keys: readonly string[]): Record<string, unknown> {
	return Object.fromEntries(
		keys.flatMap((key) => {
			const value = row[key];
			return value === undefined || value === null ? [] : [[key, value]];
		}),
	);
}

/**
 * The keys an answer has of a thread. Never `owner`, `summary` or `busyUntil`:
 * an answer is a copy of these and of no other.
 */
const THREAD = ["id", "title", "lastMessageAt", "createdAt"] as const;

/** The keys an answer has of a message. Never `thread` or `threadPosition`. */
const MESSAGE = [
	"id",
	"position",
	"role",
	"text",
	"status",
	"createdAt",
	"usage",
	"tools",
] as const;

export const threadView = (thread: Row) => only(thread, THREAD);
export const messageView = (message: Row) => only(message, MESSAGE);

/** The blueprint of a thread in an answer, with the `id` of its entity. */
export const threadFields = (thread: Target) =>
	blueprintOf((ctx) => ({
		id: thread.field("id").field,
		title: ctx.optional.string,
		lastMessageAt: ctx.dateTime,
		createdAt: ctx.dateTime,
	}));

/** The blueprint of a message in an answer, with the `id` of its entity. */
export const messageFields = (message: Target) =>
	blueprintOf((ctx) => ({
		id: message.field("id").field,
		position: ctx.integer,
		role: enumOf(["user", "assistant"] as const),
		text: ctx.string,
		status: enumOf(["complete", "incomplete"] as const),
		createdAt: ctx.dateTime,
		usage: optionalOf(
			blueprintOf((usage) => ({
				inputTokens: usage.integer,
				outputTokens: usage.integer,
			})),
		),
		tools: ctx.list.optional.string,
	}));
