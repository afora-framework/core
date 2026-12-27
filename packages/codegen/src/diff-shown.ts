/**
 * Compares what two versions of a response show to a caller. A type may be
 * reached by many paths, more than could ever be listed, so each pair of
 * nested types is compared once, at the first path that reaches it: another
 * path to a pair that differs is told in one line, which names the first.
 */
import type { ApiChange, ApiChangeEffect } from "./diff";

/** What is at a path of a response. */
export interface ShownNode {
	/** What it is, in one line, when it is not looked into. */
	readonly leaf: string;
	/** How many lists hold what is here, that of the node included. */
	readonly lists: number;
	/** The declaration that holds the fields; none for fields written in place. */
	readonly type?: string;
	/** The fields a caller sees, those that are masked left out; none for a value. */
	readonly fields?: () => ReadonlyMap<string, ShownNode>;
}

type Say = (effect: ApiChangeEffect, detail: string) => void;

/** Where a pair, or a type that is new, was compared, and what came of it. */
interface Compared {
	readonly path: string;
	readonly nesting: number;
	/** The strongest effect it told; none when nothing differs, or until it is done. */
	effect?: ApiChangeEffect;
	done?: true;
}

const at = (path: string, key: string): string =>
	path === "" ? key : key === "" ? path : `${path}.${key}`;

const textOf = ({ lists, leaf }: ShownNode): string =>
	`${"[]".repeat(lists)} ${leaf}`.trim();

class Comparison {
	private readonly pairs = new Map<string, Compared>();
	private readonly gains = new Map<string, Compared>();
	/** The types of each side that hold the current path. */
	private readonly within = {
		before: new Set<string>(),
		after: new Set<string>(),
	};
	/** The strongest effect told so far by what is being compared. */
	private told: ApiChangeEffect | undefined;
	lost = false;

	constructor(
		private readonly masked: ReadonlySet<string>,
		private readonly say: Say,
	) {}

	private tell(effect: "weaker" | "unknown", detail: string): void {
		if (this.told !== "weaker") this.told = effect;
		this.say(effect, detail);
	}

	/** Runs `compare`, and keeps in `record` the strongest effect it told. */
	private recorded(record: Compared, compare: () => void): void {
		const outer = this.told;
		this.told = undefined;
		compare();
		record.done = true;
		if (this.told !== undefined) record.effect = this.told;
		if (outer === "weaker" || this.told === undefined) this.told = outer;
	}

	private inside(
		side: "before" | "after",
		type: string | undefined,
		run: () => void,
	): void {
		const held = this.within[side];
		if (type === undefined || held.has(type)) {
			run();
			return;
		}
		held.add(type);
		run();
		held.delete(type);
	}

	/** Whether `node` is of a type that already holds the path. */
	private again(side: "before" | "after", { type }: ShownNode): boolean {
		return type !== undefined && this.within[side].has(type);
	}

	private gainedLeaf(path: string): void {
		const lost = this.masked.has(path.split(".").at(-1) ?? path);
		this.tell(
			lost ? "weaker" : "unknown",
			lost
				? `the response shows "${path}", masked before`
				: `the response gained "${path || "a value"}"`,
		);
	}

	private gained(node: ShownNode, path: string): void {
		if (node.fields === undefined || this.again("after", node)) {
			this.gainedLeaf(path);
			return;
		}
		const { type, fields } = node;
		const each = () => {
			for (const [key, item] of fields()) this.gained(item, at(path, key));
		};
		if (type === undefined) {
			each();
			return;
		}
		const known = this.gains.get(type);
		if (known !== undefined) {
			if (known.effect !== undefined) {
				this.tell(
					known.effect as "weaker" | "unknown",
					`the response gained "${path}", which shows what "${known.path || "the response"}" does`,
				);
			}
			return;
		}
		const record: Compared = { path, nesting: 0 };
		this.gains.set(type, record);
		this.recorded(record, () => this.inside("after", type, each));
	}

	/** Whether `node` shows a value at any path. */
	private shows(node: ShownNode, seen = new Set<string>()): boolean {
		if (node.fields === undefined) return true;
		if (node.type !== undefined) {
			if (seen.has(node.type)) return false;
			seen.add(node.type);
		}
		return [...node.fields().values()].some((item) => this.shows(item, seen));
	}

	private lose(node: ShownNode): void {
		if (!this.lost) this.lost = this.shows(node);
	}

	private reshaped(before: ShownNode, after: ShownNode, path: string): void {
		const [old, now] = [textOf(before), textOf(after)];
		if (old === now) return;
		this.tell(
			"unknown",
			`the shape of "${path || "the response"}" changed: ${old} -> ${now}`,
		);
	}

	compare(
		before: ShownNode | undefined,
		after: ShownNode | undefined,
		path: string,
	): void {
		if (before === undefined || after === undefined) {
			if (before !== undefined) this.lose(before);
			if (after !== undefined) this.gained(after, path);
			return;
		}
		// A type that holds itself is a value where it comes again.
		const old = before.fields === undefined || this.again("before", before);
		const now = after.fields === undefined || this.again("after", after);
		if (old && now) this.reshaped(before, after, path);
		if (before.fields === undefined || after.fields === undefined) {
			if (old && now) return;
			this.lose(before);
			this.gained(after, path);
			return;
		}
		const fields = [before.fields, after.fields] as const;
		const each = () => {
			const [was, is] = [fields[0](), fields[1]()];
			for (const [key, item] of was) {
				if (!is.has(key)) this.lose(item);
			}
			for (const [key, item] of is) {
				this.compare(was.get(key), item, at(path, key));
			}
		};
		if (before.type === undefined || after.type === undefined) {
			this.inside("before", before.type, () =>
				this.inside("after", after.type, each),
			);
			return;
		}
		// The lists that hold both are told only where they differ.
		const nesting = after.lists - before.lists;
		const pair = JSON.stringify([before.type, after.type, Math.sign(nesting)]);
		const known = this.pairs.get(pair);
		if (known === undefined) {
			const record: Compared = { path, nesting };
			this.pairs.set(pair, record);
			this.recorded(record, () =>
				this.inside("before", before.type, () =>
					this.inside("after", after.type, each),
				),
			);
			return;
		}
		const first = known.path || "the response";
		if (known.nesting !== nesting) {
			this.tell(
				"unknown",
				`the lists that hold "${path || "the response"}" changed, and not as those of "${first}"`,
			);
		}
		if (known.effect !== undefined && known.done) {
			this.tell(
				known.effect as "weaker" | "unknown",
				`what "${path || "the response"}" shows changed as "${first}" did`,
			);
		}
	}
}

/** Tells how what `after` shows differs from what `before` did; `masked` has the keys that were masked. */
export function compareShown(
	before: ShownNode | undefined,
	after: ShownNode | undefined,
	masked: ReadonlySet<string>,
	say: (effect: ApiChange["effect"], detail: string) => void,
): void {
	const told: Parameters<Say>[] = [];
	const comparison = new Comparison(masked, (...one) => void told.push(one));
	comparison.compare(before, after, "");
	if (comparison.lost) say("neutral", "the response lost a field");
	for (const one of told) say(...one);
}
