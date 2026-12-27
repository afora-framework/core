/** Checks a presentation against the keys of what it presents. */

/** What a presentation needs to know of one key. Experimental. */
export interface PresentedKey {
	/** Never shown: sensitive, or stored encrypted. */
	readonly sensitive: boolean;
	/** One value (`"one"`), a list (`"list"`), or an object, JSON or a file (`"other"`). */
	readonly shape: "one" | "list" | "other";
	/** Whether it holds a text of no fixed values, as a title does. */
	readonly text?: boolean;
	/** The values of an enum or a boolean, as texts. */
	readonly values?: readonly string[];
	/** The keys held by an object, a variant, a list of them or an entity. */
	readonly keys?: () => PresentedKeys;
}

/** The keys a presentation may name, by name. Experimental. */
export type PresentedKeys = Readonly<Record<string, PresentedKey>>;

/** What is presented. Experimental. */
export type PresentedKind = "entity" | "blueprint" | "useCase";

/** One problem of a presentation. Experimental. */
export interface PresentationIssue {
	readonly path: readonly (string | number)[];
	readonly code:
		| "invalid_presentation"
		| "unknown_field"
		| "unknown_value"
		| "presentation_sensitive"
		| "presentation_unfilterable";
	readonly message: string;
	/** The name that was given and those it could have meant. */
	readonly meant?: { readonly name: string; readonly among: readonly string[] };
}

/** The most characters a text of a presentation has. */
const PRESENTATION_TEXT_LIMIT = 200;

const OPTIONS: Readonly<Record<PresentedKind, readonly string[]>> = {
	entity: ["label", "title", "columns", "search", "filters", "order", "fields"],
	blueprint: ["label", "title", "columns", "order", "fields"],
	useCase: ["label", "order", "fields"],
};

const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const UNPRINTABLE = /[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u;
/** A placeholder of a title, or a brace that is not one. */
const PLACEHOLDER = /\{([^{}]*)\}|[{}]/g;

type Data = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

const isData = (value: unknown): value is Data =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isForms = (value: unknown): value is Data =>
	isData(value) &&
	Object.keys(value).length === 2 &&
	Object.hasOwn(value, "one") &&
	Object.hasOwn(value, "many");

/**
 * The keys of `first` and `then`, those of two variants: a key of both is
 * sensitive when either is, and so is each key below it. Experimental.
 */
export function joinedPresentedKeys(
	first: PresentedKeys,
	then: PresentedKeys,
): PresentedKeys {
	const joined: Record<string, PresentedKey> = { ...first };
	for (const [name, key] of Object.entries(then)) {
		const other = Object.hasOwn(joined, name) ? joined[name] : undefined;
		if (other === undefined) {
			joined[name] = key;
			continue;
		}
		const [before, after] = [other.keys, key.keys];
		joined[name] = {
			...key,
			sensitive: other.sensitive || key.sensitive,
			...(before === undefined
				? {}
				: {
						keys:
							after === undefined
								? before
								: () => joinedPresentedKeys(before(), after()),
					}),
		};
	}
	return joined;
}

/**
 * The key at `path` of `keys`: the key of that whole name (`"price.gte"`),
 * else the one reached through objects, variants, lists and entities
 * (`"address.city"`). A path is `sensitive` when any step of it is, and
 * `below` when it is inside a sensitive key, where nothing is named; `single`
 * when it is one value. An unknown path gives the names there are.
 */
export function presentedKeyAt(
	keys: PresentedKeys,
	path: string,
):
	| {
			readonly key: PresentedKey;
			readonly sensitive: boolean;
			readonly below: boolean;
			readonly single: boolean;
	  }
	| { readonly unknown: string; readonly among: readonly string[] } {
	const segments = Object.hasOwn(keys, path) ? [path] : path.split(".");
	let held = keys;
	let below = false;
	let sensitive = false;
	let single = true;
	for (const [index, segment] of segments.entries()) {
		const key = Object.hasOwn(held, segment) ? held[segment] : undefined;
		const before = segments.slice(0, index);
		if (key === undefined) {
			return {
				unknown: path,
				among: Object.keys(held).map((name) => [...before, name].join(".")),
			};
		}
		below = sensitive;
		sensitive ||= key.sensitive;
		single &&= key.shape !== "list";
		if (index === segments.length - 1) {
			return { key, sensitive, below, single };
		}
		held = key.keys?.() ?? {};
	}
	return { unknown: path, among: [] };
}

/**
 * The problems of `presentation` over `keys`. `filterable` says whether a
 * repository can filter by a key; a filter is one value of a key of the
 * entity either way. Experimental.
 */
export function presentationIssuesOf(
	presentation: unknown,
	keys: PresentedKeys,
	kind: PresentedKind,
	filterable: (key: string) => boolean = () => true,
): PresentationIssue[] {
	const issues: PresentationIssue[] = [];
	const report = (
		path: Path,
		code: PresentationIssue["code"],
		message: string,
		meant?: PresentationIssue["meant"],
	): void => {
		issues.push(
			meant === undefined
				? { path, code, message }
				: { path, code, message, meant },
		);
	};
	const invalid = (path: Path, message: string): void =>
		report(path, "invalid_presentation", message);
	if (!isData(presentation)) {
		invalid([], `"presentation" must be an object.`);
		return issues;
	}
	const allowed = OPTIONS[kind];
	for (const option of Object.keys(presentation)) {
		if (allowed.includes(option)) continue;
		invalid(
			[option],
			`"${option}" is not valid here. Valid keys: ${allowed.join(", ")}.`,
		);
	}

	const text = (value: unknown, path: Path): value is string => {
		if (
			typeof value === "string" &&
			value.length > 0 &&
			value.length <= PRESENTATION_TEXT_LIMIT &&
			!UNPRINTABLE.test(value)
		) {
			return true;
		}
		invalid(
			path,
			`Expected a text of 1 to ${PRESENTATION_TEXT_LIMIT} characters, with no control, direction or line separator character.`,
		);
		return false;
	};
	/** Calls `each` with `value`, or with each language of it. */
	const languages = (
		value: unknown,
		path: Path,
		each: (value: unknown, path: Path) => void,
	): void => {
		if (!isData(value)) {
			each(value, path);
			return;
		}
		const entries = Object.entries(value);
		if (
			entries.length === 0 ||
			entries.some(([language]) => !LANGUAGE.test(language))
		) {
			invalid(
				path,
				'Expected a text, or one for each language: { "en": "...", "pt-BR": "..." }.',
			);
			return;
		}
		for (const [language, inner] of entries) each(inner, [...path, language]);
	};
	const texts = (value: unknown, path: Path): void =>
		languages(value, path, text);
	const forms = (value: unknown, path: Path): void => {
		if (!isForms(value)) {
			text(value, path);
			return;
		}
		text(value.one, [...path, "one"]);
		text(value.many, [...path, "many"]);
	};

	/** The key `name` names, or `undefined` with the issue told. */
	const keyAt = (name: string, path: Path) => {
		const found = presentedKeyAt(keys, name);
		if (!("unknown" in found)) {
			if (!found.below) return found;
			report(
				path,
				"presentation_sensitive",
				`"${name}" is inside a sensitive key: nothing there is named.`,
			);
			return undefined;
		}
		report(path, "unknown_field", `"${name}" is not a key here.`, {
			name,
			among: found.among,
		});
		return undefined;
	};
	const hidden = (name: string, path: Path, where: string): void =>
		report(
			path,
			"presentation_sensitive",
			`"${name}" is sensitive and is never shown: it cannot be in ${where}.`,
		);

	const { label, title, fields } = presentation;
	if (label !== undefined) {
		if (kind === "useCase") texts(label, ["label"]);
		else if (isForms(label)) forms(label, ["label"]);
		else languages(label, ["label"], forms);
	}
	if (title !== undefined && allowed.includes("title")) {
		languages(title, ["title"], (value, path) => {
			if (!text(value, path)) return;
			for (const [found, name] of value.matchAll(PLACEHOLDER)) {
				if (name === undefined || name === "") {
					invalid(path, `"${found}" is not a key between braces.`);
					continue;
				}
				const key = keyAt(name, path);
				if (key === undefined) continue;
				if (key.sensitive) hidden(name, path, "title");
				else if (!key.single || key.key.shape !== "one") {
					invalid(path, `"${name}" is not one value, which a title needs.`);
				}
			}
		});
	}
	for (const option of ["columns", "search", "filters", "order"]) {
		const list = presentation[option];
		if (list === undefined || !allowed.includes(option)) continue;
		if (
			!Array.isArray(list) ||
			list.some((name) => typeof name !== "string") ||
			new Set(list).size !== list.length
		) {
			invalid([option], `"${option}" is a list of keys, each once.`);
			continue;
		}
		for (const [index, name] of (list as string[]).entries()) {
			const path = [option, index];
			const key = keyAt(name, path);
			if (key === undefined || option === "order") continue;
			if (key.sensitive) hidden(name, path, option);
			else if (
				option === "filters" &&
				(name.includes(".") || key.key.shape !== "one" || !filterable(name))
			) {
				report(
					path,
					"presentation_unfilterable",
					`The repository cannot filter by "${name}".`,
				);
			}
		}
	}
	if (fields === undefined) return issues;
	if (!isData(fields)) {
		invalid(["fields"], `"fields" is an object by key.`);
		return issues;
	}
	for (const [name, field] of Object.entries(fields)) {
		const path = ["fields", name];
		const key = keyAt(name, path);
		if (!isData(field)) {
			invalid(path, "Expected { label?, values? }.");
			continue;
		}
		for (const option of Object.keys(field)) {
			if (option === "label" || option === "values") continue;
			invalid(
				[...path, option],
				`"${option}" is not valid here. Valid keys: label, values.`,
			);
		}
		if (field.label !== undefined) texts(field.label, [...path, "label"]);
		const { values } = field;
		if (values === undefined || key === undefined) continue;
		if (key.sensitive) {
			hidden(name, [...path, "values"], "values");
		} else if (key.key.values === undefined || !isData(values)) {
			invalid(
				[...path, "values"],
				`"values" names the values of an enum or a boolean, by value.`,
			);
		} else {
			for (const [value, reads] of Object.entries(values)) {
				const here = [...path, "values", value];
				if (!key.key.values.includes(value)) {
					report(
						here,
						"unknown_value",
						`"${value}" is not a value of "${name}".`,
						{
							name: value,
							among: key.key.values,
						},
					);
				} else texts(reads, here);
			}
		}
	}
	return issues;
}
