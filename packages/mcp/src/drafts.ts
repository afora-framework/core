import { createHash } from "node:crypto";
import type { CompileContractOptions } from "@afora/codegen";

/** A contract an agent sent, compiled again with its answers when it is written. */
export interface Draft {
	readonly contract: string;
	/** The assumptions already told, so that a write answers only the new ones. */
	readonly told: ReadonlySet<string>;
	/** The sink and the provider it was compiled for: the questions stay those that were asked. */
	readonly options: CompileContractOptions;
}

/** How many contracts a server keeps; the oldest goes first. */
const KEPT = 8;

/**
 * The drafts of one server: in memory, never on disk, and never shared with
 * another client, since each has a server of its own. Their size is bounded
 * by the limit of a contract. An id comes from the text, so one from before
 * a restart is unknown or names the same contract, never another.
 */
export class Drafts {
	private readonly kept = new Map<string, Draft>();

	add(
		contract: string,
		told: readonly string[],
		options: CompileContractOptions,
	): string {
		const id = createHash("sha256")
			.update(JSON.stringify([contract, options]))
			.digest("hex")
			.slice(0, 8);
		this.kept.delete(id);
		this.kept.set(id, { contract, told: new Set(told), options });
		for (const oldest of this.kept.keys()) {
			if (this.kept.size <= KEPT) break;
			this.kept.delete(oldest);
		}
		return id;
	}

	get(id: string): Draft | undefined {
		return this.kept.get(id);
	}
}
