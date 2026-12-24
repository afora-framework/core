import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { searchRefusal } from "../../core/repository/conditions";
import { inspectRepository } from "../../core/repository/state";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import { invalidUseCaseValue } from "../../core/use-case/use-case";
import { StringProperty } from "../properties/primitives";
import type { Options, Owner } from "./shared";

/** The key of the input with the text to search for. */
const INPUT = "q";

/** The most characters `q` has, those of a text in a `where`. */
const Search = StringProperty.with({
	max: 200,
	description:
		"A text to search for, regardless of case and accents. A blank one asks nothing.",
});

/** What the option `search` of `list` adds: the optional `q`, and the condition it gives. */
export interface ListSearch {
	readonly input: Readonly<Record<string, BlueprintField>>;
	/** The condition of the `q` of `input`; none when it is left out or blank. */
	whereOf(input: Readonly<Record<string, unknown>>): Record<string, unknown>;
}

/**
 * The option `search` of `list`, checked: keys in the `text` of the
 * repository, that neither `owner`, the scope nor `where` (`matched`) match
 * already. `taken` are the inputs and the keys of the option `filter`.
 * `undefined` when there is none.
 */
export function listSearchOf(
	target: UseCaseTargetInfo,
	{ search, filter }: Options,
	owner: Owner | undefined,
	matched: ReadonlySet<string>,
	taken: Iterable<string>,
	source: string,
): ListSearch | undefined {
	if (search === undefined) return undefined;
	if (
		!Array.isArray(search) ||
		search.length === 0 ||
		!search.every((key) => typeof key === "string")
	) {
		return target.unavailable("the option search must be a list of keys");
	}
	const { text = [], provider } = inspectRepository(target.repository) ?? {};
	// One made as an application starts says what it serves only then.
	const { capabilities } = provider ?? {};
	if (
		capabilities !== undefined &&
		!capabilities.operators?.includes("contains")
	) {
		target.unavailable(
			"the provider of the repository does not search inside a text (capabilities.operators has no contains), which the option search needs",
		);
	}
	const keys = new Set<string>();
	for (const name of search as readonly string[]) {
		const { key, sensitive } = target.field(name);
		if (keys.has(key)) target.unavailable(`search names "${key}" twice`);
		keys.add(key);
		if (sensitive) {
			target.unavailable(
				`search "${key}" is sensitive, and a search would tell its value a letter at a time`,
			);
		}
		if (owner?.plan.key === key) {
			target.unavailable(
				`search "${key}" is the owner key, which owner already matches`,
			);
		}
		if (target.scope?.key === key) {
			target.unavailable(
				`search "${key}" is the key of the scope of the repository, which every read already matches`,
			);
		}
		if (matched.has(key)) {
			target.unavailable(
				`search "${key}" is in where, which already matches it`,
			);
		}
		if (!text.includes(key)) {
			target.unavailable(
				`search "${key}" needs the key in the option text of the repository`,
			);
		}
	}
	if (matched.has(INPUT) || new Set(taken).has(INPUT)) {
		target.unavailable(
			`the key "${INPUT}" of where or filter would take the input of search`,
		);
	}
	// A key the filters ask of has a condition of its own beside this one.
	const filtered = (Array.isArray(filter) ? filter : []).map((item) =>
		typeof item === "string" ? item : item.key,
	);
	const beside = keys.size > 1 || filtered.some((key) => keys.has(key));
	if (beside && target.fields.some(({ key }) => key === "or")) {
		target.unavailable(
			'the entity has a key named "or", so its repository has no operator to search more than one key, or one that filter names',
		);
	}
	return {
		input: { [INPUT]: optionalOf(Search) as BlueprintField },
		whereOf(given) {
			const asked = String(given[INPUT] ?? "").trim();
			if (asked === "") return {};
			const expected = searchRefusal(asked);
			if (expected !== undefined) {
				return invalidUseCaseValue(
					[
						{
							code: "invalid_type",
							path: [INPUT],
							message: `must be ${expected}`,
							source: INPUT,
						},
					],
					source,
					"input",
				);
			}
			const branches = [...keys].map((key) => ({
				[key]: { contains: asked },
			}));
			return beside ? { or: branches } : (branches[0] ?? {});
		},
	};
}
