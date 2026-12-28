import type { ContractRunner } from "@afora/core/testing";
import {
	CHANNELS,
	type ChannelContent,
	type ChannelMessage,
	type ChannelName,
	type NotificationChannel,
} from "./channels";

/** A channel that keeps what it was given. */
export interface MemoryChannel<Name extends ChannelName>
	extends NotificationChannel<Name> {
	/** What it was sent, in order. */
	readonly sent: readonly ChannelMessage<Name>[];
}

/** The four channels in memory, and `clear` to empty them. */
export type MemoryNotifications = {
	readonly [Name in ChannelName]: MemoryChannel<Name>;
} & { clear(): void };

/** New, empty channels that record what each would deliver: for tests. */
export function memoryNotifications(): MemoryNotifications {
	const kept = new Map<ChannelName, ChannelMessage[]>();
	const channelOf = <Name extends ChannelName>(
		name: Name,
	): MemoryChannel<Name> =>
		Object.freeze({
			name,
			get sent() {
				return Object.freeze([
					...(kept.get(name) ?? []),
				]) as readonly ChannelMessage<Name>[];
			},
			async send(message: ChannelMessage<Name>) {
				kept.set(name, [...(kept.get(name) ?? []), message]);
			},
		});
	return Object.freeze({
		...(Object.fromEntries(CHANNELS.map((name) => [name, channelOf(name)])) as {
			[Name in ChannelName]: MemoryChannel<Name>;
		}),
		clear: () => kept.clear(),
	});
}

const CONTENT: ChannelContent = {
	mail: { subject: "Contract kit", text: "A message of the kit." },
	inApp: { title: "Contract kit", text: "A message of the kit.", link: "/kit" },
	push: { title: "Contract kit", body: "A message of the kit." },
	sms: { text: "A message of the kit." },
};

/** What {@link channelContract} takes besides the runner. */
export interface ChannelContractSettings<Name extends ChannelName> {
	/** Makes the channel under test. */
	create(): NotificationChannel<Name> | Promise<NotificationChannel<Name>>;
	/** An address the channel accepts. */
	readonly address: string;
	/** An address that is gone, when the channel can tell. */
	readonly gone?: string;
}

/**
 * The contract of a channel, for one of a third party: it takes a message,
 * takes the same one again (deliveries run at least once), leaves it as it
 * was, and refuses an address that is gone with `DeliveryRejected`.
 */
export function channelContract<Name extends ChannelName>(
	{ describe, it, expect }: ContractRunner,
	settings: ChannelContractSettings<Name>,
): void {
	const messageTo = async (address: string) => {
		const channel = await settings.create();
		const message: ChannelMessage<Name> = Object.freeze({
			id: crypto.randomUUID(),
			notification: "contractKit",
			receiver: "receiver-1",
			address,
			content: structuredClone(CONTENT[channel.name]) as ChannelContent[Name],
		});
		return { channel, message };
	};
	describe("channelContract", () => {
		it("takes a message, and the same one again (#372)", async () => {
			const { channel, message } = await messageTo(settings.address);
			const before = JSON.stringify(message);
			expect(CHANNELS.includes(channel.name)).toBe(true);
			await channel.send(message);
			await channel.send(message);
			expect(JSON.stringify(message)).toBe(before);
		});
		const { gone } = settings;
		if (gone === undefined) return;
		it("refuses a gone address for good (#372)", async () => {
			const { channel, message } = await messageTo(gone);
			const error = await channel.send(message).then(
				() => undefined,
				(thrown: unknown) => thrown,
			);
			expect((error as Error | undefined)?.name).toBe("DeliveryRejected");
		});
	});
}
