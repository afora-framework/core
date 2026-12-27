import { PaymentRefused } from "./domain/exceptions";

// The two services afora.json names. They stand for the gateway and the mail
// provider of the shop: each keeps what it was asked to do, in memory.

export const charges = new Map<string, number>();
export const refunds: string[] = [];
export const sent: { to: string; text: string; key?: string }[] = [];

const gateway = {
	/** The reference makes a charge sent again the same charge. */
	async charge({
		reference,
		amount,
		card,
	}: {
		reference: string;
		amount: number;
		card: string;
	}) {
		if (card === "declined") throw new PaymentRefused({ source: "payments" });
		charges.set(reference, amount);
		return { id: `ch_${reference}` };
	},
	/**
	 * Gives back the charge of a reference. A job asks for it whenever a
	 * reservation is cancelled, so one never charged, or already refunded,
	 * is left alone.
	 */
	async refund(reference: string) {
		if (!charges.has(reference) || refunds.includes(reference)) return;
		refunds.push(reference);
	},
};

const mailbox = {
	async send(notice: { to: string; text: string; key?: string }) {
		sent.push(notice);
	},
};

export const payments = () => gateway;
export const notices = () => mailbox;
