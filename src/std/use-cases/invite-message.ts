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
			const plan = from.field(key);
			if (plan.sensitive || plan.kind !== "property") {
				target.unavailable(
					`the option ${option} has ${all}, which who is invited would read: name a key that holds a value and is not sensitive`,
				);
			}
			if (propertyNameOf(plan) === "url") {
				target.unavailable(
					`the option ${option} has ${all}, a URL, which a message shows broken so that no value becomes a link: leave it out`,
				);
			}
			named[word].add(key);
		}
	}
	return named;
}

/** Invisible characters, some of which turn the text around, but the two joiners. */
const INVISIBLE = /(?![\u200c\u200d])\p{Cf}+/gu;
/** Characters that end a line, control a terminal or a mail, or are a space. */
const BLANK = /[\p{Cc}\p{Zl}\p{Zp}\p{Cs}\s]+/gu;
/** What parts an address, look-alikes included: dots, slashes and at signs. */
const DOTS = ".．。｡\u2024\ufe52\ufe12";
const SLASHES = "/\\\\／＼";
const ATS = "@＠\ufe6b";
/**
 * A joiner (U+200C, U+200D), which Persian, Sinhala and joined emoji are
 * written with, where it joins nothing: it is kept between two visible
 * characters that are no part of an address.
 */
const NO_JOIN = `[\\s\\u200c\\u200d${DOTS}${SLASHES}${ATS}]`;
const LOOSE_JOINER = new RegExp(
	`(?<=^|${NO_JOIN})[\\u200c\\u200d]|[\\u200c\\u200d](?=$|${NO_JOIN})`,
	"gu",
);
/** The slashes of `https://`, or of an address without a protocol. */
const LINK_SLASHES = new RegExp(`[:：][${SLASHES}]+|[${SLASHES}]{2,}`, "gu");
const AT = new RegExp(`[${ATS}]`, "gu");
/** Four numbers, decimal or not, with dots between: an IP address. */
const IP = /[0-9]\w*(?:\.[0-9]\w*){3,}/g;
/** What a letter that stands alone has at no side. */
const IN_WORD = "[\\p{L}\\p{M}\\p{N}\\u200c\\u200d_-]";
/** A letter that stands alone, as in "J.R.R."; an ideograph is a word. */
const INITIAL = "(?!\\p{Ideographic})\\p{L}";
/**
 * A dot before a character other than a space, which may end the name of a
 * site: every one but those before a digit ("v3.5") and between two letters
 * that stand alone ("J.R.R."), since no top-level domain is like that.
 */
const LINK_DOT = new RegExp(
	`(?!\\.[0-9])(?!(?<=(?<!${IN_WORD})${INITIAL})\\.${INITIAL}(?!${IN_WORD}))([${DOTS}])(?=\\S)`,
	"gu",
);
/** An email with nothing a mail program would read as another link. */
const PLAIN_EMAIL = /^[\w.+-]+@[\w.-]+$/;

/**
 * `value` as a message shows it: on one line, at most 100 characters, and
 * with no address a mail program would make a link of. A name stays as it is
 * written unless a part of it reads as an address: "Node.js" does.
 */
export function shownValue(value: unknown, isEmail = false): string {
	if (value === undefined || value === null) return "";
	const line = String(value)
		.replace(INVISIBLE, "")
		.replace(BLANK, " ")
		.replace(LOOSE_JOINER, "")
		.trim()
		// Far more than is shown, so that no text costs more to read than this.
		.slice(0, 10 * LONGEST);
	const plain =
		isEmail && PLAIN_EMAIL.test(line)
			? line
			: line
					.replace(LINK_SLASHES, " ")
					.replace(IP, (address) => address.replaceAll(".", ". "))
					.replace(LINK_DOT, "$1 ")
					.replace(AT, " at ")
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
