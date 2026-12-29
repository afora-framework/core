import { everyStepOf } from "./nested-steps";
import { type Decl, issue, type Scope } from "./scope";
import {
	isMethodName,
	isServiceMethods,
	type ServiceMethods,
} from "./service-methods";
import { isObject } from "./spec/field";
import type { ServiceCatalogEntry, SpecIssue } from "./spec/types";

type Path = readonly (string | number)[];
type Meant = Parameters<typeof issue>[3];

/** The `[dependency, method]` a `service` step names, when it names both. */
export function serviceCallOf(
	target: unknown,
): readonly [key: string, method: string] | undefined {
	const [key, method, ...rest] =
		typeof target === "string" ? target.split(".") : [];
	return key && method && rest.length === 0 ? [key, method] : undefined;
}

/** The service `key` names among the `dependencies` of a use case. */
function serviceNameOf(
	key: string,
	dependencies: unknown,
	scope: Scope,
): string | undefined {
	const name =
		isObject(dependencies) && Object.hasOwn(dependencies, key)
			? dependencies[key]
			: undefined;
	return typeof name === "string" &&
		!scope.decls.has(name) &&
		scope.serviceNames.has(name)
		? name
		: undefined;
}

/** Checks what a `service` step names: a service dependency and a method. */
export function checkServiceStep(
	target: unknown,
	dependencies: unknown,
	scope: Scope,
	fail: (code: string, message: string, field?: string, meant?: Meant) => void,
): void {
	const call = serviceCallOf(target);
	if (call === undefined) {
		fail(
			"invalid_step",
			'service must be "<service dependency>.<method>".',
			"service",
		);
		return;
	}
	const [key, method] = call;
	if (serviceNameOf(key, dependencies, scope) === undefined) {
		const known = isObject(dependencies) ? Object.keys(dependencies) : [];
		fail(
			"unknown_dependency",
			`"${key}" is not a service dependency: declare it in "services", and in "dependencies" under another name if you want one.`,
			"service",
			{
				name: key,
				among: [...known, ...scope.serviceNames.keys()].filter(
					(name) =>
						scope.serviceNames.has(name) ||
						serviceNameOf(name, dependencies, scope) !== undefined,
				),
			},
		);
	} else if (!isMethodName(method)) {
		fail(
			"invalid_step",
			`"${method}" cannot be the method of a service.`,
			"service",
		);
	}
}

/** The fewest and the most arguments an entry of `methods` gives. */
const boundsOf = (
	count: number | readonly [number, number],
): readonly [number, number] =>
	typeof count === "number" ? [count, count] : count;

/**
 * Checks each `service` step against the methods its service states: those
 * its declaration writes beside `import`, else those of the catalog entry of
 * its `use`. That there is one of that name, and that it takes that many
 * arguments. Without them, what a factory makes is known to TypeScript only,
 * which checks the generated steps.
 */
export function checkServiceCalls(
	scope: Scope,
	catalog: readonly ServiceCatalogEntry[],
	issues: SpecIssue[],
): void {
	const ofCatalog = new Map(
		catalog
			.filter((entry) => isObject(entry) && isServiceMethods(entry.methods))
			.map((entry) => [entry.name, entry.methods as ServiceMethods]),
	);
	if (ofCatalog.size === 0 && scope.serviceMethods.size === 0) return;
	const own = [...scope.decls.values()].filter(
		(decl: Decl) => decl.kind === "useCase" && decl.via === undefined,
	);
	for (const { name, spec } of own) {
		for (const { step, path } of everyStepOf(spec.implementation)) {
			const [key, method] = serviceCallOf(step.service) ?? [];
			if (key === undefined || method === undefined) continue;
			const service = serviceNameOf(key, spec.dependencies, scope);
			if (service === undefined) continue;
			const made = scope.serviceNames.get(service);
			const use =
				isObject(made) && typeof made.use === "string" ? made.use : undefined;
			const listed = scope.serviceMethods.get(service);
			const methods =
				listed ?? (use === undefined ? undefined : ofCatalog.get(use));
			if (methods === undefined) continue;
			const told = use ?? service;
			const here: Path = ["useCases", name, "implementation", ...path];
			if (!Object.hasOwn(methods, method)) {
				const among = Object.keys(methods);
				issues.push(
					issue(
						[...here, "service"],
						"unknown_method",
						// A list written in the spec may lack what the service has.
						listed === undefined
							? `"${told}" has no "${method}" method. It has: ${among.join(", ")}.`
							: `"methods" of "${told}" lists no "${method}". ${among.length === 0 ? "It lists none." : `It lists: ${among.join(", ")}.`}`,
						{ name: method, among },
					),
				);
				continue;
			}
			const [fewest, most] = boundsOf(methods[method] ?? 0);
			// A reference to a list is spread, so its length is known when it runs.
			if (typeof step.args === "string") continue;
			const given = Array.isArray(step.args) ? step.args.length : 0;
			if (given >= fewest && given <= most) continue;
			issues.push(
				issue(
					[...here, ...(step.args === undefined ? [] : ["args"])],
					"invalid_args",
					`"${method}" of "${told}" takes ${fewest === most ? fewest : `${fewest} to ${most}`} argument(s), got ${given}.`,
				),
			);
		}
	}
}
