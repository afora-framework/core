import { ExceptionLayers, exceptionOf } from "@afora/core";
import { serviceFactoryOf } from "@afora/core/adapters";

export const InvalidAddress = exceptionOf({
	layer: ExceptionLayers.Service,
	name: "InvalidAddress",
	message: "The address is not valid.",
});

/** What the mail service gives a use case. */
export interface Mailer {
	send(to: string): Promise<void>;
	outbox(): readonly string[];
}

/** Every mail sent by the mailers of a process, for the tests to read. */
export const delivered: string[] = [];

/**
 * A service of the catalog: { "use": "memoryMail", "options": { "from" } }.
 * Each call gets its own outbox; what it sends is also kept in `delivered`.
 */
export function memoryMail(options: { from?: string } = {}) {
	return serviceFactoryOf({
		name: "memoryMail",
		options,
		create: (_scope, given): Mailer => {
			const sent: string[] = [];
			return {
				async send(to) {
					if (!to.includes("@")) {
						throw new InvalidAddress({ source: "memoryMail" });
					}
					sent.push(to);
					delivered.push(`${given.from ?? "noreply"} -> ${to}`);
				},
				outbox: () => [...sent],
			};
		},
	});
}
