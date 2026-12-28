/** The channels a notification can be sent over. */
export const CHANNELS = Object.freeze([
	"mail",
	"inApp",
	"push",
	"sms",
] as const);

/** The name of a channel. */
export type ChannelName = (typeof CHANNELS)[number];

/** What each channel is given, already rendered. */
export interface ChannelContent {
	readonly mail: {
		readonly subject: string;
		readonly text: string;
		readonly html?: string;
	};
	readonly inApp: {
		readonly title: string;
		readonly text: string;
		/** An `http(s)` URL, or a path that starts with one `/`. */
		readonly link?: string;
	};
	readonly push: {
		readonly title: string;
		readonly body: string;
		readonly link?: string;
	};
	readonly sms: { readonly text: string };
}

/** One notification for one receiver over one channel. */
export interface ChannelMessage<Name extends ChannelName = ChannelName> {
	/** The same on every attempt: what a channel deduplicates on. */
	readonly id: string;
	/** The name of the notification. */
	readonly notification: string;
	/** Who receives it, as the application names them. */
	readonly receiver: string;
	/** Where the channel reaches them: an e-mail address, a phone number. */
	readonly address: string;
	readonly content: ChannelContent[Name];
}

/**
 * What delivers the messages of one channel. `send` rejects with
 * `DeliveryRejected` of `@afora/core/experimental` when the message can
 * never be delivered (the address is gone), and with anything else when it
 * is worth another attempt.
 */
export interface NotificationChannel<Name extends ChannelName = ChannelName> {
	readonly name: Name;
	send(message: ChannelMessage<Name>): Promise<void>;
}
