/**
 * The data of a formula of a package is written by its author, not by the
 * person who installs it (#654): each name in it is an identifier before
 * anything reads it, and none of its text reaches generated code, a terminal
 * or an agent as it is.
 */
import type { FormulaCatalogEntry } from "@afora/core/experimental";
import { isIdentifier, isObject } from "./spec/field";

/** The longest description of a package that is told. */
const LONGEST = 300;

const CONTROLS =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it takes out.
	/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g;

/** `text` in one line, with no character a terminal, a compiler or a reader takes for something else. */
export const visible = (text: string): string => text.replace(CONTROLS, " ");

/** A description of a package, in one line and no longer than it needs. */
export const shortened = (text: string): string => {
	const line = visible(text);
	return line.length > LONGEST ? `${line.slice(0, LONGEST - 3)}...` : line;
};

type Refuse = (reason: string) => never;

/** Refuses `entry` when a name in it is not an identifier. */
export function checkEntryNames(
	entry: FormulaCatalogEntry,
	refuse: Refuse,
): void {
	const named = (name: unknown, at: string): void => {
		if (typeof name === "string" && isIdentifier(name)) return;
		refuse(
			`"${at}" has a name that is not an identifier, ${visible(JSON.stringify(name) ?? "nothing").slice(0, 80)}`,
		);
	};
	const keys = (value: unknown, at: string): void => {
		for (const key of Object.keys(isObject(value) ? value : {})) named(key, at);
	};
	const list = (value: unknown, at: string): void => {
		if (value === undefined) return;
		if (!Array.isArray(value)) refuse(`"${at}" must be a list`);
		for (const name of value as unknown[]) named(name, at);
	};
	/** The keys of nested objects, however deep. */
	const fields = (value: unknown, at: string): void => {
		keys(value, at);
		for (const field of Object.values(isObject(value) ? value : {})) {
			if (!isObject(field)) continue;
			for (const from of [field.renamedFrom ?? []].flat()) named(from, at);
			if (isObject(field.fields)) fields(field.fields, at);
		}
	};
	const {
		name,
		options,
		requires,
		sensitive,
		keeps,
		recordPlugins,
		useCasePlugins,
		gives,
	} = entry;
	named(name, "name");
	keys(options, "options");
	for (const option of Object.values(
		isObject(options) ? (options as Record<string, unknown>) : {},
	)) {
		if (isObject(option)) {
			list(option.kinds, "options.kinds");
			fields({ field: option.field }, "options.field");
		}
	}
	if (requires !== undefined && !isObject(requires)) {
		refuse('"requires" must be an object');
	}
	if (isObject(requires)) {
		keys(requires.keys, "requires.keys");
		for (const kind of Object.values(
			isObject(requires.keys) ? requires.keys : {},
		)) {
			named(kind, "requires.keys");
		}
		list(requires.plugins, "requires.plugins");
		list(requires.unique, "requires.unique");
		if (requires.deletion !== undefined) {
			named(requires.deletion, "requires.deletion");
		}
	}
	keys(sensitive, "sensitive");
	list(keeps, "keeps");
	list(entry.drops, "drops");
	for (const plugin of Array.isArray(recordPlugins) ? recordPlugins : []) {
		if (!isObject(plugin)) {
			named(plugin, "recordPlugins");
			continue;
		}
		named(plugin.name, "recordPlugins.name");
		fields(plugin.fields, "recordPlugins.fields");
		for (const key of [
			"sensitive",
			"unique",
			"change",
			"members",
			"requires",
		] as const) {
			list(plugin[key], `recordPlugins.${key}`);
		}
		keys(plugin.derive, "recordPlugins.derive");
	}
	for (const plugin of Array.isArray(useCasePlugins) ? useCasePlugins : []) {
		if (!isObject(plugin)) continue;
		named(plugin.name, "useCasePlugins.name");
		list(plugin.actions, "useCasePlugins.actions");
		list(plugin.plugins, "useCasePlugins.plugins");
	}
	if (!isObject(gives)) return;
	for (const kind of [
		"useCases",
		"operations",
		"indexes",
		"jobs",
		"subscriptions",
	] as const) {
		keys(gives[kind], `gives.${kind}`);
	}
	for (const useCase of Object.values(
		isObject(gives.useCases) ? gives.useCases : {},
	)) {
		if (isObject(useCase)) named(useCase.plugin, "gives.useCases.plugin");
	}
	list(gives.views, "gives.views");
	if (gives.events === undefined) return;
	if (!isObject(gives.events)) refuse('"gives.events" must be an object');
	for (const [cycle, names] of Object.entries(gives.events)) {
		if (!["onCreate", "onUpdate", "onDelete", "emits"].includes(cycle)) {
			refuse(
				'"gives.events" has onCreate, onUpdate, onDelete and emits, each a list of names',
			);
		}
		list(names, "gives.events");
	}
}

/** `value` as text, the keys of its objects in any order. */
export const textOf = (value: unknown): string =>
	JSON.stringify(value, (_, item) =>
		isObject(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map((key) => [key, item[key]]),
				)
			: item,
	) ?? "";
