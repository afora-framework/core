/** Where a presentation is declared, checked and read. */
import { isBlueprint } from "../blueprint/is-blueprint";
import { isRecordClass } from "../blueprint/record-field";
import type { AnyRecordClass } from "../blueprint/types/blueprint.interface";
import { frozenJson } from "../json";
import { InvalidRecordDeclaration } from "../record/exceptions";
import { recordNameOf } from "../record/name";
import { IdentifiedRecord } from "../record/plugin";
import { InvalidUseCaseDeclaration } from "../use-case/exceptions";
import { useCaseOriginOf } from "../use-case/origin";
import {
	type PresentedKeys,
	type PresentedKind,
	presentationIssuesOf,
} from "./check";
import { presentedBlueprintKeys, presentedRecordKeys } from "./keys";
import { nearestName } from "./suggest";
import type { Presentation } from "./types/presentation.interface";

/** The presentation each class or blueprint was declared with. */
const declared = new WeakMap<object, Presentation>();

export interface Presented {
	readonly kind: PresentedKind;
	readonly name?: string;
	readonly keys: PresentedKeys;
}

export function presentedOf(target: unknown): Presented {
	if (isRecordClass(target)) {
		return {
			kind: IdentifiedRecord in target ? "entity" : "blueprint",
			name: recordNameOf(target),
			keys: presentedRecordKeys(target as AnyRecordClass),
		};
	}
	if (isBlueprint(target)) {
		return {
			kind: "blueprint",
			keys: presentedBlueprintKeys(target),
		};
	}
	const { blueprint, useCaseName, name } = (target ?? {}) as {
		readonly blueprint?: unknown;
		readonly useCaseName?: unknown;
		readonly name?: unknown;
	};
	if (!isBlueprint(blueprint)) {
		throw new InvalidRecordDeclaration({
			source: "presented",
			details: "Expected an entity, a blueprint, a use case or a contract.",
		});
	}
	return {
		kind: "useCase",
		name: String(useCaseName ?? name),
		keys: presentedBlueprintKeys(blueprint),
	};
}

/**
 * Keeps `presentation` as that of `target`, once it names only keys there are.
 * For what takes no `presentation` option: a blueprint, a standard use case, a
 * contract. A standard use case takes `label` alone, as in `afora.json`: its
 * input is what its factory makes. It changes nothing of how `target` parses
 * or runs.
 *
 * @throws `InvalidRecordDeclaration`, or `InvalidUseCaseDeclaration` for a use case, naming each problem.
 *
 * @experimental
 */
export function presented<Target extends object>(
	target: Target,
	presentation: Presentation,
): Target {
	const { kind, name = "blueprint", keys } = presentedOf(target);
	const fail = (reason: string): never => {
		if (kind === "useCase") {
			throw new InvalidUseCaseDeclaration({
				source: name,
				details: { reason },
			});
		}
		throw new InvalidRecordDeclaration({ source: name, details: reason });
	};
	const json = frozenJson(presentation, "presentation", fail);
	const problems = presentationIssuesOf(json, keys, kind).map(
		({ path, message, meant }) => {
			const suggestion = meant && nearestName(meant.name, meant.among);
			return `presentation.${path.join(".")}: ${message}${suggestion === undefined ? "" : ` Did you mean "${suggestion}"?`}`;
		},
	);
	if (useCaseOriginOf(target) !== undefined) {
		for (const option of Object.keys(json ?? {})) {
			if (option === "label") continue;
			problems.push(
				`presentation.${option}: "${option}" is not valid in a standard use case, whose input its factory makes. Valid keys: label.`,
			);
		}
	}
	if (problems.length > 0) fail(problems.join(" "));
	declared.set(target, json as unknown as Presentation);
	return target;
}

/** The presentation `target`, or a class it extends, was declared with. @experimental */
export function declaredPresentationOf(
	target: unknown,
): Presentation | undefined {
	for (
		let current = target;
		(typeof current === "object" && current !== null) ||
		typeof current === "function";
		current = Object.getPrototypeOf(current)
	) {
		const found = declared.get(current as object);
		if (found !== undefined || typeof current === "object") return found;
	}
	return undefined;
}

/** `presentation` of `target` as an entry of a description, when it declares one. */
export function presentationEntryOf<Declared extends Presentation>(
	target: unknown,
): { readonly presentation?: Declared } {
	const found = declaredPresentationOf(target) as Declared | undefined;
	return found === undefined ? {} : { presentation: found };
}
