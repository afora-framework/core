import type { AnyCommand } from "../command/types/command.interface";
import { lifecycleEventsOf } from "../entity/event";
import { findState } from "../repository/state";
import { useCaseOriginOf } from "../use-case/plugin";
import { isPlain } from "../use-case/steps/references";
import { formulaPartsOf, formulaPlanOf } from "./entity";
import { FormulaConflict, InvalidFormula } from "./exceptions";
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

/** `"<Command>.<operation>"` of the one operation that serves the use case `run` of the formula of `entity`. */
function servedBy(
	source: string,
	entity: RegisteredEntity,
	part: FormulaPart,
	run: string,
	commands: Iterable<{ readonly name: string; readonly value: unknown }>,
): string {
	const found: string[] = [];
	for (const { name, value } of commands) {
		for (const [operation, UseCase] of Object.entries(
			(value as AnyCommand).useCases,
		)) {
			const origin = useCaseOriginOf(UseCase);
			if (
				origin?.formula?.formula === part.origin.formula &&
				origin.formula.useCase === run &&
				findState(origin.repository)?.entity === entity.value
			) {
				found.push(`${name}.${operation}`);
			}
		}
	}
	const [only] = found;
	if (only !== undefined && found.length === 1) return only;
	throw new InvalidFormula({
		source,
		details: {
			reason: `the ${part.kind} "${part.name}" of the formula "${part.origin.formula}" on "${entity.name}" runs "${run}", which ${
				found.length === 0
					? "no command serves: give it to one with resourceOf"
					: `${found.join(" and ")} serve: only one can`
			}, or leave it out with { use, without: ["${part.name}"] }`,
		},
	});
}

/**
 * The jobs or the subscriptions `declared` by the application `source`, with
 * those of the formulas of `entities`, its own. One of a name already declared
 * is refused. @internal
 */
export function withFormulaDeclarations(
	source: string,
	kind: "job" | "subscription",
	declared: unknown,
	entities: readonly RegisteredEntity[],
	commands: readonly { readonly name: string; readonly value: unknown }[],
): unknown {
	const parts = entities.flatMap((entity) =>
		formulaPartsOf(entity.value, kind).map((part) => ({ entity, part })),
	);
	// What is not an object of them is refused by the application.
	if (parts.length === 0 || (declared !== undefined && !isPlain(declared))) {
		return declared;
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
		const settings = {
			...part.value,
			...(part.kind === "subscription"
				? { on: `${entity.name}.${part.value.on}` }
				: {}),
			run: servedBy(source, entity, part, part.value.run, commands),
		};
		origins.set(settings, part.origin);
		all[name] = settings;
	}
	return all;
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
