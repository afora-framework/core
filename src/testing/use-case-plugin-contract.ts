import { applicationOf } from "../core/application/application";
import { isCurrentDeliveryDeclaration } from "../core/delivery/current";
import { isEnvironment } from "../core/environment/environment";
import { Exception } from "../core/exception/exception";
import { isLoggerDeclaration } from "../core/logger/logger";
import { recordNameOf } from "../core/record/name";
import { hasPlugin, isVersion } from "../core/record/plugin";
import { inMemoryProvider } from "../core/repository/in-memory";
import { isRepository, repositoryOf } from "../core/repository/repository";
import { inspectRepository } from "../core/repository/state";
import type { AnyRepository } from "../core/repository/types/repository.interface";
import {
	InvalidUseCasePlugin,
	UseCaseUnavailable,
} from "../core/use-case/exceptions";
import { useCaseOriginOf } from "../core/use-case/plugin";
import { useCaseCatalogOf } from "../core/use-case/plugin-catalog";
import { isService } from "../core/use-case/service";
import type { AnyUseCasePlugin } from "../core/use-case/types/plugin.interface";
import {
	type AnyUseCaseClass,
	isUseCaseClass,
} from "../core/use-case/use-case";
import type { ContractRunner } from "./provider-contract";

/** What {@link useCasePluginContract} takes besides the runner and the plugin. */
export interface UseCasePluginContractOptions {
	/**
	 * Makes a fresh repository the plugin can serve: its entity has the
	 * record plugins and the repository the actions `requires` names, on
	 * `inMemoryProvider()` or the provider of the package.
	 */
	readonly target: () => AnyRepository;
	/**
	 * The options to make use cases with, each a plain object; `[{}]` by
	 * default. With two or more, the first two must give two classes.
	 */
	readonly options?: readonly object[];
	/**
	 * Makes a repository that lacks what `requires` names. By default, a
	 * repository of the entity of `target` without the actions `requires`
	 * names, when it names any; without either, the case is skipped.
	 */
	readonly missing?: () => AnyRepository;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const JSON_KEYS = ["kind", "name", "version", "description", "requires"];
/** An action for a repository that keeps none of those of `target`. */
const FALLBACK_ACTIONS = ["count", "findMany", "create", "findById"];

/** How a value reads in a message. */
function show(value: unknown): string {
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

/** How a thrown value reads in a message. */
function describeError(error: unknown): string {
	return error instanceof Error
		? `${error.name}: ${error.message}`
		: String(error);
}

/** Whether `a` and `b` hold the same JSON, keys in any order. */
function sameJson(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((item, index) => sameJson(item, b[index]))
		);
	}
	if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
	const keys = Object.keys(a);
	return (
		keys.length === Object.keys(b).length &&
		keys.every(
			(key) =>
				Object.hasOwn(b, key) &&
				sameJson(
					(a as Record<string, unknown>)[key],
					(b as Record<string, unknown>)[key],
				),
		)
	);
}

/**
 * The registrations an application needs for `UseCase`: the use case, and
 * what it depends on at any depth, each under the name it is declared by.
 */
function registrationsOf(UseCase: AnyUseCaseClass): {
	readonly useCases: Record<string, AnyUseCaseClass>;
	readonly entities: Record<string, unknown>;
	readonly repositories: Record<string, unknown>;
	readonly environments: Record<string, unknown>;
	readonly services: Record<string, () => undefined>;
} {
	const useCases: Record<string, AnyUseCaseClass> = {};
	const entities: Record<string, unknown> = {};
	const repositories: Record<string, unknown> = {};
	const environments: Record<string, unknown> = {};
	const services: Record<string, () => undefined> = {};
	const seen = new Set<unknown>();
	let count = 0;
	const visit = (Current: AnyUseCaseClass) => {
		if (seen.has(Current)) return;
		seen.add(Current);
		useCases[Current.useCaseName] = Current;
		for (const dependency of Object.values(Current.dependencies ?? {})) {
			if (seen.has(dependency)) continue;
			if (isUseCaseClass(dependency)) visit(dependency);
			else if (isRepository(dependency)) {
				seen.add(dependency);
				repositories[`Repository${count++}`] = dependency;
				entities[recordNameOf(dependency.entity)] = dependency.entity;
			} else if (isEnvironment(dependency)) {
				seen.add(dependency);
				environments[`Environment${count++}`] = dependency;
			} else if (isService(dependency)) {
				services[dependency.name] = () => undefined;
			} else if (
				!isLoggerDeclaration(dependency) &&
				!isCurrentDeliveryDeclaration(dependency)
			) {
				seen.add(dependency);
			}
		}
	};
	visit(UseCase);
	return { useCases, entities, repositories, environments, services };
}

/**
 * The contract test of a use case plugin (made by `useCasePluginOf`, or an
 * object of the same shape): what every plugin promises, each as a case of
 * `runner`. What the use cases it makes do on real input stays the tests of
 * its author.
 *
 * - `plugin.toJSON()` is `{ kind: "use-case-plugin", name, version,
 *   description?, requires }`, the name an identifier and the version
 *   semantic;
 * - `make(repository, options)` gives the same class for the same
 *   repository and equal options, another for another repository (and for
 *   the first two `options`, when given), and `useCaseOriginOf` of the class
 *   gives the plugin, the repository and the options;
 * - the class registers in an application with what it depends on, and
 *   `app.describe()` describes it;
 * - a repository that lacks what `requires` names makes `make` throw
 *   `UseCaseUnavailable`, whose `details.missing` names what lacks; what is
 *   not a repository, and options that are not a plain object, make it
 *   throw `InvalidUseCasePlugin`;
 * - `useCaseCatalogOf(plugin).resolve(name)` and
 *   `resolve("name@<version>")` give the plugin.
 *
 * A failure names the plugin and says what to change. It imports nothing
 * of the Std catalog and uses only Web APIs.
 *
 * @example
 * ```ts
 * import { describe, expect, it } from "bun:test";
 * import {
 * 	blueprintOf,
 * 	entityOf,
 * 	inMemoryProvider,
 * 	repositoryOf,
 * 	StdUseCases,
 * } from "@afora/core";
 * import { useCasePluginContract } from "@afora/core/testing";
 *
 * class Post extends entityOf(blueprintOf((ctx) => ({ title: ctx.text }))) {}
 *
 * useCasePluginContract({ describe, it, expect }, StdUseCases.plugins.get, {
 * 	target: () =>
 * 		repositoryOf({
 * 			entity: Post,
 * 			actions: ["findById"],
 * 			provider: inMemoryProvider(),
 * 		}),
 * });
 * ```
 */
export function useCasePluginContract(
	runner: ContractRunner,
	plugin: AnyUseCasePlugin,
	options: UseCasePluginContractOptions,
): void {
	const { describe, it } = runner;
	if (
		typeof plugin !== "object" ||
		plugin === null ||
		typeof plugin.make !== "function"
	) {
		throw new TypeError(
			"useCasePluginContract: expected a use case plugin, made by useCasePluginOf.",
		);
	}
	const { target, missing } = options ?? ({} as never);
	if (typeof target !== "function") {
		throw new TypeError(
			"useCasePluginContract: expected options.target to be a function that makes a repository the plugin can serve.",
		);
	}
	const tried = options.options ?? [{}];
	if (!Array.isArray(tried) || tried.length === 0) {
		throw new TypeError(
			"useCasePluginContract: expected options.options to list at least one object of options.",
		);
	}
	const name = String(plugin.name);
	const fail = (message: string): never => {
		throw new Error(`Use case plugin "${name}": ${message}`);
	};
	const make = (repository: unknown, given?: unknown): AnyUseCaseClass =>
		(
			plugin.make as (repository: unknown, options?: unknown) => AnyUseCaseClass
		)(repository, given);
	/** A class made for `repository` and `given`, or a failure that names them. */
	const madeOf = (repository: AnyRepository, given: object) => {
		try {
			return make(repository, given);
		} catch (error) {
			return fail(
				`make(target(), ${show(given)}) throws (${describeError(error)}): target must give a repository the plugin can serve.`,
			);
		}
	};
	/** The repository that lacks what `requires` names, if one can be made. */
	const lacking = (): AnyRepository | undefined => {
		if (missing !== undefined) return missing();
		const actions = plugin.requires?.actions ?? [];
		if (actions.length === 0) return undefined;
		const info = inspectRepository(target());
		if (info === undefined) return undefined;
		const kept = info.actions.filter((action) => !actions.includes(action));
		// A repository declares one action at least.
		if (kept.length === 0) {
			const other = FALLBACK_ACTIONS.find(
				(action) => !actions.includes(action),
			);
			if (other !== undefined) kept.push(other);
		}
		try {
			return repositoryOf({
				entity: info.entity,
				actions: kept,
				deletion: info.deletion,
				provider: inMemoryProvider(),
			} as never) as unknown as AnyRepository;
		} catch (error) {
			return fail(
				`no repository without the actions of requires can be made from target (${describeError(error)}): give options.missing.`,
			);
		}
	};

	describe(`use case plugin contract (${name})`, () => {
		it("toJSON() has its documented shape", () => {
			const json = plugin.toJSON() as unknown as Record<string, unknown>;
			const extra = Object.keys(json).filter((key) => !JSON_KEYS.includes(key));
			if (extra.length > 0) {
				fail(`toJSON() has keys it does not document: ${extra.join(", ")}.`);
			}
			if (json.kind !== "use-case-plugin") {
				fail(`toJSON().kind is ${show(json.kind)}, not "use-case-plugin".`);
			}
			if (typeof json.name !== "string" || !NAME.test(json.name)) {
				fail(`toJSON().name ${show(json.name)} is not an identifier.`);
			}
			if (json.name !== plugin.name || json.version !== plugin.version) {
				fail(
					`toJSON() gives ${show(json.name)}@${show(json.version)}, the plugin ${show(plugin.name)}@${show(plugin.version)}.`,
				);
			}
			if (!isVersion(json.version)) {
				fail(`toJSON().version ${show(json.version)} is not semantic.`);
			}
			if (
				json.description !== undefined &&
				typeof json.description !== "string"
			) {
				fail("toJSON().description is not a string.");
			}
			const requires = json.requires as
				| { readonly actions?: unknown; readonly plugins?: unknown }
				| undefined;
			const names = (list: unknown) =>
				Array.isArray(list) &&
				list.every((item) => typeof item === "string" && item !== "");
			if (
				typeof requires !== "object" ||
				requires === null ||
				!names(requires.actions) ||
				!names(requires.plugins)
			) {
				fail(
					`toJSON().requires is ${show(requires)}, not { actions, plugins }, two lists of names.`,
				);
			}
			if (!sameJson(JSON.parse(JSON.stringify(json)), json)) {
				fail("toJSON() is not JSON: it changes through JSON.stringify.");
			}
		});

		it("make gives one class per repository and equal options, and useCaseOriginOf gives where it comes from", () => {
			const repository = target();
			const classes: AnyUseCaseClass[] = [];
			for (const given of tried) {
				const UseCase = madeOf(repository, given);
				classes.push(UseCase);
				if (!isUseCaseClass(UseCase)) {
					fail(
						`make(target(), ${show(given)}) does not give a use case class.`,
					);
				}
				const again = madeOf(repository, { ...given });
				if (again !== UseCase) {
					fail(
						`make gives another class for the same repository and equal options ${show(given)}: a command, an application and a test that make it must name the same use case.`,
					);
				}
				const origin = useCaseOriginOf(UseCase);
				if (
					origin?.plugin !== plugin ||
					origin.repository !== repository ||
					!sameJson(origin.options, given)
				) {
					fail(
						`useCaseOriginOf of what make(target(), ${show(given)}) gives is not { plugin, repository, options } of that call.`,
					);
				}
				if (madeOf(target(), given) === UseCase) {
					fail(
						`make gives the same class for two repositories (options ${show(given)}).`,
					);
				}
			}
			if (classes.length > 1 && classes[0] === classes[1]) {
				fail(
					`make gives the same class for the options ${show(tried[0])} and ${show(tried[1])}.`,
				);
			}
		});

		it("the class it makes registers in an application, which describes it", () => {
			for (const given of tried) {
				const UseCase = madeOf(target(), given);
				const registered = registrationsOf(UseCase);
				let app: { describe(): { useCases: Record<string, unknown> } };
				try {
					app = applicationOf({
						name: "contract",
						...registered,
					} as never) as never;
				} catch (error) {
					return fail(
						`the class of ${show(given)} does not register in an application with what it depends on: ${describeError(error)}.`,
					);
				}
				if (app.describe().useCases[UseCase.useCaseName] === undefined) {
					fail(
						`app.describe() does not describe "${UseCase.useCaseName}", the class of ${show(given)}.`,
					);
				}
			}
		});

		it("make throws UseCaseUnavailable for a repository that lacks what requires names", () => {
			const repository = lacking();
			if (repository === undefined) return;
			const expected = {
				actions: (plugin.requires?.actions ?? []).filter(
					(action) =>
						!(repository.actions as readonly string[]).includes(action),
				),
				plugins: (plugin.requires?.plugins ?? []).filter(
					(record) => !hasPlugin(repository.entity, record),
				),
			};
			if (expected.actions.length === 0 && expected.plugins.length === 0) {
				fail(
					"missing gives a repository with every action and record plugin requires names.",
				);
			}
			let thrown: unknown;
			try {
				make(repository, tried[0]);
			} catch (error) {
				thrown = error;
			}
			if (thrown === undefined) {
				fail(
					`make accepts a repository that lacks ${show(expected)}: it must check requires and throw UseCaseUnavailable.`,
				);
			}
			if (!(thrown instanceof Exception) || !thrown.is(UseCaseUnavailable)) {
				fail(
					`make throws ${describeError(thrown)} for a repository that lacks ${show(expected)}, where UseCaseUnavailable is expected.`,
				);
			}
			const given = (thrown as Exception<{ missing?: unknown }>).details
				?.missing;
			if (!sameJson(given, expected)) {
				fail(
					`UseCaseUnavailable gives details.missing ${show(given)}, where the repository lacks ${show(expected)}.`,
				);
			}
		});

		it("make throws InvalidUseCasePlugin for what is not a repository and for options that are not a plain object", () => {
			const repository = target();
			for (const [what, call] of [
				["a value that is not a repository", () => make({}, tried[0])],
				["a list as options", () => make(repository, [])],
				["a string as options", () => make(repository, "options")],
				["a date as options", () => make(repository, new Date(0))],
			] as const) {
				let thrown: unknown;
				try {
					call();
				} catch (error) {
					thrown = error;
				}
				if (
					!(thrown instanceof Exception) ||
					!thrown.is(InvalidUseCasePlugin)
				) {
					fail(
						`make with ${what} ${thrown === undefined ? "does not throw" : `throws ${describeError(thrown)}`}, where InvalidUseCasePlugin is expected.`,
					);
				}
			}
		});

		it("useCaseCatalogOf(plugin).resolve gives the plugin by name and by name@version", () => {
			let catalog: ReturnType<typeof useCaseCatalogOf>;
			try {
				catalog = useCaseCatalogOf(plugin);
			} catch (error) {
				return fail(
					`useCaseCatalogOf does not take it: ${describeError(error)}.`,
				);
			}
			for (const reference of [name, `${name}@${plugin.version}`]) {
				let resolved: unknown;
				try {
					resolved = catalog.resolve(reference);
				} catch (error) {
					fail(`resolve(${show(reference)}) throws (${describeError(error)}).`);
				}
				if (resolved !== plugin) {
					fail(`resolve(${show(reference)}) does not give the plugin.`);
				}
			}
		});
	});
}
