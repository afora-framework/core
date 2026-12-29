import { isAuditedCommand } from "../audit/command";
import { isCommand } from "../command/command";
import type { AnyCommand } from "../command/types/command.interface";
import type { CurrentDeliveryInfo } from "../delivery/current";
import { ExceptionLayers } from "../exception/enums/exception-layers";
import type { FlagsHeld } from "../flags/key";
import { resolveLogger } from "../logger/logger";
import { presentationEntryOf } from "../presentation/presentation";
import type { UseCasePresentation } from "../presentation/types/presentation.interface";
import { ApplicationRuntimeKey, type RuntimeHolder } from "../runtime-scope";
import { Kind } from "../symbols/kind";
import {
	type ITracer,
	type ITraceSpan,
	resolveTracer,
	traced,
} from "../tracing/tracing";
import { isPrincipal, isPublicAccess, isTenantValue } from "../use-case/access";
import { UseCaseLimitReached } from "../use-case/exceptions";
import { jobPairOf } from "../use-case/job-pair";
import { useCaseLimitsOf } from "../use-case/limits";
import { useCaseLiveOf } from "../use-case/live";
import { isVersionedUseCase, useCaseOriginOf } from "../use-case/plugin";
import { respondedWith } from "../use-case/response";
import {
	CallerSpanKey,
	type CheckedTenant,
	CurrentDeliveryKey,
	FlagsKey,
	OriginKey,
	StatusKey,
	TenantScopesKey,
	type TenantScopesReader,
	UncountedKey,
} from "../use-case/scope";
import { withStatus } from "../use-case/status";
import { scopeContextKeysOf } from "../use-case/tenant";
import type { LiveDeclaration } from "../use-case/types/live.interface";
import type { AnyUseCaseClass } from "../use-case/use-case";
import {
	accessGuardOf,
	flagGateOf,
	guardedInvoke,
	handedContext,
} from "./access";
import { DuplicateOperation, InvalidOutputStage } from "./exceptions";
import { OperationUseCaseKey } from "./flag-client";
import { idempotentRunOf, type KeyedRunOptions } from "./idempotency";
import { limitGuardOf } from "./limits";
import { replacedInvoke } from "./problem";
import { checkDeclaredStages, isStage } from "./stage";
import type {
	AnyOutput,
	OperationCallOptions,
	OperationDescriptor,
	OperationPatch,
	OutputOf,
	OutputSettings,
	OutputStatuses,
	PipeResult,
	SinkStage,
	Stage,
	StageContext,
	TransformStage,
} from "./types/output.interface";

/** Whether `value` is an application (checked by brand: `applicationOf` imports this module). */
function isApplicationLike(value: unknown): boolean {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "application"
	);
}

function invalid(source: string, reason: string): never {
	throw new InvalidOutputStage({ source, details: { reason } });
}

const PATCHABLE = ["meta", "tags", "description", "deprecated", "invoke"];

/**
 * A modified copy of `operation`. Only `meta` (replaced), `tags`,
 * `description`, `deprecated` and `invoke` can change; `kind`, `version`,
 * `id`, `command`, `name`, `useCase`, `input`, `response`, `context` and
 * `errors` cannot, and a patch naming them throws `InvalidOutputStage`.
 */
export function operationOf(
	operation: OperationDescriptor,
	patch: OperationPatch,
): OperationDescriptor {
	const source = operation?.id ?? "operationOf";
	if (operation?.kind !== "operation" || operation.version !== 1) {
		invalid(source, "Expected an operation descriptor.");
	}
	if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
		invalid(source, "Expected the patch to be an object.");
	}
	for (const key of Reflect.ownKeys(patch)) {
		if (typeof key !== "string" || !PATCHABLE.includes(key)) {
			invalid(
				source,
				`"${String(key)}" cannot be patched; only ${PATCHABLE.join(", ")} can.`,
			);
		}
	}
	const { meta, tags, description, deprecated, invoke } = patch;
	if (
		"meta" in patch &&
		(typeof meta !== "object" || meta === null || Array.isArray(meta))
	) {
		invalid(source, "Expected meta to be an object.");
	}
	if (
		"tags" in patch &&
		(!Array.isArray(tags) || tags.some((tag) => typeof tag !== "string"))
	) {
		invalid(source, "Expected tags to be a list of strings.");
	}
	if (
		"description" in patch &&
		description !== undefined &&
		typeof description !== "string"
	) {
		invalid(source, "Expected description to be a string.");
	}
	if ("deprecated" in patch && typeof deprecated !== "boolean") {
		invalid(source, "Expected deprecated to be a boolean.");
	}
	if ("invoke" in patch && typeof invoke !== "function") {
		invalid(source, "Expected invoke to be a function.");
	}
	return Object.freeze({
		...operation,
		...("meta" in patch ? { meta: Object.freeze({ ...meta }) } : {}),
		...("tags" in patch ? { tags: Object.freeze([...(tags ?? [])]) } : {}),
		...("description" in patch ? { description } : {}),
		...("deprecated" in patch ? { deprecated } : {}),
		...("invoke" in patch ? { invoke } : {}),
	});
}

/** The keys of the context that say in which tenant `UseCase` runs: those of its repositories, and the one its access names. */
function tenantKeysOf(UseCase: AnyUseCaseClass): readonly string[] {
	const { tenant } = (UseCase.access ?? {}) as {
		readonly tenant?: { readonly context?: unknown };
	};
	const named = typeof tenant?.context === "string" ? [tenant.context] : [];
	return [...new Set([...scopeContextKeysOf(UseCase.dependencies), ...named])];
}

/**
 * `run` with who calls and the native request of `options`, for the
 * factories of services (see `serviceOf`), the key of the call, and the
 * `tenant` a guard checked, for the use cases of the call.
 */
function withOrigin(
	run: { readonly context?: unknown } | undefined,
	options: OperationCallOptions | undefined,
	isAudited: boolean,
	tenant?: CheckedTenant,
	flags?: FlagsHeld,
): KeyedRunOptions {
	const held = flags === undefined ? run : { ...run, [FlagsKey]: flags };
	if (
		options === undefined ||
		(options.principal === undefined &&
			options.native === undefined &&
			options.idempotencyKey === undefined)
	) {
		// The audit log tells a request without a caller from the process itself.
		return isAudited ? { ...held, [OriginKey]: {} } : held;
	}
	return {
		...held,
		...(options.idempotencyKey === undefined
			? {}
			: { idempotencyKey: options.idempotencyKey }),
		[OriginKey]: {
			...(options.principal === undefined
				? {}
				: { principal: options.principal }),
			...(options.native === undefined ? {} : { native: options.native }),
			...(tenant === undefined ? {} : { tenant }),
		},
	};
}

/** `run` with the delivery `options` were given for, when a queue made the call. */
function withDeliveryOf(
	run: KeyedRunOptions,
	options: OperationCallOptions | undefined,
): KeyedRunOptions {
	const delivery = (
		options as
			| { readonly [CurrentDeliveryKey]?: CurrentDeliveryInfo }
			| undefined
	)?.[CurrentDeliveryKey];
	return delivery === undefined
		? run
		: ({ ...run, [CurrentDeliveryKey]: delivery } as KeyedRunOptions);
}

/** `run` with the `onPart` and the `signal` of `options`, when the caller gives them. */
function withPartsOf(
	run: KeyedRunOptions,
	options: OperationCallOptions | undefined,
): KeyedRunOptions {
	if (options?.onPart === undefined && options?.signal === undefined)
		return run;
	const { onPart, signal, onAbandoned } = options;
	return {
		...run,
		...(onPart === undefined ? {} : { onPart }),
		...(signal === undefined ? {} : { signal }),
		...(onAbandoned === undefined ? {} : { onAbandoned }),
	} as KeyedRunOptions;
}

/** `run` with the span the command is a child of, when there is one. */
function withSpanOf(
	run: KeyedRunOptions,
	span: ITraceSpan | undefined,
): KeyedRunOptions {
	return span === undefined ? run : { ...run, [CallerSpanKey]: span };
}

/**
 * The options of a call with the scopes its caller holds in the tenant it
 * names, read by the sink that has `auth.team`. The guard, the limits and the
 * use case get the same caller.
 */
async function withTenantScopes(
	{ tenantOf }: ReturnType<typeof accessGuardOf>,
	options:
		| (OperationCallOptions & {
				readonly [TenantScopesKey]?: TenantScopesReader;
		  })
		| undefined,
): Promise<OperationCallOptions | undefined> {
	const read = options?.[TenantScopesKey];
	const principal = options?.principal;
	if (!read || !tenantOf || !isPrincipal(principal)) return options;
	const { value } = tenantOf(principal, options?.context);
	return isTenantValue(value)
		? { ...options, principal: await read(principal, value as string | number) }
		: options;
}

/**
 * `options` for a call the server makes on its own of what it already called
 * for the same caller, such as the reads of a live query after its first: it
 * passes every check of the operation, and is not counted in its `limits`.
 * For a sink or a stage, which bounds those calls itself.
 */
export const uncountedCallOf = (
	options: OperationCallOptions = {},
): OperationCallOptions =>
	({ ...options, [UncountedKey]: true }) as OperationCallOptions;

/** The options of a call as an output that traces it gives them. */
type TracedCallOptions = OperationCallOptions & {
	readonly [CallerSpanKey]?: ITraceSpan;
};

/**
 * `invoke` in the span of its output, the parent of the span of the command:
 * the one `compileRoutes` started for the request, else one of its own.
 */
function tracedInvoke(
	output: string,
	id: string,
	operation: string,
	UseCase: AnyUseCaseClass,
	invoke: (
		input: unknown,
		options: OperationCallOptions | undefined,
		span: ITraceSpan | undefined,
	) => Promise<unknown>,
): OperationDescriptor["invoke"] {
	return (input, options?: TracedCallOptions) => {
		const given = options?.[CallerSpanKey];
		const tracer =
			given === undefined ? resolveTracer(undefined, UseCase) : undefined;
		return tracer === undefined
			? invoke(input, options, given)
			: traced(
					tracer,
					`output ${output} ${id}`,
					{
						"afora.output": output,
						"afora.command": id,
						"afora.operation": operation,
					},
					undefined,
					ExceptionLayers.Output,
					(span) => invoke(input, options, span),
				);
	};
}

/** The operations of one command, in declaration order, for the output named `output`. */
function operationsOfCommand(
	command: AnyCommand,
	output: string,
): OperationDescriptor[] {
	// The run of a job is called by the job alone: no output serves it.
	const served = (command.operations as readonly string[]).filter(
		(name) => jobPairOf(command.useCases[name])?.side !== "run",
	);
	return served.map((name) => {
		const UseCase = command.useCases[name] as AnyUseCaseClass;
		const context = command.context ?? UseCase.context;
		const description = UseCase.description ?? command.description;
		const id = `${command.commandName}.${name}`;
		const runCommand = command.run as (
			op: string,
			input: unknown,
			options?: {
				context?: unknown;
				[StatusKey]?: (status: number) => void;
			},
		) => Promise<unknown>;
		// The body, or a view of it by `withStatus` when the use case chose a status.
		const runOnce = async (
			op: string,
			input: unknown,
			options?: { context?: unknown },
		): Promise<unknown> => {
			let status: number | undefined;
			const value = await runCommand(op, input, {
				...options,
				[StatusKey]: (chosen) => {
					status = chosen;
				},
			});
			return status === undefined ? value : withStatus(status, value as object);
		};
		// With a key, a repeated call gets the answer of the first.
		const run = UseCase.idempotent
			? idempotentRunOf(
					{
						id,
						command,
						input: UseCase.blueprint,
						context,
						response: UseCase.response,
						tenantKeys: tenantKeysOf(UseCase),
					},
					runOnce,
				)
			: runOnce;
		// Made once: a call only compares the caller with what was declared.
		const guard =
			UseCase.access === undefined
				? undefined
				: accessGuardOf(
						id,
						UseCase.access,
						command.context,
						UseCase.context,
						UseCase.blueprint,
						UseCase.dependencies,
					);
		const gate = flagGateOf(id, UseCase, command.context);
		const limits = useCaseLimitsOf(UseCase);
		const live = useCaseLiveOf(UseCase);
		const limit =
			limits === undefined
				? undefined
				: limitGuardOf(id, {
						limits,
						access: UseCase.access,
						contexts: [command.context, UseCase.context],
						input: UseCase.blueprint,
						runtime: (UseCase as RuntimeHolder)[ApplicationRuntimeKey],
						logger: () => resolveLogger(undefined, UseCase),
					});
		const isAudited = isAuditedCommand(command);
		/** The guard of `limits` for a call, unless the server makes it again on its own. */
		const limitOf = (options: OperationCallOptions | undefined) =>
			(options as { readonly [UncountedKey]?: true } | undefined)?.[
				UncountedKey
			] === true
				? undefined
				: limit;
		const described = Object.freeze({
			kind: "operation" as const,
			version: 1 as const,
			id,
			command: command.commandName,
			name,
			useCase: UseCase.useCaseName,
			...(description === undefined ? {} : { description }),
			tags: Object.freeze([
				...new Set<string>([...command.tags, ...UseCase.tags]),
			]),
			deprecated: UseCase.deprecated,
			input: UseCase.blueprint,
			response: UseCase.response,
			...(context ? { context } : {}),
			errors:
				limit === undefined || UseCase.errors.includes(UseCaseLimitReached)
					? UseCase.errors
					: Object.freeze([...UseCase.errors, UseCaseLimitReached]),
			...(UseCase.route === undefined ? {} : { route: UseCase.route }),
			...presentationEntryOf<UseCasePresentation>(UseCase),
			...(UseCase.access === undefined ? {} : { access: UseCase.access }),
			...(limits === undefined ? {} : { limits }),
			...(live === undefined ? {} : { live }),
			...(UseCase.idempotent ? { idempotent: true } : {}),
			...(UseCase.parts === undefined ? {} : { parts: UseCase.parts }),
			...(isVersionedUseCase(UseCase) ? { versioned: true } : {}),
			...(useCaseOriginOf(UseCase)?.postOnly ? { postOnly: true } : {}),
			meta: Object.freeze({}),
			[OperationUseCaseKey]: UseCase,
			invoke: tracedInvoke(
				output,
				id,
				name,
				UseCase,
				guard
					? async (input, given, span) => {
							const options = await withTenantScopes(guard, given);
							const call = guard.check(input, options);
							// Only a flag the access asks for is awaited.
							const flags =
								gate === undefined
									? undefined
									: await gate(
											options?.principal,
											call.options?.context,
											call.tenant,
										);
							await limitOf(given)?.({
								input,
								context: call.options?.context,
								principal: options?.principal,
							});
							return run(
								name,
								input,
								withPartsOf(
									withSpanOf(
										withDeliveryOf(
											withOrigin(
												call.options,
												options,
												isAudited,
												call.tenant,
												flags,
											),
											options,
										),
										span,
									),
									options,
								),
							);
						}
					: // Only what an operation call carries reaches the command: never
						// what a caller could add to it, such as a `replace`.
						async (input, options, span) => {
							await limitOf(options)?.({
								input,
								context: options?.context,
								principal: options?.principal,
							});
							return run(
								name,
								input,
								withPartsOf(
									withSpanOf(
										withDeliveryOf(
											withOrigin(
												options && { context: options.context },
												options,
												isAudited,
											),
											options,
										),
										span,
									),
									options,
								),
							);
						},
			),
		});
		if (UseCase.access !== undefined && !isPublicAccess(UseCase.access)) {
			guardedInvoke.add(described.invoke);
		}
		if (command.context !== undefined && UseCase.context !== undefined) {
			handedContext.set(described.invoke, UseCase.context);
		}
		return described;
	});
}

function statusesOf(name: string, statuses: unknown): OutputStatuses {
	if (statuses === undefined) return Object.freeze({});
	if (
		typeof statuses !== "object" ||
		statuses === null ||
		Array.isArray(statuses)
	) {
		invalid(
			name,
			"Expected statuses to be a map of exception names to statuses.",
		);
	}
	for (const [exception, status] of Object.entries(statuses)) {
		if (
			!exception ||
			typeof status !== "number" ||
			!Number.isInteger(status) ||
			status < 400 ||
			status > 599
		) {
			invalid(
				name,
				`Expected the status of "${exception}" to be an integer between 400 and 599.`,
			);
		}
	}
	return Object.freeze({ ...(statuses as OutputStatuses) });
}

function checkPipe(name: string, pipe: unknown): readonly Stage[] {
	if (!Array.isArray(pipe))
		invalid(name, "Expected pipe to be a list of stages.");
	const stages = pipe as unknown[];
	stages.forEach((stage, index) => {
		if (!isStage(stage)) {
			invalid(name, `Expected pipe[${index}] to be a transform or sink stage.`);
		}
		if (stage.kind === "sink" && index !== stages.length - 1) {
			invalid(name, `The sink at pipe[${index}] must be the last stage.`);
		}
	});
	return Object.freeze([...(stages as Stage[])]);
}

type RequiredAccess = { readonly required: true } | undefined;

/** The ids of the operations whose use case declared an `access`, before any transform. */
const declaredAccess = new WeakMap<object, ReadonlySet<string>>();

/** Throws when `access` is required and an operation of `operations` declares none. */
function checkAccess(
	name: string,
	operations: readonly OperationDescriptor[],
	access: RequiredAccess,
	declared: ReadonlySet<string>,
): void {
	if (access === undefined) return;
	// What a transform writes as `access` is not enforced: the guard is made
	// from the use case, so only what the use case declared counts.
	const open = operations.filter((operation) => !declared.has(operation.id));
	if (open.length === 0) return;
	invalid(
		name || "output",
		`access.required is set and ${open.map((operation) => `"${operation.id}"`).join(", ")} declare${open.length === 1 ? "s" : ""} no access. Declare it in the use case; { public: true } says anyone may call it.`,
	);
}

/** Runs `transforms` over `operations`; `null` removes an operation. */
function transformed(
	name: string,
	operations: readonly OperationDescriptor[],
	transforms: readonly Stage[],
	context: StageContext,
): readonly OperationDescriptor[] {
	let current = operations;
	for (const stage of transforms) {
		if (stage.kind !== "transform") continue;
		const next: OperationDescriptor[] = [];
		for (const operation of current) {
			const result = stage.apply(operation, context);
			if (result === null) continue;
			if (
				typeof result !== "object" ||
				result?.kind !== "operation" ||
				result.id !== operation.id
			) {
				invalid(
					name,
					`A transform must return the operation "${operation.id}" or null.`,
				);
			}
			// What a new `invoke` resolves with is masked by the declared
			// response, even when it is a copy of what the use case gave.
			const invoke = result.invoke;
			const replaced =
				invoke === operation.invoke
					? result
					: Object.freeze({
							...result,
							async invoke(
								this: unknown,
								input: unknown,
								options?: OperationCallOptions,
							) {
								// What it passes on as a part is masked by `parts` too.
								const { parts } = operation;
								const onPart = options?.onPart;
								return respondedWith(
									operation.response,
									await invoke.call(
										this,
										input,
										parts === undefined || onPart === undefined
											? options
											: {
													...options,
													onPart: (part: unknown) =>
														onPart(respondedWith(parts, part)),
												},
									),
								);
							},
						});
			// What it gives may hide keys of the response: a problem leaves the
			// stored entity out.
			if (invoke !== operation.invoke || replacedInvoke.has(operation)) {
				replacedInvoke.add(replaced);
			}
			next.push(replaced);
		}
		current = next;
	}
	return Object.freeze([...current]);
}

/** `{ required: boolean }` read once: a plain object with no other key, own or symbol. */
function requiredAccessOf(name: string, given: unknown): RequiredAccess {
	if (given === undefined) return undefined;
	const proto =
		typeof given === "object" && given !== null
			? Object.getPrototypeOf(given)
			: undefined;
	if (
		typeof given !== "object" ||
		given === null ||
		(proto !== Object.prototype && proto !== null) ||
		Reflect.ownKeys(given).some((key) => key !== "required")
	) {
		invalid(name, "Expected access to be { required: boolean }.");
	}
	const required: unknown = (given as { required?: unknown }).required;
	if (required !== undefined && typeof required !== "boolean") {
		invalid(name, "Expected access.required to be a boolean.");
	}
	return required ? { required: true } : undefined;
}

/** What gives the tracer of an operation, by the `output` of the context its sink gets. */
const tracers = new WeakMap<
	StageContext["output"],
	(operation: OperationDescriptor) => ITracer | undefined
>();

/**
 * The tracer of the calls of `operation` in `output`: the one of the
 * application that bound its command, else the started application's. @internal
 */
export function tracerOfOperation(
	output: StageContext["output"],
	operation: OperationDescriptor,
): ITracer | undefined {
	const tracerOf = tracers.get(output);
	return tracerOf === undefined
		? resolveTracer(undefined, undefined)
		: tracerOf(operation);
}

/** What an application gives the stages of an output it serves. */
type ServedBy = Pick<
	StageContext,
	"repositories" | "publishers" | "storedEvents"
> & {
	/** The `live` of the standard queries without one, by use case, asked when the output is built. */
	readonly live?: () => ReadonlyMap<string, LiveDeclaration>;
};

/** `operations`, with the `live` the application gives those that declare none. */
function withLive(
	operations: readonly OperationDescriptor[],
	live: ReadonlyMap<string, LiveDeclaration> | undefined,
): readonly OperationDescriptor[] {
	if (live === undefined || live.size === 0) return operations;
	return Object.freeze(
		operations.map((operation) => {
			const given = operation.live ?? live.get(operation.useCase);
			return given === operation.live
				? operation
				: Object.freeze({ ...operation, live: given });
		}),
	);
}

/**
 * What `sink` builds, given the streams of the `stages` before it. A sink that
 * does not take them would leave out a route that was asked for: refused.
 */
function builtBy(
	name: string,
	sink: SinkStage,
	stages: readonly Stage[],
	operations: readonly OperationDescriptor[],
	context: StageContext,
): unknown {
	const streaming = stages.filter(
		(stage) => stage.kind === "transform" && stage.stream !== undefined,
	) as TransformStage[];
	if (streaming.length === 0) return sink.build(operations, context);
	const streams = Object.freeze(
		streaming.map((stage) =>
			(stage.stream as NonNullable<TransformStage["stream"]>)(context),
		),
	);
	let taken = false;
	const value = sink.build(
		operations,
		Object.freeze({
			...context,
			get streams() {
				taken = true;
				return streams;
			},
		}),
	);
	if (!taken) {
		invalid(
			name || "output",
			`The stage "${streaming[0]?.name}" adds a stream, which the sink "${sink.name}" does not serve: put it before one that does, such as hono.`,
		);
	}
	return value;
}

function make(
	name: string,
	commands: readonly AnyCommand[],
	operations: readonly OperationDescriptor[],
	stages: readonly Stage[],
	statuses: OutputStatuses,
	access: RequiredAccess,
	declared: ReadonlySet<string>,
	served?: ServedBy,
): AnyOutput {
	const { live, ...given } = served ?? {};
	const context: StageContext = Object.freeze({
		output: Object.freeze({ name, statuses }),
		...given,
	});
	tracers.set(context.output, (operation) => {
		const command = commands.find(
			({ commandName }) => commandName === operation.command,
		);
		return resolveTracer(undefined, command?.useCases[operation.name]);
	});
	let built: { readonly value: unknown } | undefined;
	const output = {
		[Kind]: "output",
		outputName: name,
		commands,
		operations,
		stages,
		statuses,
		...(access === undefined ? {} : { access }),
		build() {
			if (built) return built.value;
			const sink = stages.at(-1);
			if (sink?.kind !== "sink") {
				invalid(name || "output", "The pipe has no sink to build.");
			}
			built = {
				value: builtBy(
					name,
					sink as SinkStage,
					stages,
					withLive(operations, live?.()),
					context,
				),
			};
			return built.value;
		},
		pipe(...more: Stage[]) {
			const next = checkPipe(name || "output", more);
			const last = next.at(-1);
			if (stages.at(-1)?.kind === "sink") {
				invalid(name || "output", "Cannot add stages after the sink.");
			}
			const ops = transformed(name, operations, next, context);
			checkAccess(name, ops, access, declared);
			if (last?.kind === "sink") {
				checkDeclaredStages(next, ops);
				return builtBy(
					name,
					last,
					[...stages, ...next],
					withLive(ops, live?.()),
					context,
				);
			}
			return make(
				"",
				commands,
				ops,
				Object.freeze([...stages, ...next]),
				statuses,
				access,
				declared,
				served,
			);
		},
	};
	declaredAccess.set(output, declared);
	return Object.freeze(output) as unknown as AnyOutput;
}

/**
 * An output turns commands into operations and runs them through a pipe of
 * stages: transforms change them, and a last sink builds something concrete
 * (an OpenAPI document, an HTTP app, ...). The operations are computed once,
 * at declaration; `build()` runs the sink the first time it is called.
 * Throws `InvalidOutputStage` (or `DuplicateOperation`) for a bad declaration.
 * `commands` takes commands, applications (all their commands) or a mix.
 */
export function outputOf<const Pipe extends readonly Stage[] = readonly []>(
	settings: OutputSettings<Pipe>,
): OutputOf<PipeResult<Pipe>> {
	const { name, commands } = settings ?? ({} as OutputSettings<Pipe>);
	if (typeof name !== "string" || !name.trim()) {
		invalid("outputOf", "Expected name to be a non-empty string.");
	}
	const sources: unknown[] = Array.isArray(commands) ? commands : [commands];
	if (
		(!Array.isArray(commands) && isCommand(commands)) ||
		sources.some((entry) => !isCommand(entry) && !isApplicationLike(entry))
	) {
		invalid(
			name,
			"Expected commands to be a list of commands made by commandOf or applications.",
		);
	}
	const flat = [
		...new Set(
			sources.flatMap((entry) =>
				isCommand(entry)
					? [entry]
					: Object.values(
							(entry as { commands: Record<string, AnyCommand> }).commands,
						),
			),
		),
	];
	const statuses = statusesOf(name, settings.statuses);
	const stages = checkPipe(name, settings.pipe ?? []);
	const all = flat.flatMap((command) => operationsOfCommand(command, name));
	const ids = new Set<string>();
	for (const { id } of all) {
		if (ids.has(id))
			throw new DuplicateOperation({ source: name, details: { id } });
		ids.add(id);
	}
	const context: StageContext = { output: { name, statuses } };
	const operations = transformed(name, all, stages, context);
	const access = requiredAccessOf(name, settings.access);
	const declared = new Set(
		all
			.filter((operation) => operation.access !== undefined)
			.map(({ id }) => id),
	);
	checkAccess(name, operations, access, declared);
	checkDeclaredStages(stages, operations);
	return make(
		name,
		Object.freeze(flat),
		operations,
		stages,
		statuses,
		access,
		declared,
	) as unknown as OutputOf<PipeResult<Pipe>>;
}

/**
 * Whether a stage of `output` names a repository in its options (the
 * `auth.check`, `auth.apiKey` and `auth.team` of the HTTP sinks), which the application that serves it
 * then gives it, or adds a stream, which reads what the application has.
 */
export function readsRepositories(output: AnyOutput): boolean {
	return output.stages.some((stage) => {
		if (stage.kind === "transform" && stage.stream !== undefined) return true;
		const auth = (stage.options as { readonly auth?: unknown } | undefined)
			?.auth;
		return (
			typeof auth === "object" &&
			auth !== null &&
			Object.values(auth).some(
				(option) =>
					typeof option === "object" &&
					option !== null &&
					(option as { readonly repository?: unknown }).repository !==
						undefined,
			)
		);
	});
}

/**
 * `output` as an application serves it: the same operations and stages,
 * with what it gives them (its repositories, by name, its publishers and
 * where it stores deliveries) in the context of its stages. Built again when
 * called, as the declared output.
 */
export function servedOutputOf(output: AnyOutput, served: ServedBy): AnyOutput {
	return make(
		output.outputName,
		output.commands,
		output.operations,
		output.stages,
		output.statuses,
		output.access,
		declaredAccess.get(output) ?? new Set(),
		Object.freeze({ ...served }),
	);
}

/** Whether `value` is an output made by `outputOf`. */
export function isOutput(value: unknown): value is AnyOutput {
	return (
		typeof value === "object" &&
		value !== null &&
		(value as { [Kind]?: unknown })[Kind] === "output"
	);
}
