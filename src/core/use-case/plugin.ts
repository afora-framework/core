import { isOwnInput, withSecretKeys } from "../record/mask";
import { hasPlugin, isVersion } from "../record/plugin";
import { isRepository } from "../repository/repository";
import { inspectRepository } from "../repository/state";
import type { AnyRepository } from "../repository/types/repository.interface";
import { Kind } from "../symbols/kind";
import { InvalidUseCasePlugin, UseCaseUnavailable } from "./exceptions";
import { compiledPairs, setJobPair } from "./job-pair";
import { UseCaseOrigin, useCaseOriginOf } from "./origin";
import { assertStoredKeys, storedKeysOf } from "./readable";
import { isPlain } from "./steps/references";
import { interpretedStepsOf } from "./steps/run";
import { useCaseTargetOf } from "./target";
import { withScopeContext } from "./tenant";
import type {
	AnyUseCasePlugin,
	FormulaUseCaseOrigin,
	IUseCasePlugin,
	UseCaseCompilation,
	UseCaseMaker,
	UseCasePartsCompilation,
	UseCasePluginSettings,
	UseCaseTargetInfo,
} from "./types/plugin.interface";
import { type AnyUseCaseClass, useCaseOf } from "./use-case";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** What makes the use case of a formula, by the `make` of its plugin. */
const formulaMakers = new WeakMap<
	object,
	(
		repository: unknown,
		options: unknown,
		formula: FormulaUseCaseOrigin,
		around?: UseCaseAround,
	) => AnyUseCaseClass
>();

/** What an entity puts around the use case of a formula. @internal */
export interface UseCaseAround {
	/** What tells it from another: the class is made once for each. */
	readonly key: Readonly<Record<string, unknown>>;
	/**
	 * The compilation with it; `keeps` when what it writes stands though it
	 * throws. It refuses one without steps.
	 */
	readonly apply: (
		compiled: UseCaseCompilation,
		keeps: boolean,
	) => UseCaseCompilation;
}

/**
 * The use case `make`, that of a plugin, gives for `repository` and
 * `options`, with the formula it comes from as its origin; `undefined` when
 * `make` is not of a plugin. @internal
 */
export function formulaUseCaseOf(
	make: unknown,
	repository: AnyRepository,
	options: Readonly<Record<string, unknown>>,
	formula: FormulaUseCaseOrigin,
	around?: UseCaseAround,
): AnyUseCaseClass | undefined {
	return typeof make === "function"
		? formulaMakers.get(make)?.(repository, options, formula, around)
		: undefined;
}

/** Numbers given to the classes and functions among options, to tell two options apart. */
const identities = new WeakMap<object, number>();
let nextIdentity = 0;

/** A text equal for equal options: keys in order, classes and functions by identity. */
function keyOf(value: unknown): string {
	if (typeof value === "function" || (typeof value === "object" && value)) {
		if (Array.isArray(value)) return `[${value.map(keyOf).join(",")}]`;
		if (isPlain(value)) {
			return `{${Object.keys(value)
				.sort()
				.filter((key) => value[key] !== undefined)
				.map((key) => `${JSON.stringify(key)}:${keyOf(value[key])}`)
				.join(",")}}`;
		}
		let identity = identities.get(value);
		if (identity === undefined) {
			identity = nextIdentity++;
			identities.set(value, identity);
		}
		return `#${identity}`;
	}
	return value === undefined ? "undefined" : JSON.stringify(value);
}

/** Whether `value` is a plugin made by `useCasePluginOf`. */
export function isUseCasePlugin(value: unknown): value is AnyUseCasePlugin {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "use-case-plugin"
	);
}

/** The `execute` that runs the `stream` of a plugin. */
const streaming = new WeakSet<object>();

/**
 * What `UseCase` runs of what a plugin compiled: its steps, or the `execute`
 * of its `stream`; `undefined` when its `execute` is hand-written. @internal
 */
export function compiledRunOf(UseCase: unknown): object | undefined {
	const { execute } = (UseCase as { readonly prototype: { execute?: object } })
		.prototype;
	return execute !== undefined && streaming.has(execute)
		? execute
		: interpretedStepsOf(UseCase);
}

/** The `execute` of a use case that answers with what `stream` gives. */
function executeStream(stream: UseCasePartsCompilation["stream"]) {
	async function* execute(
		this: {
			readonly input: unknown;
			readonly context: unknown;
			readonly signal: AbortSignal;
		},
		dependencies: unknown,
	) {
		return yield* stream(this.input, {
			dependencies,
			context: this.context,
			signal: this.signal,
		});
	}
	streaming.add(execute);
	return execute;
}

/** Whether `UseCase` still runs what the plugin that made it, or a class it extends, compiled. @internal */
export function isAsMade(UseCase: AnyUseCaseClass): boolean {
	let made: unknown = UseCase;
	while (typeof made === "function" && !Object.hasOwn(made, UseCaseOrigin)) {
		made = Object.getPrototypeOf(made);
	}
	if (typeof made !== "function") return false;
	const run = compiledRunOf(UseCase);
	return run !== undefined && run === compiledRunOf(made);
}

/**
 * Whether `UseCase` takes the version of the entity it expects: a standard
 * use case that changes a versioned entity, not a class that extends it with
 * an input of its own.
 */
export function isVersionedUseCase(UseCase: {
	readonly blueprint: { readonly properties: object };
}): boolean {
	return (
		useCaseOriginOf(UseCase)?.versioned === true &&
		Object.hasOwn(UseCase.blueprint.properties, "version")
	);
}

/** The compilations of the core that `keepWrites` marked, and the classes made of them. */
const keeping = new WeakSet<object>();

/**
 * Says that what a use case of the core writes must stand when it refuses the
 * call: a command with a transaction runs the class made of `made`, and
 * the one an application binds of that class, outside of it. Each write of it has to be atomic by itself. A class that
 * extends that one is not marked, since its own writes may count on the
 * transaction. No option of a plugin, so that none asks for it. @internal
 */
export function keepWrites<Made extends object>(made: Made): Made {
	keeping.add(made);
	return made;
}

/** Whether a command runs `UseCase` outside of its transaction. @internal */
export const keepsWrites = (UseCase: object): boolean => keeping.has(UseCase);

/** What runs once the use case of each target is made. */
const awaiting = new WeakMap<UseCaseTargetInfo, (() => void)[]>();

/**
 * Runs `record` once the use case a plugin compiles for `target` is made, and
 * never when its declaration is refused: what a declaration leaves for the
 * next ones is then only of use cases that exist. @internal
 */
export function onceMade(target: UseCaseTargetInfo, record: () => void): void {
	const known = awaiting.get(target);
	if (known) known.push(record);
	else awaiting.set(target, [record]);
}

/**
 * A use case that is made for a repository. `settings.compile` gets what is
 * known of the repository and its entity (`UseCaseTargetInfo`) and the
 * options of the call, and gives the settings of `useCaseOf` with `steps`,
 * or with `parts` and a `stream` that yields them (experimental);
 * `settings.requires` lists the actions and record plugins it cannot do
 * without. The plugin's `make(repository, options)` gives the class, the
 * same for the same repository and equal options.
 *
 * `Make` types that call: give it to say which repositories are accepted
 * (`UseCaseTarget`) and what the use case takes and returns. Without it any
 * repository is accepted and the class is `AnyUseCaseClass`.
 *
 * Throws `InvalidUseCasePlugin` for a name that is not an identifier, a
 * version that is not semantic or a `compile` that is not a function, and
 * `make` for a compilation with both `steps` and `stream`, or neither.
 */
export function useCasePluginOf<
	const Name extends string,
	Make extends UseCaseMaker = UseCaseMaker,
>(name: Name, settings: UseCasePluginSettings): IUseCasePlugin<Name, Make> {
	const source = typeof name === "string" ? name : "useCasePluginOf";
	const invalid = (reason: string): never => {
		throw new InvalidUseCasePlugin({ source, details: { reason } });
	};
	if (typeof name !== "string" || !NAME.test(name)) {
		invalid("its name must be an identifier");
	}
	if (!isPlain(settings) || typeof settings.compile !== "function") {
		invalid("it needs a compile function");
	}
	const { version = "1.0.0", description, compile } = settings;
	if (!isVersion(version)) {
		invalid(`"${String(version)}" is not a semantic version`);
	}
	if (description !== undefined && typeof description !== "string") {
		invalid("its description must be a string");
	}
	const names = (list: unknown, what: string): readonly string[] => {
		if (list === undefined) return Object.freeze([]);
		if (
			!Array.isArray(list) ||
			list.some((item) => typeof item !== "string" || item === "")
		) {
			invalid(`requires.${what} must be a list of names`);
		}
		return Object.freeze([...new Set(list as readonly string[])]);
	};
	if (settings.requires !== undefined && !isPlain(settings.requires)) {
		invalid("requires must be an object of actions and plugins");
	}
	const stored = (what: "reads" | "copies") => {
		const given = settings.requires?.[what];
		if (given === undefined) return {};
		return {
			[what]:
				storedKeysOf(given) ??
				invalid(
					`requires.${what} must be lists of keys, by the repository or the option they are of`,
				),
		};
	};
	const requires = Object.freeze({
		actions: names(settings.requires?.actions, "actions"),
		plugins: names(settings.requires?.plugins, "plugins"),
		...stored("reads"),
		...stored("copies"),
	});

	const made = new WeakMap<object, Map<string, AnyUseCaseClass>>();

	const make = (
		repository: unknown,
		given?: unknown,
		formula?: FormulaUseCaseOrigin,
		around?: UseCaseAround,
	): AnyUseCaseClass => {
		if (!isRepository(repository)) {
			return invalid("it makes a use case for a repository of repositoryOf");
		}
		if (given !== undefined && !isPlain(given)) {
			return invalid("its options must be a plain object");
		}
		const options = Object.freeze({ ...(given as object | undefined) });
		const info = inspectRepository(repository) as NonNullable<
			ReturnType<typeof inspectRepository>
		>;
		let classes = made.get(info.state);
		if (!classes) {
			classes = new Map();
			made.set(info.state, classes);
		}
		// The class of a formula is not the one written by hand with its options.
		const key =
			formula === undefined
				? keyOf(options)
				: `${formula.formula}.${formula.useCase} ${keyOf(options)}${around === undefined ? "" : ` ${keyOf(around.key)}`}`;
		const known = classes.get(key);
		if (known) return known;

		const target = useCaseTargetOf(repository as AnyRepository, name);
		const missing = {
			actions: requires.actions.filter(
				(action) => !info.actions.includes(action),
			),
			plugins: requires.plugins.filter(
				(plugin) => !hasPlugin(info.entity, plugin),
			),
		};
		if (missing.actions.length > 0 || missing.plugins.length > 0) {
			const quoted = (list: readonly string[]) =>
				list.map((item) => `"${item}"`).join(", ");
			throw new UseCaseUnavailable({
				source: name,
				details: {
					repository: target.repositoryName,
					reason: [
						missing.actions.length > 0
							? `the repository lacks the action ${quoted(missing.actions)}`
							: undefined,
						missing.plugins.length > 0
							? `the entity lacks the plugin ${quoted(missing.plugins)}`
							: undefined,
					]
						.filter(Boolean)
						.join(" and "),
					missing,
				},
			});
		}
		assertStoredKeys(target, options, requires);
		const compiled = compile(target, options);
		const { index, versioned, postOnly, stream, ...own } =
			compiled as UseCaseCompilation & {
				readonly stream?: UseCasePartsCompilation["stream"];
			};
		if ((own.steps === undefined) === (stream === undefined)) {
			return invalid("compile gives either steps or parts and stream");
		}
		if (
			stream !== undefined &&
			(own.parts === undefined ||
				Object.prototype.toString.call(stream) !==
					"[object AsyncGeneratorFunction]")
		) {
			return invalid("stream is an async generator function, and needs parts");
		}
		// Fields of the entity, taken one by one: the blueprint of the input
		// does not say which the entity declares sensitive.
		const input = own.blueprint;
		if (!isOwnInput(input)) {
			withSecretKeys(
				input,
				target.fields
					.filter(({ sensitive }) => sensitive)
					.flatMap((plan) => [plan.key, plan.input.key])
					.filter((key) => Object.hasOwn(input.properties, key)),
			);
		}
		// It reads which keys of the input are secret.
		const settings = around?.apply(own, keeping.has(compiled)) ?? own;
		// The repositories with a scope take its value from the context.
		const context = withScopeContext(
			settings.context,
			settings.dependencies ?? {},
		);
		const UseCase = useCaseOf({
			...settings,
			...(context === undefined ? {} : { context }),
		} as never) as unknown as AnyUseCaseClass;
		if (stream !== undefined) {
			Object.defineProperty(UseCase.prototype, "execute", {
				value: executeStream(stream),
				writable: true,
				configurable: true,
			});
		}
		Object.defineProperty(UseCase, UseCaseOrigin, {
			value: Object.freeze({
				plugin,
				repository: repository as AnyRepository,
				options,
				...(index === undefined ? {} : { index }),
				...(versioned === true ? { versioned } : {}),
				...(postOnly === true ? { postOnly } : {}),
				...(formula === undefined ? {} : { formula }),
			}),
		});
		if (keeping.has(compiled)) keeping.add(UseCase);
		const pair = compiledPairs.get(compiled);
		if (pair) setJobPair(UseCase, pair);
		classes.set(key, UseCase);
		for (const record of awaiting.get(target) ?? []) record();
		return UseCase;
	};

	// The formula is no argument of a caller.
	const called = (repository: unknown, given?: unknown) =>
		make(repository, given);
	formulaMakers.set(called, make);
	const plugin: IUseCasePlugin<Name, Make> = Object.freeze({
		[Kind]: "use-case-plugin" as const,
		name,
		version,
		...(description === undefined ? {} : { description }),
		requires,
		make: called as unknown as Make,
		toJSON: () => ({
			kind: "use-case-plugin" as const,
			name,
			version,
			...(description === undefined ? {} : { description }),
			requires,
		}),
	});
	return plugin;
}

export { useCaseOriginOf };
