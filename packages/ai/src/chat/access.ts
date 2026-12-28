/**
 * Who may reach a thread. Every read and write of one is by its id and its
 * owner in the query itself, so that the thread of another caller, the one of
 * another tenant (which the `scope` of the repository leaves out) and the one
 * that does not exist are the same 404.
 */
import { UseCaseEntityNotFound } from "@afora/core";
import type { Row } from "./views";

/** An access that asks for a signed in caller, whose id is `userId` of the context. */
export const CALLER = { context: { userId: "subject" } } as const;

/** The thread of `id` that is of `owner`, or a 404. */
export async function ownThreadOf(
	threads: { findMany(query: object): Promise<readonly Row[]> },
	id: unknown,
	owner: string,
): Promise<Row> {
	return first(await threads.findMany({ where: { id, owner }, limit: 1 }));
}

/** The thread of `$input.threadId` that is of the caller, and no other. */
export const OWN = {
	id: "$input.threadId",
	owner: "$context.userId",
} as const;

/** The one answer for a thread that is not there for the caller, whatever the use case. */
function notFound(): never {
	throw new UseCaseEntityNotFound({ source: "thread" });
}

const first = (found: readonly Row[]): Row => found[0] ?? notFound();

/** Refuses a write that reached no thread of the caller. */
export const written = ({ count }: { readonly count: number }): void => {
	if (count === 0) notFound();
};

/** The steps that bind `thread` to the thread of the caller, or refuse with a 404. */
export const ownThread = [
	{
		find: "threads.findMany",
		args: [{ where: OWN, limit: 1 }],
		as: "found",
	},
	{ run: "thread", fn: first, args: ["$found"], as: "thread" },
] as const;
