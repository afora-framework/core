import type { ChannelName } from "./channels";
import type { Notification } from "./notification";

/** What a receiver chose about one channel of one notification. */
export interface Chosen {
	readonly notification: string;
	readonly channel: string;
	readonly enabled: boolean;
}

/**
 * The channels of `notification` that are on for who made the `choices`:
 * their choice, else its default, else on. One that is not mutable reads no
 * choice.
 */
export function enabledChannelsOf(
	notification: Notification,
	choices: readonly Chosen[],
): readonly ChannelName[] {
	return notification.channels.filter((channel) => {
		const chosen = notification.mutable
			? choices.find(
					(one) =>
						one.notification === notification.name && one.channel === channel,
				)
			: undefined;
		return chosen?.enabled ?? notification.defaults[channel] ?? true;
	});
}
