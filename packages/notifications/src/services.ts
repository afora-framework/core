import { serviceOf } from "@afora/core";
import type { ChannelName, NotificationChannel } from "./channels";

/** The channels an application delivers over, by name. */
export type Channels = {
	readonly [Name in ChannelName]?: NotificationChannel<Name>;
};

/**
 * The channels of an application, its service `notificationChannels`:
 * `services: { notificationChannels: () => ({ mail: mailChannel(mail) }) }`.
 */
export const NotificationChannels = serviceOf<Channels>("notificationChannels");

/** Where the application reaches who receives a notification. */
export interface RecipientsService {
	/** The e-mail address, phone or subscription; `undefined` when there is none. */
	addressOf(
		subject: string,
		channel: ChannelName,
	): string | undefined | Promise<string | undefined>;
}

/** The addresses of receivers, the service `recipients` of the application. */
export const Recipients = serviceOf<RecipientsService>("recipients");
