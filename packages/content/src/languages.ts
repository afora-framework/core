/**
 * The languages of the localized keys of an entry: what a revision has
 * published, and what an entry has no value in yet.
 */
import type { AnyBlueprint } from "@afora/core";
import {
	inLanguage,
	localizedFieldsOf,
	mapLocalized,
} from "@afora/core/experimental";
import type { Declared, ReturnedEntry } from "./revisions";
import { fields } from "./shared";

export interface Languages {
	/** The default language of every localized key: it goes with the revision. */
	readonly main: string;
	/** Every declared language, the default first. */
	readonly declared: readonly string[];
	readonly blueprint: AnyBlueprint;
}

/** The languages of the keys a revision keeps; refused without one, or with two defaults. */
export function languagesOf(
	entry: ReturnedEntry,
	declared: Declared,
	unavailable: (reason: string) => never,
): Languages {
	const blueprint = entry.entity.blueprint as unknown as AnyBlueprint;
	const found = declared.flatMap(({ key }) =>
		localizedFieldsOf((blueprint.properties as never)[key]),
	);
	const [first] = found;
	if (first === undefined) {
		return unavailable(
			`${entry.entityName} has no localized key: "translated" publishes the languages of those`,
		);
	}
	if (found.some((info) => info.default !== first.default)) {
		return unavailable(
			`the localized keys of ${entry.entityName} have more than one default language: a revision is published in one`,
		);
	}
	return {
		main: first.default,
		declared: [
			...new Set([first.default, ...found.flatMap((info) => info.others)]),
		],
		// Of the keys a revision keeps: nothing of what else the entry has.
		blueprint: fields(() =>
			Object.fromEntries(
				declared
					.filter(({ kind }) => kind !== "entity" && kind !== "entity-list")
					.map(({ key }) => [key, (blueprint.properties as never)[key]]),
			),
		) as unknown as AnyBlueprint,
	};
}

/** The languages a revision is read in: the default, and those published of it. */
export const openLanguages = (
	{ main, declared }: Languages,
	published: readonly string[] | undefined,
): string[] => [
	main,
	...declared.filter((one) => one !== main && published?.includes(one)),
];

/**
 * The values of a revision in the languages open alone, and, with `lang`, in
 * one of them: its fallbacks and the default, among those open.
 */
export function publicValues(
	{ blueprint }: Languages,
	values: unknown,
	open: readonly string[],
	lang: string | undefined,
): unknown {
	const shown = mapLocalized(blueprint as never, values, (_info, byLanguage) =>
		Object.fromEntries(
			Object.entries(byLanguage).filter(([language]) =>
				open.includes(language),
			),
		),
	);
	return lang === undefined
		? shown
		: inLanguage(blueprint as never, shown, lang).value;
}

/** By the path of each localized value, the declared languages it has nothing in. */
export function missingIn(
	{ blueprint }: Languages,
	values: unknown,
): Record<string, string[]> {
	const found = new Map<string, Set<string>>();
	mapLocalized(
		blueprint as never,
		values,
		(info, byLanguage, path) => {
			for (const language of [info.default, ...info.others]) {
				if (byLanguage[language] != null) continue;
				const at = found.get(path) ?? new Set();
				found.set(path, at.add(language));
			}
			return byLanguage;
		},
		{ absent: true },
	);
	return Object.fromEntries([...found].map(([path, all]) => [path, [...all]]));
}
