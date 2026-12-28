import type { AnyCommand } from "../command/types/command.interface";
import { lifecycleEventsOf } from "../entity/event";
import { findState } from "../repository/state";
import type { RepositoryScope } from "../repository/types/repository.interface";
import { isPlain } from "../use-case/steps/references";
import { formulaPartsOf, formulaPlanOf } from "./entity";
import { FormulaConflict, InvalidFormula } from "./exceptions";
import { formulaServedBy } from "./replaced";
import type { FormulaOrigin, FormulaPart } from "./types/formula.interface";

/** An entity an application registers, and the name it has there. */
interface RegisteredEntity {
	readonly name: string;
	readonly value: unknown;
}

/** The formula of each job, subscription and view one gave, by what declares it. */
const origins = new WeakMap<object, FormulaOrigin>();

/** The formula `declaration`, the settings of a job or a subscription or a view, comes from. @internal */
export const formulaOfDeclaration = (
	declaration: unknown,
): FormulaOrigin | undefined =>
	typeof declaration === "object" && declaration !== null
		? origins.get(declaration)
		: undefined;

const capital = (text: string): string =>
	`${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The name a job or a subscription of a formula has in an application: `postPurge` for `purge` of `Post`. @internal */
export const formulaDeclarationName = (entity: string, part: string): string =>
	`${entity.charAt(0).toLowerCase()}${entity.slice(1)}${capital(part)}`;

/** The name a view of a formula has in an application: `PostSummary` for `summary` of `Post`. @internal */
export const formulaViewName = (entity: string, part: string): string =>
	`${entity}${capital(part)}`;

/** What an application says of a formula that has yet to be served, or `served`, by the entity. */
interface DeclaredParts {
	readonly served: ReadonlyMap<unknown, ReadonlySet<FormulaPart>>;
	readonly pending: readonly string[];
}

const declaredParts = new WeakMap<object, DeclaredParts[]>();

/** Keeps for the applications that extend `application` which parts it declared. @internal */
export function setFormulaDeclarations(
	application: object,
	all: readonly DeclaredParts[],
): void {
	declaredParts.set(application, [...all]);
}

/**
 * Refuses to start the application `source` with a job or a subscription of a
 * formula that no command of it serves. It may be declared: another one that
 * extends it can serve them. @internal
 */
export function checkFormulaDeclarations(
	source: string,
	all: readonly DeclaredParts[],
): void {
	const [reason] = all.flatMap(({ pending }) => pending);
	if (reason !== undefined) {
		throw new InvalidFormula({ source, details: { reason } });
	}
}

/** `"<Command>.<operation>"` of the one operation that serves the use case `run` of the formula of `entity`, or why there is none. */
function servedBy(
	source: string,
	entity: RegisteredEntity,
	part: FormulaPart,
	run: string,
	commands: Iterable<{ readonly name: string; readonly value: unknown }>,
):
	| { readonly run: string; readonly scope: RepositoryScope | undefined }
	| { readonly missing: string } {
	const found: string[] = [];
	let scope: RepositoryScope | undefined;
	for (const { name, value } of commands) {
		for (const [operation, UseCase] of Object.entries(
			(value as AnyCommand).useCases,
		)) {
			const served = formulaServedBy(UseCase);
			if (
				served?.origin.formula === part.origin.formula &&
				served.part === run &&
				findState(served.repository)?.entity === entity.value
			) {
				found.push(`${name}.${operation}`);
				scope = findState(served.repository)?.scope;
			}
		}
	}
	const [only] = found;
	if (only !== undefined && found.length === 1) return { run: only, scope };
	const reason = `the ${part.kind} "${part.name}" of the formula "${part.origin.formula}" on "${entity.name}" runs "${run}", which ${
		found.length === 0
			? "no command serves: give it to one with resourceOf"
			: `${found.join(" and ")} serve: only one can`
	}, or leave it out with { use, without: ["${part.name}"] }`;
	if (only === undefined) return { missing: reason };
	throw new InvalidFormula({ source, details: { reason } });
}

/**
 * The jobs or the subscriptions `declared` by the application `source`, with
 * those of the formulas of `entities` that no application it extends declared.
 * One of a name already declared is refused, and one no command serves waits
 * for an application that does. @internal
 */
export function withFormulaDeclarations(
	source: string,
	kind: "job" | "subscription",
	declared: unknown,
	entities: readonly RegisteredEntity[],
	commands: readonly { readonly name: string; readonly value: unknown }[],
	extended: readonly object[],
): { readonly declared: unknown; readonly parts: DeclaredParts } {
	const served = new Map<unknown, Set<FormulaPart>>();
	const serve = (entity: unknown, part: FormulaPart): void => {
		served.set(entity, (served.get(entity) ?? new Set()).add(part));
	};
	for (const application of extended) {
		for (const inherited of declaredParts.get(application) ?? []) {
			for (const [entity, all] of inherited.served) {
				for (const part of all) if (part.kind === kind) serve(entity, part);
			}
		}
	}
	const pending: string[] = [];
	const parts = entities.flatMap((entity) =>
		formulaPartsOf(entity.value, kind).flatMap((part) =>
			served.get(entity.value)?.has(part) ? [] : [{ entity, part }],
		),
	);
	// What is not an object of them is refused by the application.
	if (parts.length === 0 || (declared !== undefined && !isPlain(declared))) {
		return { declared, parts: { served, pending } };
	}
	const all: Record<string, unknown> = { ...(declared as object) };
	for (const { entity, part } of parts) {
		const name = formulaDeclarationName(entity.name, part.name);
		if (Object.hasOwn(all, name)) {
			throw new FormulaConflict({
				source,
				details: {
					formula: part.origin.formula,
					part: kind,
					name,
					owner: "the application, or another formula,",
				},
			});
		}
		const operation = servedBy(source, entity, part, part.value.run, commands);
		if ("missing" in operation) {
			pending.push(operation.missing);
			continue;
		}
		// `tenant` is the formula's word, not a setting of a subscription
		const { tenant, ...value } = part.value as typeof part.value & {
			readonly tenant?: true;
			readonly context?: object;
		};
		const { scope } = operation;
		const settings = {
			...value,
			...(part.kind === "subscription"
				? { on: `${entity.name}.${part.value.on}` }
				: {}),
			...(tenant && scope
				? {
						context: {
							...value.context,
							[scope.context]: `$event.${scope.key}`,
						},
					}
				: {}),
			run: operation.run,
		};
		origins.set(settings, part.origin);
		all[name] = settings;
		serve(entity.value, part);
	}
	return {
		declared: Object.keys(all).length === 0 ? declared : all,
		parts: { served, pending },
	};
}

/**
 * The views the formulas of `entity` give the application, by name, each with
 * the formula it comes from; its events are read, so that one of a name it
 * already has is refused here at the latest. @internal
 */
export function formulaViewsOf({ name, value }: RegisteredEntity): readonly {
	readonly name: string;
	readonly view: unknown;
	readonly origin: FormulaOrigin;
}[] {
	if (formulaPlanOf(value) === undefined) return [];
	lifecycleEventsOf(value as object);
	return formulaPartsOf(value, "view").map((part) => {
		const view = part.value(value as Parameters<typeof part.value>[0]);
		if (typeof view === "object" && view !== null) {
			origins.set(view, part.origin);
		}
		return {
			name: formulaViewName(name, part.name),
			view,
			origin: part.origin,
		};
	});
}
