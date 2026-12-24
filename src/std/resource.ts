import { formulaPlanOf } from "../core/formula/entity";
import { InvalidFormula } from "../core/formula/exceptions";
import { operationNamesOf, placeFormulas } from "../core/formula/place";
import {
	type ResourceBatch,
	withResourceBatch,
} from "../core/formula/resource";
import type { FormulaPlan } from "../core/formula/types/formula.interface";
import { recordNameOf } from "../core/record/name";
import { findState } from "../core/repository/state";
import type { AnyRepository } from "../core/repository/types/repository.interface";
import { formulaUseCaseOf, useCaseOriginOf } from "../core/use-case/plugin";
import type { AccessDeclaration } from "../core/use-case/types/access.interface";
import type { RouteSettings } from "../core/use-case/types/route.interface";
import type { AnyUseCaseClass } from "../core/use-case/use-case";
import { StdUseCases } from "./use-cases/index";
import type {
	FormulaOperationName,
	NamedOperations,
	ResourceAction,
	ResourceNames,
	ResourceOperations,
	ResourceOptions,
	StdUseCaseContext,
} from "./use-cases/types";

const ACTIONS: readonly ResourceAction[] = [
	"create",
	"get",
	"list",
	"update",
	"delete",
];

/** The route of each operation of a resource at `path`. */
function routeOf(action: ResourceAction, path: string): RouteSettings {
	switch (action) {
		case "create":
			return { method: "post", path, status: 201 };
		case "list":
			return { method: "get", path };
		case "get":
			return { method: "get", path: `${path}/{id}` };
		case "update":
			return { method: "patch", path: `${path}/{id}` };
		default:
			return { method: "delete", path: `${path}/{id}` };
	}
}

type Make = (repository: AnyRepository, options: object) => AnyUseCaseClass;

/**
 * The class `make` gives for `options` with the name it has by default among
 * them, for a standard use case: written out, as generated code does, the
 * same declaration is the same in `describe()`.
 */
function named(
	make: (options: Readonly<Record<string, unknown>>) => AnyUseCaseClass,
	options: Readonly<Record<string, unknown>>,
): AnyUseCaseClass {
	const UseCase = make(options);
	const plugin = useCaseOriginOf(UseCase)?.plugin;
	return options.name === undefined &&
		plugin !== undefined &&
		(StdUseCases.list as readonly unknown[]).includes(plugin)
		? make({ name: UseCase.useCaseName, ...options })
		: UseCase;
}

/** The use cases of a resource over an entity with formulas, those of `plan` included. */
function withFormulas(
	repository: AnyRepository,
	options: ResourceOptions,
	actions: readonly ResourceAction[],
	plan: FormulaPlan,
	ctx: StdUseCaseContext,
): object {
	const source = findState(repository)?.name ?? recordNameOf(repository.entity);
	const { path, access, names } = options;
	const placed = placeFormulas(plan, { source, path, access, actions });
	const operationOf = operationNamesOf(
		names,
		[...actions, ...placed.useCases.map(({ name }) => name)],
		(reason) => {
			throw new InvalidFormula({ source, details: { reason } });
		},
	);
	const made: Record<string, AnyUseCaseClass> = {};
	const given: Record<string, ResourceBatch["given"][string]> = {};
	for (const action of actions) {
		const allowed = placed.accessOf(action);
		const added = placed.operations[action];
		const UseCase = named(
			(settings) => (ctx[action] as unknown as Make)(repository, settings),
			{
				...added?.options,
				route: routeOf(action, path),
				...(allowed === undefined ? {} : { access: allowed }),
			},
		);
		made[action] = UseCase;
		if (added !== undefined) {
			given[action] = { useCase: UseCase, origins: added.origins, added: true };
		}
	}
	for (const {
		name,
		plugin,
		origin,
		options,
		route,
		access,
	} of placed.useCases) {
		const make =
			typeof plugin === "string"
				? (ctx as unknown as Readonly<Record<string, unknown>>)[plugin]
				: plugin.make;
		const UseCase = named(
			(settings) => {
				const made = formulaUseCaseOf(make, repository, settings, {
					...origin,
					useCase: name,
				});
				if (made !== undefined) return made;
				throw new InvalidFormula({
					source: origin.formula,
					details: {
						reason: `its use case "${name}" is made by "${String(plugin)}", which the command has no plugin for`,
					},
				});
			},
			{
				...options,
				...(route === undefined ? {} : { route }),
				access,
			},
		);
		made[name] = UseCase;
		given[name] = { useCase: UseCase, origins: [origin], added: false };
	}
	const useCases = Object.fromEntries(
		Object.entries(made).map(([operation, UseCase]) => [
			operationOf[operation] as string,
			UseCase,
		]),
	);
	return withResourceBatch(useCases, {
		repository,
		path,
		actions,
		...(access === undefined ? {} : { access }),
		made: Object.freeze(made),
		names: Object.freeze(operationOf),
		given,
	});
}

/**
 * The use cases of a CRUD resource over `repository`, for the `useCases` of
 * `commandOf`: the standard `create`, `get`, `list`, `update` and `delete`,
 * each with the route of a REST resource at `path`.
 *
 * ```ts
 * const Blog = commandOf({
 * 	name: "Blog",
 * 	useCases: resourceOf(Posts, { path: "/posts" }),
 * });
 * // POST /posts (201), GET /posts, GET /posts/{id}, PATCH /posts/{id}, DELETE /posts/{id}
 * ```
 *
 * It is only a shortcut for
 * `(ctx) => ({ create: ctx.create(Posts, { route }), ... })`: the command it
 * goes into is an ordinary one, and `describe()` shows the same standard use
 * cases. `actions` picks some of the operations, and `access` says who may
 * call them. A repository that lacks the action of an operation throws
 * `UseCaseUnavailable` when the command is declared. For anything else an
 * operation needs (`omit`, `owner`, hooks), write that one with `ctx` and
 * spread the rest: `(ctx) => ({ ...resourceOf(Posts, options)(ctx), create: ctx.create(Posts, { ... }) })`.
 *
 * The use cases the formulas of the entity give (`formulas` of `entityOf`)
 * come with them, under `path` and with their access; `actions: []` gives only
 * those. One whose access neither the formula nor `access` says is refused.
 * `names` calls an operation something else in the command, for two resources
 * that have it.
 */
export function resourceOf<
	Repository extends AnyRepository,
	const Actions extends readonly ResourceAction[] = readonly [
		"create",
		"get",
		"list",
		"update",
		"delete",
	],
	const Names extends ResourceNames<
		ResourceAction | FormulaOperationName<Repository>
	> = Record<never, never>,
>(
	repository: Repository,
	options: ResourceOptions<Actions, FormulaOperationName<Repository>> & {
		readonly names?: Names;
	},
): (
	ctx: StdUseCaseContext,
) => NamedOperations<ResourceOperations<Repository, Actions[number]>, Names> {
	const actions = options.actions ?? ACTIONS;
	const { access } = options;
	const byAction =
		access !== undefined &&
		Object.keys(access).some((key) =>
			(ACTIONS as readonly string[]).includes(key),
		);
	const accessOf = (action: ResourceAction): AccessDeclaration | undefined =>
		byAction
			? (access as Partial<Record<ResourceAction, AccessDeclaration>>)[action]
			: (access as AccessDeclaration | undefined);
	type Given = NamedOperations<
		ResourceOperations<Repository, Actions[number]>,
		Names
	>;
	const plan = formulaPlanOf(repository.entity);
	if (plan !== undefined) {
		return (ctx) =>
			withFormulas(repository, options, actions, plan, ctx) as Given;
	}
	const operationOf = operationNamesOf(options.names, actions, (reason) => {
		throw new InvalidFormula({
			source: findState(repository)?.name ?? recordNameOf(repository.entity),
			details: { reason },
		});
	});
	return (ctx) => {
		const useCases: Record<string, unknown> = {};
		for (const action of actions) {
			const declared = accessOf(action);
			const make = ctx[action] as unknown as (
				repository: AnyRepository,
				options: object,
			) => unknown;
			useCases[operationOf[action] as string] = make(repository, {
				route: routeOf(action, options.path),
				...(declared === undefined ? {} : { access: declared }),
			});
		}
		return useCases as Given;
	};
}
