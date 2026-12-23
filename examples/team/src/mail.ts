// The mail service afora.json names. It stands for a mail provider: it keeps
// what it was asked to send, in memory.

export const outbox: { to: string; text: string }[] = [];

const mailbox = {
	async send(message: { to: unknown; text?: string }) {
		outbox.push({ to: String(message.to), text: message.text ?? "" });
	},
};

export const mail = () => mailbox;
