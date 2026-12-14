import { blueprintOf } from "@afora/core";

/**
 * The blueprint of a message, for a use case that takes one as input:
 * `from`, `to`, `cc`, `bcc` and `replyTo` as lists of addresses checked by
 * the Std `email` property, `subject`, `text`, `html` and `attachments`
 * whose `content` is a string (UTF-8 text, or base64 with `encoding:
 * "base64"`). Its value is a `MailMessage`; `send` still runs every check
 * (line breaks, limits) on it.
 */
export const MailMessageBlueprint = blueprintOf((ctx) => ({
	from: ctx.optional.email,
	to: ctx.listOf(ctx.email),
	cc: ctx.optionalOf(ctx.listOf(ctx.email)),
	bcc: ctx.optionalOf(ctx.listOf(ctx.email)),
	replyTo: ctx.optionalOf(ctx.listOf(ctx.email)),
	subject: ctx.string,
	text: ctx.string,
	html: ctx.optional.string,
	attachments: ctx.optionalOf(
		ctx.listOf(
			blueprintOf((ctx) => ({
				filename: ctx.string,
				content: ctx.string,
				encoding: ctx.enumOf(["utf8", "base64"], { optional: true }),
				contentType: ctx.optional.string,
			})),
		),
	),
}));

/** The blueprint of what `send` gives: `{ id }`. */
export const MailResultBlueprint = blueprintOf((ctx) => ({ id: ctx.string }));
