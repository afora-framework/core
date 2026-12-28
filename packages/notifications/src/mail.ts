/**
 * The e-mail channel of `@afora/notifications`, over a mail service of
 * `@afora/mail`, which is an optional peer: only this entry imports it.
 */
import { DeliveryRejected } from "@afora/core/experimental";
import {
	InvalidMail,
	type MailAddress,
	type MailIssue,
	MailRejected,
	type MailService,
} from "@afora/mail";
import type { NotificationChannel } from "./channels";

/** Why `error` says the address will never take mail; `undefined` when it may. */
function goneReason(error: unknown): string | undefined {
	if (!(error instanceof Error)) return undefined;
	const { details } = error as Error & { readonly details?: unknown };
	if (error instanceof InvalidMail) {
		const { issues } = details as { readonly issues: readonly MailIssue[] };
		return issues.every(({ path }) => path[0] === "to")
			? "The address is not one mail can be sent to."
			: undefined;
	}
	if (error instanceof MailRejected) {
		// A 5xx about a recipient: a refusal of the sender or of the login is
		// the application's to repair, and its deliveries wait for that.
		const { code, recipient } = details as {
			readonly code: number;
			readonly recipient?: string;
		};
		return code >= 500 && recipient !== undefined
			? `The mail server refused the recipient (${code}).`
			: undefined;
	}
	return undefined;
}

/**
 * Sends notifications by e-mail through `mail`, from `from` or the default
 * sender of the service. Deliveries run at least once: a message may be sent
 * again when a process stops before it writes that it was.
 */
export function mailChannel(
	mail: MailService,
	{ from }: { readonly from?: MailAddress } = {},
): NotificationChannel<"mail"> {
	return Object.freeze({
		name: "mail" as const,
		async send({ address, content }) {
			try {
				await mail.send({
					...(from === undefined ? {} : { from }),
					to: address,
					...content,
				});
			} catch (error) {
				const reason = goneReason(error);
				if (reason === undefined) throw error;
				// Without the cause: a reply or an issue may quote the address.
				throw new DeliveryRejected({
					source: "mailChannel",
					details: { reason },
				});
			}
		},
	} satisfies NotificationChannel<"mail">);
}
