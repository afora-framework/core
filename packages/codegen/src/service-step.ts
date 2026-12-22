import { everyStepOf } from "./nested-steps";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { ServiceCatalogEntry, SpecIssue } from "./spec/types";

type Path = readonly (string | number)[];
type Meant = Parameters<typeof issue>[3];

/**
 * Whether a step can name the method `name`: the pattern of the core, which
 * takes no `$`, and nothing that every object has.
 */
const isMethodName = (name: string): boolean =>
	/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !(name in Object.prototype);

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

/** Whether `value` is the `methods` of a catalog entry. */
export function isServiceMethods(value: unknown): boolean {
	const isCount = (count: unknown) =>
		Number.isSafeInteger(count) && (count as number) >= 0;
	return (
		isObject(value) &&
		Object.entries(value).every(
			([name, count]) =>
				isMethodName(name) &&
				(isCount(count) ||
					(Array.isArray(count) &&
						count.length === 2 &&
						count.every(isCount) &&
						count[0] <= count[1])),
		)
	);
}

/**
 * Checks each `service` step against the `methods` its catalog entry states:
 * that there is one of that name, and that it takes that many arguments. What
 * a factory written by hand makes, or an entry without `methods`, is known to
 * TypeScript only, which checks the generated steps.
 */
export function checkServiceCalls(
	scope: Scope,
	catalog: readonly ServiceCatalogEntry[],
	issues: SpecIssue[],
): void {
	const methodsOf = new Map(
		catalog
			.filter((entry) => isObject(entry) && isServiceMethods(entry.methods))
			.map((entry) => [entry.name, entry.methods ?? {}]),
	);
	if (methodsOf.size === 0) return;
	const own = [...scope.decls.values()].filter(
		(decl: Decl) => decl.kind === "useCase" && decl.via === undefined,
	);
	for (const { name, spec } of own) {
		for (const { step, path } of everyStepOf(spec.implementation)) {
			const [key, method] = serviceCallOf(step.service) ?? [];
			if (key === undefined || method === undefined) continue;
			const service = serviceNameOf(key, spec.dependencies, scope);
			const made = service && scope.serviceNames.get(service);
			const use = isObject(made) ? made.use : undefined;
			const methods = typeof use === "string" ? methodsOf.get(use) : undefined;
			if (methods === undefined) continue;
			const here: Path = ["useCases", name, "implementation", ...path];
			if (!Object.hasOwn(methods, method)) {
				const among = Object.keys(methods);
				issues.push(
					issue(
						[...here, "service"],
						"unknown_method",
						`"${use}" has no "${method}" method. It has: ${among.join(", ")}.`,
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
					`"${method}" of "${use}" takes ${fewest === most ? fewest : `${fewest} to ${most}`} argument(s), got ${given}.`,
				),
			);
		}
	}
}
