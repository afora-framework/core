// The services afora.json names.
import type { ILogger, ServiceFactory } from "@afora/core";
import type { MailService } from "@afora/mail";
import { smtpMail } from "@afora/mail/smtp";
import { memoryMail } from "@afora/mail/testing";
import { Settings } from "./domain/environments";
import { gateway } from "./gateway.ts";

export const payments = () => gateway();

/** The logger of the call, as a service: a step calls no logger of its own. */
export const log: ServiceFactory<ILogger> = ({ logger }) => logger;

let made: ServiceFactory<MailService> | undefined;

/**
 * SMTP when `SMTP_HOST` is set, with `SMTP_USER` and `SMTP_PASS`, else mail
 * that is kept in memory and goes nowhere.
 */
export const mail: ServiceFactory<MailService> = (scope) => {
	if (made === undefined) {
		const { SMTP_HOST: host, SMTP_PORT: port } = scope.environment(Settings);
		if (host === undefined) {
			const memory = memoryMail();
			made = () => memory;
		} else {
			made = smtpMail({
				host,
				...(port !== undefined && { port, secure: port === 465 }),
				auth: { user: { env: "SMTP_USER" }, pass: { env: "SMTP_PASS" } },
			});
		}
	}
	return made(scope);
};
