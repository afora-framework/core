import type { AnyBlueprint } from "@afora/core";
import { CHANNELS, type ChannelName } from "./channels";
import { InvalidNotification } from "./exceptions";
import { pathProblemOf } from "./sensitive";
import { piecesOf } from "./template";

/** The data a blueprint gives, as a template reads it. */
type DataOf<Blueprint extends AnyBlueprint> = NonNullable<
	Blueprint["~standard"]["types"]
>["output"];

/**
 * A field of a channel: a string with `{{key.path}}`, or a function of the
 * data. The data has no sensitive key, whatever its type says.
 */
export type Template<Data> = string | ((data: Data) => string);

/** The templates of each channel a notification has. */
export interface NotificationTemplates<Data> {
	readonly mail?: {
		readonly subject: Template<Data>;
		readonly text: Template<Data>;
		readonly html?: Template<Data>;
	};
	readonly inApp?: {
		readonly title: Template<Data>;
		readonly text: Template<Data>;
		readonly link?: Template<Data>;
	};
	readonly push?: {
		readonly title: Template<Data>;
		readonly body: Template<Data>;
		readonly link?: Template<Data>;
	};
	readonly sms?: { readonly text: Template<Data> };
}

/** A notification made by {@link notificationOf}. */
export interface Notification<
	Name extends string = string,
	Blueprint extends AnyBlueprint = AnyBlueprint,
> {
	readonly name: Name;
	readonly blueprint: Blueprint;
	/** The channels it has, in the order of `CHANNELS`. */
	readonly channels: readonly ChannelName[];
	/** Whether a receiver may turn a channel of it off or on. */
	readonly mutable: boolean;
	/** Whether each channel is on for who chose nothing. */
	readonly defaults: Readonly<Partial<Record<ChannelName, boolean>>>;
	// biome-ignore lint/suspicious/noExplicitAny: read by the renderer, with the data of the blueprint
	readonly templates: NotificationTemplates<any>;
}

/** What {@link notificationOf} takes. */
export interface NotificationDeclaration<
	Name extends string,
	Blueprint extends AnyBlueprint,
> {
	/** Letters, digits, `_` and `-`, starting with a letter. */
	readonly name: Name;
	readonly blueprint: Blueprint;
	readonly channels: NotificationTemplates<DataOf<Blueprint>>;
	/** `false` ignores the preferences of the receiver; `true` by default. */
	readonly mutable?: boolean;
	/** Whether each channel is on for who chose nothing; on by default. */
	readonly defaults?: Readonly<Partial<Record<ChannelName, boolean>>>;
}

const NAME = /^[A-Za-z][\w-]*$/;

/** The fields of each channel, and whether each is required. */
export const FIELDS: Readonly<
	Record<ChannelName, Readonly<Record<string, boolean>>>
> = {
	mail: { subject: true, text: true, html: false },
	inApp: { title: true, text: true, link: false },
	push: { title: true, body: true, link: false },
	sms: { text: true },
};

/** The characters no subject holds: controls and line separators. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what is refused
export const BREAKS = /[\u0000-\u001f\u007f\u2028\u2029]+/g;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Declares a notification once: the blueprint of its data and, for each
 * channel it can be sent over, its templates.
 *
 * No template reads a sensitive key: a string that names one is refused, and
 * a function is given the data without them, at any depth.
 *
 * @throws {@link InvalidNotification} for a name, a channel or a template
 * that cannot be used.
 */
export function notificationOf<
	const Name extends string,
	Blueprint extends AnyBlueprint,
>(
	declaration: NotificationDeclaration<Name, Blueprint>,
): Notification<Name, Blueprint> {
	const { name, blueprint, channels, mutable = true } = declaration;
	const fail = (reason: string): never => {
		throw new InvalidNotification({
			source: "notificationOf",
			details: { reason },
		});
	};
	if (typeof name !== "string" || !NAME.test(name)) {
		fail("Expected the name of a notification: letters, digits, _ and -.");
	}
	if (typeof blueprint?.safeParse !== "function") {
		fail(`Expected the blueprint of "${name}" to be made by blueprintOf.`);
	}
	if (typeof mutable !== "boolean") fail(`Expected mutable to be a boolean.`);
	if (!isObject(channels) || Object.keys(channels).length === 0) {
		fail(`Expected "${name}" to have one channel at least.`);
	}
	const templates: Record<string, Readonly<Record<string, unknown>>> = {};
	for (const [channel, given] of Object.entries(channels)) {
		if (!(CHANNELS as readonly string[]).includes(channel)) {
			fail(`"${channel}" is no channel: expected ${CHANNELS.join(", ")}.`);
		}
		const fields = FIELDS[channel as ChannelName];
		if (!isObject(given)) fail(`Expected channels.${channel} to be an object.`);
		const entry = given as Readonly<Record<string, unknown>>;
		for (const key of Object.keys(entry)) {
			if (!Object.hasOwn(fields, key)) {
				fail(`channels.${channel} has no field "${key}".`);
			}
		}
		for (const [field, required] of Object.entries(fields)) {
			const at = `channels.${channel}.${field}`;
			const template = entry[field];
			if (template === undefined) {
				if (required) fail(`Expected ${at}.`);
				continue;
			}
			if (typeof template === "function") continue;
			if (typeof template !== "string") {
				fail(`Expected ${at} to be a string or a function.`);
			}
			const text = template as string;
			const pieces = piecesOf(text);
			if (pieces === undefined) {
				fail(`${at} has a {{ }} that is not the path of a key.`);
			}
			for (const piece of pieces ?? []) {
				if (typeof piece === "string") continue;
				const problem = pathProblemOf(blueprint, piece.path);
				if (problem !== undefined) {
					fail(`${at}: {{${piece.path.join(".")}}} ${problem}.`);
				}
			}
			if (field === "subject" && text.search(BREAKS) !== -1) {
				fail(`${at} has a line break.`);
			}
		}
		templates[channel] = Object.freeze({ ...entry });
	}
	const defaults = declaration.defaults ?? {};
	if (
		!isObject(defaults) ||
		Object.entries(defaults).some(
			([channel, on]) =>
				!Object.hasOwn(templates, channel) || typeof on !== "boolean",
		)
	) {
		fail(`Expected defaults to say true or false for channels of "${name}".`);
	}
	return Object.freeze({
		name,
		blueprint,
		channels: Object.freeze(
			CHANNELS.filter((channel) => Object.hasOwn(templates, channel)),
		),
		mutable,
		defaults: Object.freeze({ ...defaults }),
		templates: Object.freeze(templates),
	});
}
