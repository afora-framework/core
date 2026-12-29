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

/** The same characters, one at a time, but for the tab and the line breaks of a text of many lines. */
const UNPRINTED =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: they are what it takes out.
	/(?!\r\n)[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;

/**
 * `text` as it is printed: each of those characters as its `\uXXXX`, which
 * shows it, and is the same value in JSON and in a string of the code.
 */
export const printed = (text: string): string =>
	text.replace(
		UNPRINTED,
		(char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
	);

/** A description of a package, in one line and no longer than it needs. */
export const shortened = (text: string): string => {
	const line = visible(text);
	return line.length > LONGEST ? `${line.slice(0, LONGEST - 3)}...` : line;
};

type Refuse = (reason: string) => never;
type Data = Record<string, unknown>;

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
		if (value !== undefined && !isObject(value)) {
			refuse(`"${at}" must be an object`);
		}
		for (const key of Object.keys(value ?? {})) named(key, at);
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
		if (!isObject(option)) {
			refuse('"options" lists what is not an object');
			continue;
		}
		list(option.kinds, "options.kinds");
		fields({ field: option.field }, "options.field");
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
	if (isObject(keeps)) {
		keys(keeps, "keeps");
		for (const said of Object.values(keeps as Data)) {
			const { reason, omittable = true } = isObject(said)
				? said
				: { reason: said };
			if (typeof reason !== "string" || omittable !== true) {
				refuse('"keeps" must say why each part cannot be replaced, in a text');
			}
		}
	} else list(keeps, "keeps");
	if (![undefined, true].includes(entry.carriesOwner as true | undefined)) {
		refuse('"carriesOwner" must be true');
	}
	list(entry.drops, "drops");
	/** The plugins `value` lists, a list of objects, or of names too. */
	const plugins = (value: unknown, at: string, names = false): Data[] => {
		if (value !== undefined && !Array.isArray(value)) {
			refuse(`"${at}" must be a list`);
		}
		for (const plugin of (value ?? []) as unknown[]) {
			if (names && typeof plugin === "string") continue;
			if (
				!isObject(plugin) ||
				!["string", "undefined"].includes(typeof plugin.version)
			) {
				refuse(`"${at}" lists what is not a plugin`);
			}
		}
		return (value ?? []) as Data[];
	};
	for (const plugin of [
		...plugins(recordPlugins, "recordPlugins", true),
		...plugins(entry.requiredPlugins, "requiredPlugins"),
	]) {
		if (!isObject(plugin)) {
			named(plugin, "recordPlugins");
			continue;
		}
		named(plugin.name, "recordPlugins.name");
		if (!isObject(plugin.fields)) {
			refuse('"recordPlugins.fields" must be an object');
		}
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
	for (const plugin of plugins(useCasePlugins, "useCasePlugins")) {
		named(plugin.name, "useCasePlugins.name");
		list(plugin.actions, "useCasePlugins.actions");
		list(plugin.plugins, "useCasePlugins.plugins");
	}
	if (gives === undefined) return;
	if (!isObject(gives)) refuse('"gives" must be an object');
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
		if (!isObject(useCase))
			refuse('"gives.useCases" lists what is not an object');
		named((useCase as Data).plugin, "gives.useCases.plugin");
	}
	list(gives.views, "gives.views");
	if (gives.events === undefined) return;
	if (!isObject(gives.events)) refuse('"gives.events" must be an object');
	for (const [cycle, names] of Object.entries(gives.events)) {
		if (
			!["onCreate", "onUpdate", "onDelete", "onRestore", "emits"].includes(
				cycle,
			)
		) {
			refuse(
				'"gives.events" has onCreate, onUpdate, onDelete, onRestore and emits, each a list of names',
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
