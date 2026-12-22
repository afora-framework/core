import type { Scope } from "./scope";
import { joinedTypes, type StepType } from "./step-types";
import { parseReference } from "./use-case";

/** The operands of an `and`, each a condition of its own; the condition itself otherwise. */
function conditionsOf(condition: unknown): readonly unknown[] {
	const all = (condition as { readonly and?: unknown } | null)?.and;
	return Array.isArray(all) ? all.flatMap(conditionsOf) : [condition];
}

const operandOf = (condition: unknown, operator: "exists" | "not"): unknown =>
	typeof condition === "object" && condition !== null
		? (condition as Readonly<Record<string, unknown>>)[operator]
		: undefined;

/**
 * The names in scope of a list of steps, each with the type of what it holds,
 * and the references that are known to give a value. A nested list gets a
 * `copy`, and `keepCommon` takes back what every one of them ends with.
 */
export class StepNames {
	private readonly types: Map<string, StepType>;
	private readonly present: Set<string>;

	constructor(from?: StepNames) {
		this.types = new Map(from?.types);
		this.present = new Set(from?.present);
	}

	copy(): StepNames {
		return new StepNames(this);
	}

	has(name: string): boolean {
		return this.types.has(name);
	}

	get(name: string): StepType | undefined {
		return this.types.get(name);
	}

	set(name: string, type: StepType): void {
		this.delete(name);
		this.types.set(name, type);
	}

	delete(name: string): void {
		this.types.delete(name);
		for (const text of this.present) {
			if (text === `$${name}` || text.startsWith(`$${name}.`)) {
				this.present.delete(text);
			}
		}
	}

	keys(): readonly string[] {
		return [...this.types.keys()];
	}

	/** Whether the reference `text` is known to give a value. */
	isPresent(text: string): boolean {
		return this.present.has(text);
	}

	/** Notes that `reference` gives a value, and so does all it goes through. */
	found(reference: unknown): void {
		const parsed =
			typeof reference === "string" ? parseReference(reference) : undefined;
		if (parsed === undefined) return;
		let text = `$${parsed.root}`;
		this.present.add(text);
		for (const segment of parsed.path) {
			text += `.${segment}`;
			this.present.add(text);
		}
	}

	/** Notes what is there for sure while `condition` is `true`: what it says `exists`, alone or in an `and`. */
	holds(condition: unknown): void {
		for (const one of conditionsOf(condition)) {
			this.found(operandOf(one, "exists"));
		}
	}

	/** Notes what is there for sure once `condition` is known not to be `true`. */
	fails(condition: unknown): void {
		this.holds(operandOf(condition, "not"));
	}

	/** Adds the names that every one of the `ends` of the lists of a step binds, and what all of them found. */
	keepCommon(ends: readonly StepNames[], scope: Scope): void {
		const [first, ...others] = ends;
		if (first === undefined) return;
		for (const name of first.keys()) {
			if (this.has(name) || !others.every((end) => end.has(name))) continue;
			this.set(
				name,
				joinedTypes(
					ends.map((end) => end.typeAtEnd(name)),
					scope,
				),
			);
		}
		for (const text of first.present) {
			if (others.every((end) => end.isPresent(text))) this.present.add(text);
		}
	}

	/** The type of `name`, which is there when the list found it. */
	private typeAtEnd(name: string): StepType {
		const { clearable: _, ...type } = this.types.get(name) as StepType;
		return this.isPresent(`$${name}`)
			? ({ ...type, optional: false } as StepType)
			: (this.types.get(name) as StepType);
	}
}
