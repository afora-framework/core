import type { ChannelContent, ChannelName } from "./channels";
import { InvalidNotificationData } from "./exceptions";
import { BREAKS, FIELDS, type Notification } from "./notification";
import { withoutSensitive } from "./sensitive";
import { fill, piecesOf } from "./template";

/** The data of a notification as its templates read it, and as it is stored: JSON. */
export type NotificationData = Readonly<Record<string, unknown>>;

const refuse = (
	notification: Notification,
	reason: string,
	issues?: readonly { readonly path: unknown; readonly code: string }[],
): never => {
	throw new InvalidNotificationData({
		source: notification.name,
		details: { reason, ...(issues === undefined ? {} : { issues }) },
	});
};

/**
 * `input` once the blueprint of `notification` took it, as JSON and without
 * its sensitive keys: all a template reads, and all that is stored.
 */
export function dataOf(
	notification: Notification,
	input: unknown,
): NotificationData {
	const parsed = notification.blueprint.safeParse(input as never);
	if (parsed.issues) {
		return refuse(
			notification,
			"The data does not fit the blueprint of the notification.",
			parsed.issues.map(({ path, code }) => ({ path, code })),
		);
	}
	return storedOf(notification, parsed.value);
}

/** `dataOf` for a value the blueprint of `notification` already took. */
export function storedOf(
	notification: Notification,
	parsed: unknown,
): NotificationData {
	return withoutSensitive(
		notification.blueprint,
		JSON.parse(JSON.stringify(parsed)),
	) as NotificationData;
}

const ENTITIES: Readonly<Record<string, string>> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

const escapeHtml = (value: string): string =>
	value.replace(/[&<>"']/g, (character) => ENTITIES[character] as string);

/** `value` with every text in it escaped, for a function that writes HTML. */
function escaped(value: unknown): unknown {
	if (typeof value === "string") return escapeHtml(value);
	if (Array.isArray(value)) return value.map(escaped);
	if (typeof value !== "object" || value === null) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, item]) => [key, escaped(item)]),
	);
}

/** Whether `link` is an `http(s)` URL or a path that starts with one `/`. */
function isLink(link: string): boolean {
	// Browsers drop spaces and controls and read `\` as `/`.
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is refused
	if (/[\u0000-\u0020\u007f\\]/.test(link)) return false;
	if (link.startsWith("/")) return !link.startsWith("//");
	return /^https?:\/\//i.test(link) && URL.canParse(link);
}

function textOf(
	notification: Notification,
	at: string,
	field: string,
	template: unknown,
	data: NotificationData,
): unknown {
	if (typeof template === "string") {
		if (field === "html") return fill(template, data, escapeHtml);
		if (field !== "link") return fill(template, data);
		// A link that is one placeholder is the value; inside a link, a value is
		// one segment or one parameter of it.
		const pieces = piecesOf(template) ?? [];
		return pieces.length === 1
			? fill(template, data)
			: fill(template, data, encodeURIComponent);
	}
	// A copy of its own: a function that writes to it changes nothing else.
	const given = field === "html" ? escaped(data) : structuredClone(data);
	try {
		return (template as (data: unknown) => unknown)(given);
	} catch {
		// Its message may quote the data.
		return refuse(notification, `The function of ${at} threw.`);
	}
}

/** What `channel` of `notification` says with `data`, the result of `dataOf`. */
export function contentOf<Name extends ChannelName>(
	notification: Notification,
	channel: Name,
	data: NotificationData,
): ChannelContent[Name] {
	const templates = (
		notification.templates as Readonly<
			Record<string, Readonly<Record<string, unknown>> | undefined>
		>
	)[channel];
	if (templates === undefined) {
		return refuse(notification, `It has no channel "${channel}".`);
	}
	const content: Record<string, string> = {};
	for (const [field, required] of Object.entries(FIELDS[channel])) {
		const template = templates[field];
		if (template === undefined) continue;
		const at = `channels.${channel}.${field}`;
		let text = textOf(notification, at, field, template, data);
		if (!required && (text === undefined || text === "")) continue;
		if (typeof text !== "string") {
			return refuse(notification, `${at} did not give a string.`);
		}
		if (field === "subject") text = text.replace(BREAKS, " ");
		if (field === "link" && !isLink(text as string)) {
			return refuse(
				notification,
				`${at} is not an http(s) URL or a path that starts with one "/".`,
			);
		}
		content[field] = text as string;
	}
	return Object.freeze(content) as unknown as ChannelContent[Name];
}
