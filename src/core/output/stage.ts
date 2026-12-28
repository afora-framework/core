import { frozenJson } from "../json";
import { Kind } from "../symbols/kind";
import { InvalidOutputStage } from "./exceptions";
import type {
	IStageCatalog,
	OperationDescriptor,
	SinkFactory,
	SinkSettings,
	SinkStage,
	Stage,
	StageContext,
	StageDescription,
	StageFactory,
	StageOptions,
	TransformFactory,
	TransformSettings,
	TransformStage,
} from "./types/output.interface";

const descriptions = new WeakMap<object, StageDescription>();
const factories = new WeakMap<
	object,
	{ readonly kind: "transform" | "sink"; readonly name: string }
>();
const opaque: StageDescription = Object.freeze({ kind: "opaque" });

function invalid(source: string, reason: string): never {
	throw new InvalidOutputStage({ source, details: { reason } });
}

/** The frozen JSON options of a stage named `name`. */
function optionsOf<Options extends object>(
	name: string,
	given: unknown,
	validate: ((options: Options) => string | undefined) | undefined,
): Options {
	const options = frozenJson(given ?? {}, "Stage options", (reason) =>
		invalid(name, reason),
	);
	if (
		options === null ||
		typeof options !== "object" ||
		Array.isArray(options)
	) {
		invalid(name, "Stage options must be an object.");
	}
	const reason = validate?.(options as Options);
	if (reason !== undefined) invalid(name, reason);
	return options as Options;
}

/** The options of a sink that serves HTTP whose values are stages: documents of a site. */
const HELD = ["sitemap", "feed"];

const madeSink = (value: unknown): value is Stage =>
	descriptions.get(value as object)?.kind === "sink";

/**
 * `given` with the stages of its {@link HELD} options told as their JSON
 * options, which is how the stage is described; the stages, and whether one
 * of them was given what JSON cannot hold.
 */
function heldOf(name: string, given: unknown) {
	const held: Record<string, Stage | readonly Stage[]> = {};
	const stages: Stage[] = [];
	let plain = given;
	let hooked = false;
	for (const key of HELD) {
		const value = (given as Record<string, unknown> | null | undefined)?.[key];
		const list: readonly unknown[] = Array.isArray(value) ? value : [value];
		if (list.every(madeSink)) {
			if (list.length === 0) continue;
		} else if (
			// A stage among what is not one, or a factory that was not called.
			list.some((one) => madeSink(one) || typeof one === "function")
		) {
			invalid(
				name,
				`Expected ${name}.${key} to hold only stages, as ${key}({ … }) gives.`,
			);
		} else continue;
		held[key] = value as Stage | readonly Stage[];
		stages.push(...list);
		const told = list.map((stage) => {
			const description = descriptions.get(stage) as StageDescription & {
				readonly options: StageOptions;
				readonly hooks?: true;
			};
			hooked ||= description.hooks === true;
			return description.options;
		});
		plain = {
			...(plain as object),
			[key]: Array.isArray(value) ? told : told[0],
		};
	}
	return { plain, held, stages, hooked };
}

function checkName(source: string, name: unknown): void {
	if (typeof name !== "string" || !name.trim()) {
		invalid(source, "Expected the stage name to be a non-empty string.");
	}
}

/** Whether `hooks`, given to the stage `name`, hold something. */
function givesHooks(name: string, hooks: unknown): boolean {
	if (
		hooks !== undefined &&
		(typeof hooks !== "object" || hooks === null || Array.isArray(hooks))
	) {
		invalid(name, "Stage hooks must be an object.");
	}
	return (
		hooks !== undefined &&
		Object.values(hooks as object).some((hook) => hook !== undefined)
	);
}

/**
 * A factory of transform stages: `select({ tags: ["public"] })`. One with a
 * `stream` adds a route to the sink that serves the output over HTTP, and
 * takes the `hooks` that route needs as a second argument.
 */
export function transformOf<
	Options extends object = StageOptions,
	Hooks = never,
>(
	settings: TransformSettings<Options, Hooks>,
): TransformFactory<Options, Hooks> {
	checkName("transformOf", settings?.name);
	if (typeof settings.apply !== "function") {
		invalid(settings.name, "Expected apply to be a function.");
	}
	const { name, apply, validate, stream } = settings;
	if (stream !== undefined && typeof stream !== "function") {
		invalid(name, "Expected stream to be a function.");
	}
	const factory = (given?: Options, hooks?: Hooks): TransformStage<Options> => {
		const options = optionsOf(name, given, validate);
		const hooked = stream !== undefined && givesHooks(name, hooks);
		const stage: TransformStage<Options> = Object.freeze({
			kind: "transform" as const,
			name,
			options,
			apply: (operation: OperationDescriptor, context: StageContext) =>
				apply(operation, options, context),
			...(stream === undefined
				? {}
				: {
						stream: (context: StageContext) => stream(options, context, hooks),
					}),
		});
		descriptions.set(
			stage,
			Object.freeze({
				kind: "transform" as const,
				name,
				options: options as StageOptions,
				...(hooked ? { hooks: true as const } : {}),
			}),
		);
		return stage;
	};
	factories.set(factory, { kind: "transform", name });
	return factory;
}

/**
 * A factory of sink stages: `openapi({ info })`. A sink that needs what JSON
 * cannot hold (middlewares, an authenticator) takes it as a second argument,
 * its `hooks`, which `build` receives. The description of the stage says
 * that it was given hooks (`hooks: true`, when one of them is defined), not
 * what they are: a stage with hooks is code, which extraction imports.
 */
export function sinkOf<
	Result,
	Options extends object = StageOptions,
	Hooks = never,
>(
	settings: SinkSettings<Result, Options, Hooks>,
): SinkFactory<Result, Options, Hooks> {
	checkName("sinkOf", settings?.name);
	if (typeof settings.build !== "function") {
		invalid(settings.name, "Expected build to be a function.");
	}
	const { name, build, validate } = settings;
	const factory = (
		given?: Options,
		hooks?: Hooks,
	): SinkStage<Result, Options> => {
		const { plain, held, stages, hooked: holds } = heldOf(name, given);
		const options = optionsOf<Options>(name, plain, undefined);
		const full = { ...options, ...held } as Options;
		const reason = validate?.(full);
		if (reason !== undefined) invalid(name, reason);
		const hooked = givesHooks(name, hooks) || holds;
		const stage: SinkStage<Result, Options> = Object.freeze({
			kind: "sink" as const,
			name,
			options,
			build: (
				operations: readonly OperationDescriptor[],
				context: StageContext,
			) => build(operations, full, context, hooks),
		});
		if (stages.length > 0) {
			declarationChecks.set(stage, (operations) => {
				for (const one of stages) declarationChecks.get(one)?.(operations);
			});
		}
		descriptions.set(
			stage,
			Object.freeze({
				kind: "sink" as const,
				name,
				options: options as StageOptions,
				...(hooked ? { hooks: true as const } : {}),
			}),
		);
		return stage;
	};
	factories.set(factory, { kind: "sink", name });
	return factory;
}

const declarationChecks = new WeakMap<
	object,
	(operations: readonly OperationDescriptor[]) => void
>();

/**
 * Runs what the last of `stages` asks of the operations it is declared with,
 * so that a listing it cannot serve is refused at declaration. @internal
 */
export function checkDeclaredStages(
	stages: readonly Stage[],
	operations: readonly OperationDescriptor[],
): void {
	const last = stages.at(-1);
	if (last !== undefined) declarationChecks.get(last)?.(operations);
}

/**
 * A factory over `inner` for a sink whose options hold functions: `split`
 * checks them and gives the JSON ones, the functions as `hooks`, and the
 * check of the operations. @internal
 */
export function codedSinkOf<Result, Given, Options extends object, Hooks>(
	inner: SinkFactory<Result, Options, Hooks>,
	split: (given: Given) => {
		readonly options: Options;
		readonly hooks: Hooks | undefined;
		readonly check: (operations: readonly OperationDescriptor[]) => void;
	},
): (given: Given) => SinkStage<Result> {
	const factory = (given: Given): SinkStage<Result> => {
		const { options, hooks, check } = split(given);
		const stage = inner(options, hooks) as SinkStage<Result>;
		declarationChecks.set(stage, check);
		return stage;
	};
	factories.set(
		factory,
		factories.get(inner) as { kind: "sink"; name: string },
	);
	return factory;
}

/**
 * What a stage is: its kind, name and JSON options when it came from a
 * factory, `{ kind: "opaque" }` otherwise (a hand-written stage needs an
 * import mapping to be extracted).
 */
export function stageDescriptionOf(stage: Stage): StageDescription {
	return descriptions.get(stage) ?? opaque;
}

/**
 * Whether a factory made by `transformOf` or `sinkOf` builds transforms or
 * sinks, without calling it; `undefined` for any other function.
 */
export function stageKindOf(
	factory: StageFactory,
): "transform" | "sink" | undefined {
	return factories.get(factory)?.kind;
}

/** Whether `value` is shaped as a stage (made by a factory or written by hand). */
export function isStage(value: unknown): value is Stage {
	if (typeof value !== "object" || value === null) return false;
	const { kind, apply, build } = value as Record<string, unknown>;
	return (
		(kind === "transform" && typeof apply === "function") ||
		(kind === "sink" && typeof build === "function")
	);
}

/**
 * A catalog of stage `factories`, by name: what resolves the name and
 * options of a JSON pipe back to a stage. Throws `InvalidOutputStage` for a
 * function that is not a factory or for two with the same name.
 */
export function stageCatalogOf<const Factories extends readonly StageFactory[]>(
	...stages: Factories
): IStageCatalog {
	const byName: Record<string, StageFactory> = {};
	for (const factory of stages) {
		const known = factories.get(factory);
		if (!known) {
			invalid(
				"catalog",
				"A catalog takes factories made by `transformOf` or `sinkOf`.",
			);
		}
		if (Object.hasOwn(byName, known.name)) {
			invalid(known.name, "The catalog has another stage with its name.");
		}
		byName[known.name] = factory;
	}
	return Object.freeze({
		[Kind]: "stage-catalog" as const,
		stages: Object.freeze(byName),
		list: Object.freeze([...stages]),
		resolve(name: string, options?: StageOptions): Stage {
			const factory = Object.hasOwn(byName, name) ? byName[name] : undefined;
			if (!factory) invalid("catalog", `Unknown stage "${name}".`);
			return (factory as (options?: StageOptions) => Stage)(options);
		},
	});
}
