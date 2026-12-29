/**
 * The jobs, the subscriptions and the events the formulas of a spec give,
 * checked by the rules of those written by hand (#654): the application
 * declares them the same, and would refuse to load.
 */
import type { EntityEvents } from "@afora/core";
import type { FormulaOrigin } from "@afora/core/experimental";
import { EVENT_KEYS, eventListsOf } from "./entity-events";
import { eventNamesOf } from "./formula-packages";
import { entityOfRepository } from "./formula-parts";
import { expansionOf } from "./formulas";
import { checkJobs } from "./jobs";
import { scopeOfRepository } from "./repository-scope";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { checkSubscriptions } from "./subscriptions";

type Json = Record<string, unknown>;

const plain = (value: unknown): Json => (isObject(value) ? value : {});

/** The name the core gives a job or a subscription of a formula: `postPurge` for `purge` of `Post`. */
const nameOf = (entity: string, part: string): string =>
	`${entity.charAt(0).toLowerCase()}${entity.slice(1)}${part.charAt(0).toUpperCase()}${part.slice(1)}`;

/** A job or a subscription of a formula, as the application declares it. */
interface Given {
	readonly entity: string;
	readonly part: string;
	readonly origin: FormulaOrigin;
	readonly spec: Json;
}

/** `settings` with the context of its run in the place of `tenant: true`, as the core fills it. */
function ofTenant(spec: Json, repository: string, settings: Json): Json {
	const { tenant, ...rest } = settings;
	const declared = plain(plain(spec.repositories)[repository]);
	const scope = scopeOfRepository({ spec: declared });
	return tenant === true && scope
		? { ...rest, context: { [scope.context]: `$event.${scope.key}` } }
		: rest;
}

/** The parts of `kind` the formulas give `spec`, by the name they have in the application. */
function givenOf(
	spec: object,
	kind: "job" | "subscription",
	issues: SpecIssue[],
): ReadonlyMap<string, Given> {
	const found = new Map<string, Given>();
	const expansion = expansionOf(spec);
	const own = plain((spec as Json)[`${kind}s`]);
	for (const [entity, plan] of expansion?.plans ?? []) {
		for (const { kind: is, name: part, origin, value } of plan?.parts ?? []) {
			if (is !== kind) continue;
			const settings = value as unknown as Json;
			const at = ["entities", entity, "formulas"];
			const refuse = (message: string) =>
				issues.push(issue(at, "formula_conflict", message));
			const served = (expansion?.served ?? []).filter(
				(place) =>
					place.part === settings.run &&
					place.origins[0]?.formula === origin.formula &&
					entityOfRepository(spec as Json, place.repository) === entity,
			);
			const [only] = served;
			// One that nothing serves is told already, or waits for a spec that extends this one.
			if (only === undefined) continue;
			const name = nameOf(entity, part);
			const what = `The ${kind} "${part}" of the formula "${origin.formula}"`;
			if (served.length > 1) {
				refuse(
					`${what} runs "${String(settings.run)}", which ${served.map(({ command, operation }) => `"${command}.${operation}"`).join(" and ")} serve, and only one can: leave it out with "without": ["${part}"], or serve it once.`,
				);
			} else if (Object.hasOwn(own, name) || found.has(name)) {
				refuse(
					`${what} is "${name}" in the application, a name another ${kind} has: rename yours, or leave it out with "without": ["${part}"].`,
				);
			} else {
				found.set(name, {
					entity,
					part,
					origin,
					spec: {
						...ofTenant(spec as Json, only.repository, settings),
						...(kind === "subscription"
							? { on: `${entity}.${String(settings.on)}` }
							: {}),
						run: `${only.command}.${only.operation}`,
					},
				});
			}
		}
	}
	return found;
}

/** `scope` with the events of formulas among those of each entity; one of a name the entity has is refused. */
function withFormulaEvents(
	input: object,
	scope: Scope,
	issues: SpecIssue[],
): Scope {
	const decls = new Map(scope.decls);
	for (const [name, plan] of expansionOf(input)?.plans ?? []) {
		const decl = decls.get(name);
		if (decl === undefined) continue;
		const events: Record<string, unknown[]> = {
			...eventListsOf(decl.spec.events),
		} as never;
		const owners = new Map<string, string>();
		for (const list of Object.values(events)) {
			for (const each of list) {
				owners.set((each as { name: string }).name, "the entity");
			}
		}
		let added = false;
		for (const part of plan?.parts ?? []) {
			if (part.kind !== "events") continue;
			const { formula } = part.origin;
			const names = eventNamesOf(
				part.value as (...args: never[]) => EntityEvents,
			);
			for (const cycle of EVENT_KEYS) {
				for (const event of names?.[cycle] ?? []) {
					const owner = owners.get(event);
					if (owner !== undefined && owner !== formula) {
						issues.push(
							issue(
								["entities", name, "formulas"],
								"formula_conflict",
								`The formula "${formula}" gives "${name}" the event "${event}", which ${owner === "the entity" ? owner : `the formula "${owner}"`} already has: rename yours, or leave out the events of the formula with "without": ["events"].`,
							),
						);
						continue;
					}
					owners.set(event, formula);
					events[cycle] = [...(events[cycle] ?? []), { name: event }];
					added = true;
				}
			}
		}
		if (added)
			decls.set(name, { ...decl, spec: { ...decl.spec, events } } as Decl);
	}
	return { ...scope, decls };
}

/** Checks the jobs and the subscriptions of `input`, a complete spec, with those its formulas give; `more` checks each kind further. */
export function checkDeliveries(
	input: Json,
	scope: Scope,
	issues: SpecIssue[],
	more: (
		kind: "job" | "subscription",
		input: Json,
		scope: Scope,
		issues: SpecIssue[],
	) => void,
): void {
	const check = (
		kind: "job" | "subscription",
		over: Scope,
		basic: (input: Json, scope: Scope, issues: SpecIssue[]) => void,
	): void => {
		const rules: typeof basic = (...args) => {
			basic(...args);
			more(kind, ...args);
		};
		const key = `${kind}s`;
		const given = givenOf(input, kind, issues);
		const [first] = given.values();
		const own = input[key];
		if (first === undefined || (own !== undefined && !isObject(own))) {
			rules(input, over, issues);
			return;
		}
		const found: SpecIssue[] = [];
		rules(
			{
				...input,
				[key]: {
					...own,
					...Object.fromEntries(
						[...given].map(([name, { spec }]) => [name, spec]),
					),
				},
			},
			over,
			found,
		);
		/** A message on something else names a part by its formula, as the author knows it. */
		const inWords = (message: string): string =>
			[...given].reduce(
				(text, [name, { part, origin }]) =>
					text.replaceAll(
						`${kind} "${name}"`,
						`${kind} "${part}" of the formula "${origin.formula}"`,
					),
				message,
			);
		for (const each of found) {
			const [collection, name] = each.path;
			const one =
				collection !== key
					? undefined
					: name === undefined
						? // Of all of them: of the formula, when the author wrote none.
							Object.keys(plain(own)).length === 0
							? first
							: undefined
						: given.get(String(name));
			issues.push(
				one === undefined
					? { ...each, message: inWords(each.message) }
					: {
							path: ["entities", one.entity, "formulas"],
							code: each.code,
							message: `The ${kind} "${one.part}" of the formula "${one.origin.formula}": ${each.message}`,
						},
			);
		}
	};
	check("job", scope, checkJobs);
	check(
		"subscription",
		withFormulaEvents(input, scope, issues),
		checkSubscriptions,
	);
}
