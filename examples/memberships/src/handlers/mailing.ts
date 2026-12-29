import { DispatchEditionBase } from "../domain/dispatch-edition.use-case";

/** How many memberships one query reads. */
const PAGE = 500;

/**
 * Queues a scheduled edition once for each member, those in grace too, and
 * marks it sent, all in one transaction: a call that rolls back queues none.
 */
export class DispatchEdition extends DispatchEditionBase {
	override async execute() {
		const { editions, memberships, deliverEdition } = this.dependencies;
		const { editionId } = this.input;
		const edition = await editions.findById(editionId, { lock: true });
		if (edition === undefined || edition.status !== "scheduled") return {};
		for (let offset = 0; ; offset += PAGE) {
			const { items } = await memberships.findPage({
				where: { status: { in: ["active", "grace"] } },
				orderBy: [{ key: "id" }],
				limit: PAGE,
				offset,
			});
			for (const { id } of items) {
				const membershipId = id as string;
				await deliverEdition.enqueue(
					{ editionId, membershipId },
					{ key: `${editionId}:${membershipId}` },
				);
			}
			if (items.length < PAGE) break;
		}
		edition.change.status("sent");
		await editions.update(edition);
		return {};
	}
}
