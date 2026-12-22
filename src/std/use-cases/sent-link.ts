import { Type } from "typebox";
import { Exception } from "../../core/exception/exception";
import { propertyOf } from "../../core/property/property";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import type { Options } from "./shared";

// What the use cases that send a link by email share: the page it opens and
// the message. The secret of the link is in `core/auth/secret`.

/** A text no answer, log or description shows: a secret of a link. */
export const Secret = propertyOf({
	name: "secret",
	schema: Type.String(),
	default: "demo",
	sensitive: true,
});

/** A stored date as a time to compare. */
export const timeOf = (value: unknown): number =>
	new Date(value as string).getTime();

/** The page a link opens: absolute, over https (http on this machine only), without credentials or a fragment. */
function pageIssue(url: unknown): string | undefined {
	const wrong =
		"must be an absolute https URL (http only for localhost), without credentials or a fragment";
	if (typeof url !== "string" || !URL.canParse(url)) return wrong;
	const { protocol, hostname, username, password } = new URL(url);
	const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
	return (protocol === "https:" || (protocol === "http:" && local)) &&
		username === "" &&
		password === "" &&
		!url.includes("#")
		? undefined
		: wrong;
}

/** The option `url`, checked, as a function that reads the variable of `{ env }` when a link is made. */
export function pageOf(
	target: UseCaseTargetInfo,
	options: Options,
): () => string {
	const { url } = options;
	if (
		isPlain(url) &&
		Object.keys(url).join() === "env" &&
		typeof url.env === "string" &&
		url.env !== ""
	) {
		const name = url.env;
		return () => {
			const value = (
				globalThis as {
					process?: { env?: Record<string, string | undefined> };
				}
			).process?.env?.[name];
			const issue = pageIssue(value);
			return issue === undefined
				? (value as string)
				: target.unavailable(`the environment variable ${name} ${issue}`);
		};
	}
	const issue = pageIssue(url);
	if (issue !== undefined) {
		return target.unavailable(
			`the option url ${issue}, or { env } naming the variable that holds it: it is configuration, never the host of a request`,
		);
	}
	return () => url as string;
}

/** What the option `mail` gives: only what a link needs of a mail service. */
export interface MailSender {
	send(message: object): Promise<unknown>;
}

/** The `from`, `subject` and `text` of the message, checked. */
export function messageOf(
	target: UseCaseTargetInfo,
	options: Options,
	defaults: { readonly subject: string; readonly text: string },
) {
	const { from, subject = defaults.subject, text = defaults.text } = options;
	for (const [key, value] of [
		["from", from],
		["subject", subject],
		["text", text],
	]) {
		if (key === "from" && value === undefined) continue;
		if (typeof value !== "string" || value === "") {
			target.unavailable(`the option ${key} must be a text that is not empty`);
		}
	}
	if (!(text as string).includes("{link}")) {
		target.unavailable("the option text must have {link}, where the link goes");
	}
	return {
		...(from === undefined ? {} : { from: from as string }),
		subject: subject as string,
		text: text as string,
	};
}

/** The name and, when it is a number, the code of a failed send: its message may quote the message sent, which has the token. */
export function failureOf(error: unknown): string {
	const name =
		error instanceof Exception
			? error.name
			: (error as Error)?.constructor?.name;
	const code = (error as { readonly details?: { readonly code?: unknown } })
		?.details?.code;
	return `${name ?? "Error"}${Number.isInteger(code) ? ` ${code}` : ""}`;
}
