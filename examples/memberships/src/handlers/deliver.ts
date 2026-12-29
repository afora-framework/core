import { DeliverEditionBase } from "../domain/deliver-edition.use-case";

/**
 * Sends nothing yet: the mail is the next step of the example. A module of its
 * own, since `DispatchEdition` depends on the job that runs this one.
 */
export class DeliverEdition extends DeliverEditionBase {
	override async execute() {
		return {};
	}
}
