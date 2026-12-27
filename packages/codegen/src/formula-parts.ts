/**
 * What each formula of a spec gives, part by part (#687): what `afora add`
 * shows before, `afora explain` after, and the comments of the generated code.
 * It reads the plan and the places `deriveSpec` computed, never its own.
 */
import type { FormulaOrigin, FormulaPart } from "@afora/core/experimental";
import { recordPlugin } from "./catalog";
import { aroundLines, type ServedAround } from "./formula-around";
import { eventNamesOf } from "./formula-packages";
import { expansionOf, type ServedOperation } from "./formulas";
import { isObject } from "./spec/field";

type Json = Record<string, unknown>;

/** What a part of a formula is. */
type FormulaPartKind =
	| "key"
	| "useCase"
	| "operation"
	| "index"
	| "event"
	| "job"
	| "subscription"
	| "view";

/** A part a formula gives an entity, where it ends up. */
export interface GivenPart {
	/** An `operation` is a standard one of a resource that it adds options to. */
	readonly kind: FormulaPartKind;
	/** The key, `"<Command>.<operation>"`, or `"<Repository>.<index>"`; the name of the part for one that is served nowhere. */
	readonly name: string;
	readonly origin: FormulaOrigin;
	/** The method and the path of a use case, as `"POST /posts/{id}/publish"`. */
	readonly route?: string;
	/** Who may call a use case that is served; `undefined` when nothing says it. */
	readonly access?: unknown;
	/** What takes the place of a use case that is served, or runs around it. */
	readonly around?: ServedAround;
	/** What makes a use case: a standard use case, or a plugin of the package. */
	readonly by?: string;
	/** Whether no resource serves it. */
	readonly unserved?: true;
	/** The options of a use case, those it adds to an operation, or those of an index, a job or a subscription. */
	readonly value?: Json;
}

const keysOfPlugin = (name: string): readonly string[] =>
	recordPlugin(name)?.keys ?? [];

const plain = (value: unknown): Json => (isObject(value) ? value : {});

/** The name of the entity stored in the repository `name` of `spec`. */
export const entityOfRepository = (spec: Json, name: string): unknown =>
	plain(plain(spec.repositories)[name]).entity;

/** `"POST /posts"` of a route. */
export function routeText(route: unknown): string | undefined {
	const { method, path } = plain(route);
	return typeof method === "string" && typeof path === "string"
		? `${method.toUpperCase()} ${path}`
		: undefined;
}

/** What a use case says that a part has a place of its own for, or that only describes it. */
const NOT_OPTIONS = [
	"generic",
	"repository",
	"options",
	"route",
	"access",
	"name",
	"description",
	"tags",
	"deprecated",
	"implementation",
	"dependencies",
	"response",
];

/** What makes `useCase`, one of a complete spec, and all it says of how. */
function madeOf(useCase: Json): Pick<GivenPart, "by" | "value"> {
	const value = {
		...plain(useCase.options),
		...Object.fromEntries(
			Object.entries(useCase).filter(([key]) => !NOT_OPTIONS.includes(key)),
		),
	};
	return {
		...(typeof useCase.generic === "string" ? { by: useCase.generic } : {}),
		...(Object.keys(value).length === 0 ? {} : { value }),
	};
}

/** The names of the events of a formula, which only its class gives in full. */
const EVENTS = "events";

const sameFormula = (one: FormulaOrigin, other: FormulaOrigin): boolean =>
	one.formula === other.formula;

/** What the formulas of the entity `name` give it in `spec`, complete, in the order it lists them. */
export function givenPartsOf(spec: object, name: string): readonly GivenPart[] {
	const expansion = expansionOf(spec);
	const plan = expansion?.plans.get(name);
	if (expansion === undefined || plan === undefined) return [];
	const root = spec as Json;
	const served = expansion.served.filter(
		({ repository }) => entityOfRepository(root, repository) === name,
	);
	const repositories = Object.keys(plain(root.repositories)).filter(
		(repository) => entityOfRepository(root, repository) === name,
	);
	const placeOf = ({ command, operation, useCase }: ServedOperation) => {
		const { route, access } = plain(plain(root.useCases)[useCase]);
		const text = routeText(route);
		return {
			name: `${command}.${operation}`,
			...(text === undefined ? {} : { route: text }),
			...(access === undefined ? {} : { access }),
		};
	};
	const partsOf = (part: FormulaPart): GivenPart[] => {
		const { kind, origin } = part;
		const base = { origin, name: part.name };
		switch (kind) {
			case "useCase":
			case "operation": {
				const places = served.filter((place) =>
					kind === "useCase"
						? place.part === part.name &&
							place.origins.some((each) => sameFormula(each, origin))
						: // Also in a use case of another formula, made as that operation.
							plain(plain(root.useCases)[place.useCase]).generic === part.name,
				);
				const added = part.value as unknown as Json;
				if (places.length > 0) {
					return places.map((place) => ({
						kind,
						origin,
						...placeOf(place),
						...(kind === "useCase" && place.around !== undefined
							? { around: place.around }
							: {}),
						...(kind === "operation"
							? { value: added }
							: madeOf(plain(plain(root.useCases)[place.useCase]))),
					}));
				}
				// Options for an operation nobody serves change nothing.
				return kind === "useCase"
					? [
							{
								kind,
								...base,
								...madeOf({ options: added.options, generic: added.plugin }),
								unserved: true,
							},
						]
					: [];
			}
			case "index":
				return repositories.map((repository) => ({
					kind,
					origin,
					name: `${repository}.${part.name}`,
					value: part.value as unknown as Json,
				}));
			case "events": {
				const names = eventNamesOf(part.value);
				return names === undefined
					? [{ kind: "event", origin, name: EVENTS }]
					: Object.entries(names).flatMap(([raised, list]) =>
							list.map((name) => ({
								kind: "event" as const,
								origin,
								name,
								value: { raised },
							})),
						);
			}
			case "view":
				return [{ kind, ...base }];
			default:
				return [{ kind, ...base, value: part.value as unknown as Json }];
		}
	};
	return plan.formulas.flatMap(({ name: formula }) => [
		...Object.entries(plan.plugins).flatMap(([plugin, origin]) =>
			origin.formula === formula
				? keysOfPlugin(plugin).map(
						(key): GivenPart => ({ kind: "key", name: key, origin }),
					)
				: [],
		),
		...plan.parts.flatMap((part) =>
			part.origin.formula === formula ? partsOf(part) : [],
		),
	]);
}

/** The comments the generated code has where a formula adds to it. */
export interface FormulaComments {
	/** Those of an entity, by its name. */
	readonly entities: ReadonlyMap<string, readonly string[]>;
	/** Those of a resource, by `"<Command>.<Repository>"`. */
	readonly resources: ReadonlyMap<string, readonly string[]>;
}

const WORDS: Readonly<Record<string, string>> = {
	useCase: "",
	operation: "",
	key: "",
	index: "the index ",
	job: "the job ",
	subscription: "the subscription ",
	view: "the view ",
	event: "",
};

/** `"publishable 1.0.0 gives publish, unpublish"`, a line for each formula and option of `parts`. */
function linesOf(parts: readonly GivenPart[], verb: string): string[] {
	const groups = new Map<string, string[]>();
	for (const { kind, name, origin } of parts) {
		const { formula, version, option } = origin;
		const by = `${formula} ${version}${option === undefined ? "" : ` (${option})`}`;
		const names = groups.get(by) ?? [];
		names.push(`${WORDS[kind]}${name}`);
		groups.set(by, names);
	}
	return [...groups].map(([by, names]) => `${by} ${verb} ${names.join(", ")}`);
}

/** The comments of the code generated from `spec`, complete; none without formulas. */
export function formulaCommentsOf(spec: object): FormulaComments {
	const entities = new Map<string, readonly string[]>();
	const resources = new Map<string, readonly string[]>();
	const expansion = expansionOf(spec);
	for (const name of expansion?.plans.keys() ?? []) {
		const parts = givenPartsOf(spec, name);
		entities.set(
			name,
			linesOf(
				parts.filter(({ kind }) => kind !== "useCase" && kind !== "operation"),
				"gives",
			),
		);
		for (const { command, repository } of expansion?.served ?? []) {
			const at = `${command}.${repository}`;
			if (
				resources.has(at) ||
				entityOfRepository(spec as Json, repository) !== name
			) {
				continue;
			}
			const here = parts.flatMap((part) => {
				const [holder, operation] = part.name.split(".");
				return holder === command && operation !== undefined
					? [{ ...part, name: operation }]
					: [];
			});
			resources.set(at, [
				...linesOf(
					here.filter(({ kind }) => kind === "useCase"),
					"gives",
				),
				...linesOf(
					here.filter(({ kind }) => kind === "operation"),
					"adds to",
				),
				...here.flatMap(({ name: operation, around }) =>
					aroundLines(around).map((line) => `${operation}: ${line}`),
				),
			]);
		}
	}
	return { entities, resources };
}
