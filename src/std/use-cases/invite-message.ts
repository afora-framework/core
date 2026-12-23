import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { propertyNameOf } from "./verified";

// What the message of an invitation says of the team, of who invites and of
// the role. Whoever makes a team chooses its name, and an invitation goes to
// any address: a value is a word in the message, never a part of it.

/** `{word}` or `{word.key}`: what a text may name, right or wrong. */
const PLACEHOLDER = /\{([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?\}/g;
/** The most characters of a value a message shows. */
const LONGEST = 100;

/** The keys the placeholders of a message name, by whose they are. */
export interface Named {
	readonly team: ReadonlySet<string>;
	readonly inviter: ReadonlySet<string>;
}

/** The placeholders of `subject` and `text`, checked against the entities they read. */
export function namedIn(
	target: UseCaseTargetInfo,
	accounts: UseCaseTargetInfo,
	message: { readonly subject: string; readonly text: string },
): Named {
	const named = { team: new Set<string>(), inviter: new Set<string>() };
	for (const option of ["subject", "text"] as const) {
		for (const [all, word, key] of message[option].matchAll(PLACEHOLDER)) {
			if (key === undefined && word === "role") continue;
			if (key === undefined && word === "link") {
				if (option === "text") continue;
				target.unavailable(
					"the option subject cannot have {link}: it is a secret",
				);
			}
			if (key === undefined || (word !== "team" && word !== "inviter")) {
				return target.unavailable(
					`the option ${option} has ${all}, which is none of {link} (in text), {role}, {team.<key>} and {inviter.<key>}`,
				);
			}
			const from = word === "team" ? target : accounts;
			const { sensitive, kind } = from.field(key);
			if (sensitive || kind !== "property") {
				target.unavailable(
					`the option ${option} has ${all}, which who is invited would read: name a key that holds a value and is not sensitive`,
				);
			}
			named[word].add(key);
		}
	}
	return named;
}

/** Characters that end a line, control a terminal or a mail, or turn the text around. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\s]+/gu;
/** An email with nothing a mail program would read as another link. */
const PLAIN_EMAIL = /^[\w.+-]+@[\w.-]+$/;

/**
 * `value` as a message shows it: on one line, at most 100 characters, and
 * with no address a mail program would make a link of.
 */
function shownValue(value: unknown, isEmail = false): string {
	if (value === undefined || value === null) return "";
	const line = String(value).replace(UNSEEN, " ").trim();
	const plain =
		isEmail && PLAIN_EMAIL.test(line)
			? line
			: line
					.replace(/[:：]?[/\\／＼]+/g, " ")
					.replace(/([.．。｡])(?=\S)/g, "$1 ")
					.replace(/[@＠]/g, " at ")
					.replace(/ {2,}/g, " ")
					.trim();
	const characters = [...plain];
	return characters.length > LONGEST
		? `${characters.slice(0, LONGEST - 1).join("")}…`
		: plain;
}

type Row = Readonly<Record<string, unknown>>;

/** `text` with its placeholders replaced, once: what a value holds is not read again. */
export function filled(
	text: string,
	values: {
		readonly link?: string;
		readonly role: string;
		readonly team: Row | undefined;
		readonly inviter: Row | undefined;
	},
	emails: Named,
): string {
	return text.replace(PLACEHOLDER, (_all, word: string, key?: string) => {
		if (word === "link") return values.link ?? "";
		if (word === "role") return shownValue(values.role);
		const whose = word as "team" | "inviter";
		return shownValue(
			values[whose]?.[key as string],
			emails[whose].has(key as string),
		);
	});
}

/** Those of `named` that hold an email. */
export function emailsAmong(
	target: UseCaseTargetInfo,
	accounts: UseCaseTargetInfo,
	named: Named,
): Named {
	const among = (from: UseCaseTargetInfo, keys: ReadonlySet<string>) =>
		new Set(
			[...keys].filter((key) => propertyNameOf(from.field(key)) === "email"),
		);
	return {
		team: among(target, named.team),
		inviter: among(accounts, named.inviter),
	};
}
