import { type MemoryGateway, memoryGateway } from "@afora/payments/testing";
import { Settings } from "./domain/environments";

let made: MemoryGateway | undefined;

/**
 * The gateway of the application: it keeps checkouts and subscriptions in
 * memory and signs its webhooks with `PAYMENTS_WEBHOOK_SECRET`. A real one
 * takes its place here.
 */
export const gateway = (): MemoryGateway => {
	made ??= memoryGateway({
		webhookSecret: Settings.load().PAYMENTS_WEBHOOK_SECRET,
	});
	return made;
};
