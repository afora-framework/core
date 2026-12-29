import { fieldOf } from "../blueprint/callable";
import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { currentTime } from "../clock";
import type { AnyCommand } from "../command/types/command.interface";
import { backoffOf, DEFAULT_ATTEMPTS } from "../delivery/backoff";
import { millisecondsOf, timeOfText } from "../delivery/duration";
import { InvalidDeliveryRequest } from "../delivery/engine-exceptions";
import { DeliveryRejected } from "../delivery/exceptions";
import {
	isJobReference,
	type JobEnqueueOptions,
	type JobEnqueuer,
	type JobHandle,
} from "../delivery/job";
import { storedJsonOf } from "../delivery/payload";
import { isQueueBackend } from "../delivery/queue";
import type { DeliveryReceipt } from "../delivery/types/delivery.interface";
import type {
	DeliveryRepository,
	DeliveryTarget,
} from "../delivery/types/engine.interface";
import { deliveryWriterOf } from "../delivery/write";
import { formulaOfDeclaration } from "../formula/application";
import { frozenJson, type JsonValue } from "../json";
import { flagGateOf } from "../output/access";
import { safeIssuesOf } from "../output/safe-issues";
import type { Issue } from "../parse/types/parse.interface";
import { maskValueOf } from "../record/mask";
import { sensitivePathOf } from "../record/sensitive";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";
import { isTeam } from "../team/registry";
import type { ITraceSpan } from "../tracing/tracing";
import { differingOption, jobPairOf } from "../use-case/job-pair";
import { useCaseOriginOf } from "../use-case/plugin";
import {
	CallerSpanKey,
	CurrentDeliveryKey,
	type ExecutionScope,
	FlagsKey,
	ScopeKey,
} from "../use-case/scope";
import { locksOf } from "../use-case/steps/locks";
import { everyStep } from "../use-case/steps/nested";
import {
	followPath,
	isLiteralEscape,
	isPlain,
	parseReference,
	resolveValue,
} from "../use-case/steps/references";
import { interpretedStepsOf } from "../use-case/steps/run";
import { isOptionalField } from "../use-case/target";
import {
	type AnyUseCaseClass,
	invalidUseCaseValue,
	issuesSummaryOf,
	isUseCaseClass,
} from "../use-case/use-case";
import {
	ApplicationConflict,
	InvalidApplicationDeclaration,
	UnregisteredApplicationReference,
	UnregisteredUseCaseDependency,
} from "./exceptions";
import type { ApplicationDelivery } from "./outbox";
import {
	type ApplicationQueuesSettings,
	backendOf,
	checkSend,
	describedQueue,
	enqueueStepProblem,
	queuedJobProblem,
	relayTargetOf,
	sendJob,
	sharedQueueOf,
	testQueueOf,
} from "./queues";
import type {
	JobDescription,
	JobSettings,
	QueueDescription,
	QueueSettings,
} from "./types/jobs.interface";

/** The longest lease or backoff, 100 years: a date past the year 9999 cannot be stored. */
const MAX_DURATION = 36_500 * 86_400_000;

/** A registered use case or command, as the registry of an application has it. */
interface Registered {
	readonly name: string;
	readonly value: unknown;
}

/** A job, checked: what it runs, as declared, and how. */
interface Job {
	readonly name: string;
	/** The application that declared it. */
	readonly from: string;
	/** What `describe` gives of it, but for `from`. */
	readonly settings: Omit<JobDescription, "from">;
	readonly queue: string;
	readonly useCase: AnyUseCaseClass;
	/** The command and its operation, when it runs one. */
	readonly operation?: { readonly command: AnyCommand; readonly name: string };
	/**
	 * The context of its runs, as declared: a `"$input.<key>"` stands for a
	 * value of the input. `undefined` when what it runs declares none.
	 */
	readonly context: JsonValue | undefined;
	readonly attempts: Omit<DeliveryTarget, "handle">;
}

/** A queue of the top level `queues`, with the application that declared it. */
interface Queue {
	readonly from: string;
	readonly settings: QueueSettings;
}

/** The counts of an answer, by key. */
type Summary = Readonly<Record<string, number>>;

/**
 * What the log line of a scheduled run says of its answer: the finite numbers
 * at the top of it, but those of a sensitive key. Never a text, which may be a
 * value of someone.
 */
function summaryOf(
	useCase: AnyUseCaseClass,
	answer: unknown,
): Summary | undefined {
	if (typeof answer !== "object" || answer === null) return undefined;
	const { toJSON } = answer as { toJSON?: () => unknown };
	const given = typeof toJSON === "function" ? toJSON.call(answer) : answer;
	const { response } = useCase;
	// A sensitive key becomes a text, which is not counted.
	const plain = response ? maskValueOf(response, given) : given;
	// The keys of a list are its places, without bound, and its items values.
	if (Array.isArray(plain)) return undefined;
	const counts = Object.entries(plain as object).filter(([, value]) =>
		Number.isFinite(value),
	);
	return counts.length === 0 ? undefined : Object.fromEntries(counts);
}

/** The `jobs` and `queues` of an application, inherited ones included, checked. */
export interface ApplicationJobs {
	readonly jobs: ReadonlyMap<string, Job>;
	readonly queues: ReadonlyMap<string, Queue>;
	/** The settings of every queue it declares, here or in `delivery`. */
	readonly settings: Readonly<Record<string, QueueSettings>>;
}

/** The jobs of each application, for `extends`. */
const jobSettings = new WeakMap<object, ApplicationJobs>();

/** Keeps the jobs of `application` for those that extend it. */
export function setJobs(application: object, jobs: ApplicationJobs): void {
	jobSettings.set(application, jobs);
}

const JOB_NAME = /^[A-Za-z_$][\w$]*$/;
const JOB_KEYS = ["run", "queue", "maxAttempts", "lease", "backoff", "context"];
/** The queues every application has. */
const OWN_QUEUES = ["default", "events"];

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether `queue` is the settings of a queue. */
function isQueue(queue: unknown): queue is QueueSettings {
	if (!isObject(queue)) return false;
	const { concurrency, backend, ...others } = queue;
	return (
		Object.keys(others).length === 0 &&
		(backend === undefined || isQueueBackend(backend)) &&
		(concurrency === undefined ||
			(Number.isSafeInteger(concurrency) && (concurrency as number) > 0))
	);
}

/**
 * Refuses a job that sends for another team than the use case that enqueues
 * it: the id it is given would name an invitation of that one.
 */
export function checkTeamJobs(
	useCases: Iterable<Registered>,
	jobs: ApplicationJobs["jobs"],
	refuse: (reason: string) => never,
): void {
	const teamOf = (UseCase: AnyUseCaseClass) =>
		useCaseOriginOf(UseCase)?.options.team;
	for (const { name, value } of useCases) {
		const options = useCaseOriginOf(value as AnyUseCaseClass)?.options;
		const run =
			typeof options?.job === "string" ? jobs.get(options.job) : undefined;
		if (run === undefined || !isTeam(options?.team)) continue;
		const other = teamOf(run.useCase);
		if (isTeam(other) && other !== options?.team) {
			refuse(
				`The job "${run.name}" of "${name}" is of the team "${other.name}", and "${name}" of "${options?.team.name}": give each team a job of its own.`,
			);
		}
	}
}

/**
 * Refuses a job whose run is declared with other options than the use case
 * that asks for it: the job would not do what was asked.
 */
function checkPair(
	name: string,
	useCase: AnyUseCaseClass,
	jobs: ApplicationJobs["jobs"],
	refuse: (reason: string) => never,
): void {
	const ask = jobPairOf(useCase);
	if (ask?.side !== "ask" || ask.job === undefined) return;
	const job = jobs.get(ask.job);
	const run = jobPairOf(job?.useCase);
	if (job === undefined || run?.side !== "run") return;
	if (run.kind !== ask.kind) {
		refuse(
			`The job "${job.name}" of "${name}" runs the ${run.kind} of a use case, not its ${ask.kind}.`,
		);
	}
	const option = differingOption(ask, run);
	if (option !== undefined) {
		refuse(
			`"${name}" and the run of its job "${job.name}" differ in the option ${option}: declare both alike.`,
		);
	}
}

/** What `jobsOf` reads of an application. */
interface JobsSource {
	readonly source: string;
	readonly jobs: unknown;
	readonly queues: unknown;
	/** Its `delivery`, its own or inherited. */
	readonly delivery: ApplicationDelivery | undefined;
	readonly extended: readonly object[];
	readonly useCases: Iterable<Registered>;
	readonly commands: Iterable<Registered>;
	/** Whether the application is one of a test: its queues are in memory. */
	readonly test: boolean;
}

/**
 * The `jobs` and `queues` of an application: those of the applications it
 * extends, then its own, checked. Refused: a job without a `delivery`, one
 * whose run or queue is not there, one whose input would be stored in clear
 * while it is sensitive, and one whose context is missing a key.
 */
export function jobsOf(given: JobsSource): ApplicationJobs {
	const { source, delivery, extended } = given;
	const kept = (settings: QueueSettings): QueueSettings =>
		given.test ? testQueueOf(settings) : settings;
	const invalid = (reason: string): never => {
		throw new InvalidApplicationDeclaration({ source, details: { reason } });
	};
	const useCases = new Map(
		[...given.useCases].map(({ name, value }) => [
			name,
			value as AnyUseCaseClass,
		]),
	);
	const commands = new Map(
		[...given.commands].map(({ name, value }) => [name, value as AnyCommand]),
	);

	const jobs = new Map<string, Job>();
	const queues = new Map<string, Queue>();
	/** The queues inherited jobs wait in: another `delivery` may not declare them. */
	const waited: Record<string, QueueSettings> = {};
	const addJob = (job: Job) => {
		const other = jobs.get(job.name);
		if (other === job) return;
		if (other !== undefined) {
			throw new ApplicationConflict({
				source,
				details: {
					reason: `The job "${job.name}" is declared twice, by "${other.from}" and by "${job.from}".`,
					origins: [other.from, job.from],
					declarations: [`job ${job.name}`, `job ${job.name}`],
				},
			});
		}
		jobs.set(job.name, job);
	};
	for (const application of extended) {
		const inherited = jobSettings.get(application);
		for (const [name, queue] of inherited?.queues ?? []) {
			queues.set(name, { ...queue, settings: kept(queue.settings) });
		}
		for (const job of inherited?.jobs.values() ?? []) {
			addJob(job);
			const queue = Object.hasOwn(inherited?.settings ?? {}, job.queue)
				? inherited?.settings[job.queue]
				: undefined;
			if (queue !== undefined) waited[job.queue] = queue;
		}
	}

	if (given.queues !== undefined) {
		if (!isObject(given.queues)) {
			invalid(
				"Expected `queues` to be settings by name, e.g. { emails: { concurrency: 5 } }.",
			);
		}
		// One with a backend is stored nowhere: an output may only read it.
		if (
			delivery === undefined &&
			!Object.values(given.queues as object).every(
				(queue) => isQueue(queue) && queue.backend !== undefined,
			)
		) {
			invalid(
				"`queues` hold deliveries: declare where they are stored with applicationOf({ delivery: { repository } }).",
			);
		}
		// Of this application only: those of an inherited `delivery` are tuned here.
		const beside = delivery?.from === source ? delivery.queues : undefined;
		for (const [name, queue] of Object.entries(given.queues as object)) {
			if (name === "") invalid("Expected `queues` to have no empty name.");
			if (!isQueue(queue)) {
				return invalid(
					`Expected queues.${name} to be { concurrency?, backend? }: a whole number of at least 1, and a backend made by queueBackendOf.`,
				);
			}
			const other =
				beside !== undefined && Object.hasOwn(beside, name)
					? beside[name]
					: undefined;
			if (other !== undefined && other.concurrency !== queue.concurrency) {
				invalid(
					`The queue "${name}" is declared in \`queues\` and in \`delivery.queues\` with another concurrency: keep one.`,
				);
			}
			queues.set(name, {
				from: source,
				settings: kept(Object.freeze({ ...queue })),
			});
		}
	}
	const top = Object.fromEntries(
		[...queues].map(([name, { settings }]) => [name, settings]),
	);
	// What the application says itself wins over what it inherits.
	const settings: Readonly<Record<string, QueueSettings>> =
		delivery === undefined
			? top
			: delivery.from === source
				? { ...waited, ...top, ...delivery.queues }
				: { ...waited, ...delivery.queues, ...top };
	const shared = sharedQueueOf(settings);
	if (shared !== undefined) invalid(shared);
	for (const name of Object.keys(delivery?.queues ?? {})) {
		if (delivery?.from === source && backendOf(top, name) !== undefined) {
			invalid(
				`The queue "${name}" has a backend in \`queues\`, and \`delivery.queues\` tunes those of the database: take it out of there.`,
			);
		}
	}

	const declare = (name: string, value: unknown): Job => {
		const at = `jobs.${name}`;
		if (!JOB_NAME.test(name)) {
			invalid(`Expected the job name "${name}" to be an identifier.`);
		}
		// The keys of its jobs would be those of the ticks of schedules.
		if (name === "schedule") {
			invalid('A job cannot be named "schedule": rename it.');
		}
		if (
			!isObject(value) ||
			Object.keys(value).some((key) => !JOB_KEYS.includes(key))
		) {
			return invalid(
				`Expected ${at} to be { run, queue?, maxAttempts?, lease?, backoff?, context? }.`,
			);
		}
		const job = value as unknown as JobSettings;
		const { run, queue = "default" } = job;
		const target = targetOf(at, run);
		if (
			typeof queue !== "string" ||
			!(OWN_QUEUES.includes(queue) || Object.hasOwn(settings, queue))
		) {
			throw new UnregisteredApplicationReference({
				source,
				details: {
					holder: `job "${name}"`,
					reference: `the queue "${String(queue)}"`,
				},
			});
		}
		const secret = sensitivePathOf(target.useCase.blueprint);
		if (secret !== undefined) {
			invalid(
				`${at} runs "${target.ref}", whose input has the sensitive key "${secret}": the input of a job is stored in clear. Give it the id of what holds the value.`,
			);
		}
		const [lock] =
			target.operation === undefined ? locksOf([target.useCase]) : [];
		if (lock !== undefined) {
			invalid(
				`${at} runs "${target.ref}" with no transaction, and the lock of "${lock.find}" in ${lock.useCase} needs one: run an operation of a command with transaction: true, as "<Command>.<operation>".`,
			);
		}
		const context = contextOf(at, target, job.context);
		const origin = formulaOfDeclaration(value);
		return Object.freeze({
			name,
			from: source,
			queue,
			useCase: target.useCase,
			...(target.operation === undefined
				? {}
				: { operation: target.operation }),
			context,
			attempts: attemptsOf(at, job),
			settings: Object.freeze({
				run: target.ref,
				...(job.queue === undefined ? {} : { queue: job.queue }),
				...(job.maxAttempts === undefined
					? {}
					: { maxAttempts: job.maxAttempts }),
				...(job.lease === undefined ? {} : { lease: { ...job.lease } }),
				...(job.backoff === undefined
					? {}
					: { backoff: structuredClone(job.backoff) }),
				...(job.context === undefined
					? {}
					: { context: context as JobDescription["context"] & object }),
				...(origin === undefined ? {} : { origin }),
			}),
		});
	};

	/** What `run` names, with the name `describe` gives it. */
	const targetOf = (
		at: string,
		run: unknown,
	): Pick<Job, "useCase" | "operation"> & { readonly ref: string } => {
		const unregistered = (reference: string): never => {
			throw new UnregisteredApplicationReference({
				source,
				details: { holder: at, reference },
			});
		};
		if (isUseCaseClass(run)) {
			for (const [ref, useCase] of useCases) {
				if (useCase === run) return { useCase, ref };
			}
			return unregistered(`use case "${run.useCaseName}"`);
		}
		const dot = typeof run === "string" ? run.indexOf(".") : -1;
		if (dot < 1) {
			return invalid(
				`Expected ${at}.run to be a use case class, or "<Command>.<operation>".`,
			);
		}
		const ref = run as string;
		const command = commands.get(ref.slice(0, dot));
		const name = ref.slice(dot + 1);
		const useCase =
			command !== undefined && Object.hasOwn(command.useCases, name)
				? command.useCases[name]
				: undefined;
		if (command === undefined || useCase === undefined) {
			return unregistered(`the operation "${ref}"`);
		}
		return {
			useCase: useCase as AnyUseCaseClass,
			operation: { command, name },
			ref,
		};
	};

	/** The context of `target`, checked: a job has no user to give it. */
	const contextOf = (
		at: string,
		{
			useCase,
			operation,
			ref,
		}: Pick<Job, "useCase" | "operation"> & { readonly ref: string },
		declared: unknown,
	): JsonValue | undefined => {
		const blueprint = operation?.command.context ?? useCase.context;
		if (blueprint === undefined) {
			if (declared !== undefined) {
				invalid(`${at}.context is not used: "${ref}" declares no context.`);
			}
			return undefined;
		}
		const context = frozenJson(declared ?? {}, `${at}.context`, invalid);
		// `describe` gives the context as it was declared.
		const secret = isObject(context)
			? sensitivePathOf(blueprint, Object.keys(context))
			: undefined;
		if (secret !== undefined) {
			invalid(
				`${at}.context gives the sensitive key "${secret}", which app.describe() would show.`,
			);
		}
		const references = referencesOf(context);
		for (const { text, path } of references) {
			const reference = parseReference(text);
			const [key = "", ...rest] = reference?.path ?? [];
			if (reference?.root !== "input" || key === "" || rest.length > 0) {
				invalid(
					`${at}.context.${path.join(".")} is "${text}": take a value of the input with "$input.<key>", or write { literal: "${text}" } for the text.`,
				);
			}
			const { properties } = useCase.blueprint as AnyBlueprint;
			if (!Object.hasOwn(properties, key)) {
				invalid(
					`${at}.context takes "${text}", and "${key}" is not in the input of "${ref}".`,
				);
			}
			if (
				isOptionalField(fieldOf(properties[key] as BlueprintField) as never)
			) {
				invalid(
					`${at}.context takes "${text}", which is optional in the input of "${ref}": the context needs a key that is always there.`,
				);
			}
			const [top = ""] = path;
			if (!Object.hasOwn((blueprint as AnyBlueprint).properties, top)) {
				invalid(
					`${at}.context.${top} is not a key of the context of "${ref}".`,
				);
			}
		}
		// What a reference gives is only known with the input: checked at enqueue.
		const issues = contextIssuesOf(
			{ useCase, operation },
			resolveValue(context, () => undefined),
		)?.filter(
			(issue) =>
				!references.some(({ path }) =>
					path
						.slice(0, issue.path.length)
						.every((key, index) => key === String(issue.path[index])),
				),
		);
		if (issues !== undefined && issues.length > 0) {
			invalid(
				`${at} runs "${ref}", whose context has no user to come from: give it in ${at}.context${issuesSummaryOf(issues)}`,
			);
		}
		return context;
	};

	/** `maxAttempts`, `lease` and `backoff` of `job`, in milliseconds. */
	const attemptsOf = (at: string, job: JobSettings): Job["attempts"] => {
		const { maxAttempts = DEFAULT_ATTEMPTS.maxAttempts } = job;
		if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
			invalid(`Expected ${at}.maxAttempts to be a whole number of at least 1.`);
		}
		const duration = (key: string, value: unknown): number => {
			const ms = millisecondsOf(value);
			return ms === undefined || ms < 1 || ms > MAX_DURATION
				? invalid(
						`Expected ${at}.${key} to be a duration of 100 years at most, e.g. { minutes: 5 }.`,
					)
				: ms;
		};
		const lease =
			job.lease === undefined
				? DEFAULT_ATTEMPTS.lease
				: duration("lease", job.lease);
		if (job.backoff === undefined)
			return { ...DEFAULT_ATTEMPTS, maxAttempts, lease };
		if (
			!isObject(job.backoff) ||
			Object.keys(job.backoff).some(
				(key) => !["first", "factor", "max"].includes(key),
			)
		) {
			invalid(`Expected ${at}.backoff to be { first?, factor?, max? }.`);
		}
		const { factor = 2 } = job.backoff;
		if (!Number.isFinite(factor) || factor < 1) {
			invalid(`Expected ${at}.backoff.factor to be a number of at least 1.`);
		}
		const first =
			job.backoff.first === undefined
				? 10_000
				: duration("backoff.first", job.backoff.first);
		const max =
			job.backoff.max === undefined
				? Math.max(first, 3_600_000)
				: duration("backoff.max", job.backoff.max);
		return { maxAttempts, lease, backoff: backoffOf({ first, factor, max }) };
	};

	if (given.jobs !== undefined) {
		if (!isObject(given.jobs)) {
			invalid(
				"Expected `jobs` to be jobs by name, e.g. { sendReceipt: { run: SendReceipt } }.",
			);
		}
		const declared = Object.entries(given.jobs as object);
		if (declared.length > 0 && delivery === undefined) {
			invalid(
				"`jobs` are stored deliveries: declare where with applicationOf({ delivery: { repository } }).",
			);
		}
		for (const [name, value] of declared) addJob(declare(name, value));
	}

	// Inherited ones too: this application may have given their queue a backend.
	for (const [name, job] of jobs) {
		const backend = backendOf(settings, job.queue);
		const problem = backend && queuedJobProblem(name, job, backend);
		if (problem !== undefined) invalid(problem);
	}
	for (const [name, useCase] of useCases) {
		checkUse(source, name, useCase, jobs, settings);
		checkPair(name, useCase, jobs, invalid);
	}
	return { jobs, queues, settings };
}

/** The texts of `value` that start with `$`, with the path of each; `{ literal }` holds none. */
function referencesOf(
	value: unknown,
	path: readonly string[] = [],
): { readonly text: string; readonly path: readonly string[] }[] {
	if (typeof value === "string") {
		return value.startsWith("$") ? [{ text: value, path }] : [];
	}
	if (isLiteralEscape(value)) return [];
	if (!Array.isArray(value) && !isPlain(value)) return [];
	return Object.entries(value).flatMap(([key, item]) =>
		referencesOf(item, [...path, key]),
	);
}

/** Why what a job runs refuses `context`: its command first, then the use case. */
function contextIssuesOf(
	{ useCase, operation }: Pick<Job, "useCase" | "operation">,
	context: unknown,
): readonly Issue[] | undefined {
	const issuesOf = (blueprint: unknown, value: unknown) =>
		(
			blueprint as {
				safeParse(value: unknown): { readonly issues?: readonly Issue[] };
			}
		).safeParse(value).issues;
	const ofCommand = operation?.command.context;
	const ofUseCase = useCase.context;
	if (ofCommand === undefined) {
		return ofUseCase === undefined ? undefined : issuesOf(ofUseCase, context);
	}
	const issues = issuesOf(ofCommand, context);
	if (ofUseCase === undefined) return issues;
	// What the command hands its use case: the keys both declare. Checked
	// also when the context of the command has issues, which may all be
	// values only the input gives.
	const given = typeof context === "object" && context !== null ? context : {};
	const own = issuesOf(
		ofUseCase,
		Object.fromEntries(
			Object.entries(given).filter(
				([key]) =>
					Object.hasOwn(ofCommand.properties, key) &&
					Object.hasOwn(ofUseCase.properties, key),
			),
		),
	);
	if (own === undefined) return issues;
	return issues === undefined ? own : [...issues, ...own];
}

/** The context of one run of `job`, with what it takes of `input`, once parsed. */
const contextFor = (job: Job, input: unknown): unknown =>
	job.context === undefined
		? undefined
		: resolveValue(job.context, ({ path }) => followPath(input, path));

/** What `job` refuses of `input`, as JSON: its keys, or the context it gives. */
export function jobInputIssuesOf(
	job: Job,
	input: JsonValue,
): readonly Issue[] | undefined {
	const parsed = job.useCase.blueprint.safeParse(input as never);
	return parsed.issues ?? contextIssuesOf(job, contextFor(job, parsed.value));
}

/** The steps of `UseCase` that enqueue, with where they are and the job of each. */
function enqueueStepsOf(
	UseCase: unknown,
): (readonly [string, string, Readonly<Record<string, unknown>>])[] {
	return everyStep(interpretedStepsOf(UseCase) ?? [])
		.filter(([, step]) => Object.hasOwn(step, "enqueue"))
		.map(([position, step]) => [
			position.join("/"),
			step.enqueue as string,
			step,
		]);
}

/** Refuses a use case that enqueues a job which is not in `jobs`, runs another use case, or waits in a queue whose backend cannot do what a step asks. */
function checkUse(
	source: string,
	name: string,
	UseCase: AnyUseCaseClass,
	jobs: ReadonlyMap<string, Job>,
	queues: Readonly<Record<string, QueueSettings>>,
): void {
	for (const [key, dependency] of Object.entries(UseCase.dependencies)) {
		if (!isJobReference(dependency)) continue;
		const job = jobs.get(dependency.name);
		if (job === undefined) {
			throw new UnregisteredUseCaseDependency({
				source,
				details: {
					useCase: `"${name}"`,
					dependency: `"${key}" (the job "${dependency.name}", not in its jobs)`,
				},
			});
		}
		if (job.useCase !== dependency.useCase) {
			throw new InvalidApplicationDeclaration({
				source,
				details: {
					reason: `The use case "${name}" expects the job "${job.name}" to run "${dependency.useCase.useCaseName}", and it runs "${job.useCase.useCaseName}".`,
				},
			});
		}
	}
	for (const [position, job, step] of enqueueStepsOf(UseCase)) {
		const found = jobs.get(job);
		if (found !== undefined) {
			const backend = backendOf(queues, found.queue);
			const reason = backend && enqueueStepProblem(job, step, backend);
			if (reason === undefined) continue;
			throw new InvalidApplicationDeclaration({
				source,
				details: {
					reason: `Step ${position} of use case "${name}": ${reason}`,
				},
			});
		}
		throw new UnregisteredApplicationReference({
			source,
			details: {
				holder: `step ${position} of use case "${name}"`,
				reference: `the job "${job}"`,
			},
		});
	}
}

/** Whether an operation of `command` may enqueue, itself or through a use case it runs. */
export function enqueuesJobs(command: AnyCommand): boolean {
	const seen = new Set<AnyUseCaseClass>();
	const visit = (UseCase: AnyUseCaseClass): boolean => {
		if (seen.has(UseCase)) return false;
		seen.add(UseCase);
		return (
			enqueueStepsOf(UseCase).length > 0 ||
			Object.values(UseCase.dependencies).some(
				(dependency) =>
					isJobReference(dependency) ||
					(isUseCaseClass(dependency) && visit(dependency)),
			)
		);
	};
	return (Object.values(command.useCases) as AnyUseCaseClass[]).some(visit);
}

/** What `describe` gives of the jobs and the top level queues. */
export function jobsDescriptionOf({ jobs, queues }: ApplicationJobs): {
	readonly queues?: Readonly<Record<string, QueueDescription>>;
	readonly jobs?: Readonly<Record<string, JobDescription>>;
} {
	return {
		...(queues.size === 0
			? {}
			: {
					queues: Object.fromEntries(
						[...queues].map(([name, { from, settings }]) => [
							name,
							{ from, ...describedQueue(settings) },
						]),
					),
				}),
		...(jobs.size === 0
			? {}
			: {
					jobs: Object.fromEntries(
						[...jobs].map(([name, { from, settings }]) => [
							name,
							{ from, ...structuredClone(settings) },
						]),
					),
				}),
	};
}

/** The last date of four digits, which is what a `dueAt` takes. */
const MAX_DATE = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/** The `dueAt` and the key `options` ask for; `fail` says what is wrong in them. */
function optionsOf(
	options: JobEnqueueOptions | undefined,
	fail: (reason: string) => never,
): { readonly dueAt?: string; readonly key?: string } {
	if (options === undefined) return {};
	if (
		!isObject(options) ||
		Object.keys(options).some((key) => !["delay", "at", "key"].includes(key))
	) {
		fail("Expected the options of a job to be { delay?, at?, key? }.");
	}
	const { delay, at, key } = options;
	if (key !== undefined && (typeof key !== "string" || key === "")) {
		fail("Expected the key of a job to be a non-empty string.");
	}
	if (delay !== undefined && at !== undefined) {
		fail("A job takes a delay or a date (at), not both.");
	}
	let due: number | undefined;
	if (delay !== undefined) {
		const ms = millisecondsOf(delay);
		due =
			ms === undefined
				? fail(
						"Expected the delay of a job to be a duration, e.g. { minutes: 5 }.",
					)
				: currentTime() + ms;
	}
	if (at !== undefined) {
		const time =
			at instanceof Date
				? at.getTime()
				: typeof at === "string"
					? (timeOfText(at) ?? Number.NaN)
					: Number.NaN;
		// A date that has passed is now: it does not go before what waits.
		due = Number.isNaN(time)
			? fail(
					"Expected at to be a valid Date, or ISO 8601 text with an offset (2027-01-01T09:00:00Z).",
				)
			: Math.max(time, currentTime());
	}
	if (due !== undefined && !(due <= MAX_DATE)) {
		fail("A job cannot wait past the year 9999.");
	}
	return {
		...(due === undefined ? {} : { dueAt: new Date(due).toISOString() }),
		...(key === undefined ? {} : { key }),
	};
}

/** The jobs of an application, over its bound use cases, commands and deliveries. */
export interface JobRunner {
	/** `app.jobs`. */
	readonly handles: Readonly<Record<string, JobHandle>>;
	/** What the use cases it binds enqueue with. */
	readonly enqueue: JobEnqueuer;
	/**
	 * Stores the job `name` with a `key` taken as it is (that of `enqueue` is
	 * prefixed by the name of the job) and no transaction: what the ticks of
	 * schedules are stored with. `dueAt` is now without one.
	 */
	readonly enqueueOnce: (
		name: string,
		input: unknown,
		key: string,
		dueAt?: string,
	) => Promise<DeliveryReceipt>;
	/**
	 * `input` as a job stores it, once the blueprint of what it runs took it;
	 * throws `InvalidUseCaseInput` otherwise.
	 */
	readonly payloadOf: (name: string, input: unknown) => JsonValue;
	/** What runs the deliveries of the job `name`, or sends them to the backend of its queue. */
	readonly targetOf: (name: string) => DeliveryTarget | undefined;
	/** What runs a message of `queue` for the job `name`; `undefined` when that is not a job of the queue. */
	readonly runOf: ApplicationQueuesSettings["runOf"];
}

/** What `jobRunnerOf` takes. */
interface JobRunnerSettings {
	readonly source: string;
	readonly jobs: ReadonlyMap<string, Job>;
	/** The settings of its queues. */
	readonly queues: Readonly<Record<string, QueueSettings>>;
	/** The repository of `delivery`, as the application bound it. */
	readonly repository: DeliveryRepository;
	readonly runtime: RuntimeServices | undefined;
	/** The bound version of a registered use case, or command. */
	readonly boundUseCase: (useCase: AnyUseCaseClass) => AnyUseCaseClass;
	readonly boundCommand: (command: AnyCommand) => AnyCommand;
}

/** Stores, sends and runs the jobs of an application. */
export function jobRunnerOf(settings: JobRunnerSettings): JobRunner {
	const { source, jobs, queues, repository, runtime } = settings;
	const fail = (reason: string): never => {
		throw new InvalidDeliveryRequest({ source, details: { reason } });
	};
	const jobOf = (name: string): Job =>
		jobs.get(name) ??
		fail(`No job "${name}": expected ${[...jobs.keys()].join(", ")}.`);

	const payloadOf = (job: Job, input: unknown): JsonValue => {
		let payload: JsonValue;
		try {
			// What the job reads when it runs, so that what is checked is that.
			payload = storedJsonOf(input ?? {});
		} catch (cause) {
			throw new InvalidDeliveryRequest({
				source,
				details: {
					reason: `The input of the job "${job.name}" cannot be stored as JSON.`,
				},
				cause,
			});
		}
		const parsed = job.useCase.blueprint.safeParse(payload as never);
		if (parsed.issues) {
			invalidUseCaseValue(parsed.issues, job.useCase.useCaseName, "input");
		}
		const refused = contextIssuesOf(job, contextFor(job, parsed.value));
		if (refused) {
			invalidUseCaseValue(refused, job.useCase.useCaseName, "context");
		}
		return payload;
	};

	const inRuntime = <Value>(run: () => Value): Value =>
		runtime === undefined ? run() : withApplicationRuntime(runtime, run);

	const store = async (
		job: Job,
		payload: JsonValue,
		{ dueAt, key }: { readonly dueAt?: string; readonly key?: string },
		scope: ExecutionScope | undefined,
		/** A tick of a schedule: always stored, as its key keeps it to one. */
		ticks = false,
	): Promise<DeliveryReceipt> => {
		const backend = backendOf(queues, job.queue);
		if (backend !== undefined) {
			const { name, queue } = job;
			const asked = {
				...(dueAt === undefined ? {} : { dueAt }),
				...(key === undefined || ticks ? {} : { key }),
			};
			checkSend(name, payload, asked, backend, fail);
			// In a transaction it is stored with what the call writes, and the
			// engine sends it after the commit.
			if (!ticks && !(scope !== undefined && scope.providers.size > 0)) {
				const sent = { job: name, queue, input: payload, ...asked };
				return inRuntime(() => sendJob(sent, backend, repository, scope?.span));
			}
		}
		const [receipt] = await deliveryWriterOf(repository, scope).write([
			{
				kind: "job",
				queue: job.queue,
				target: job.name,
				payload,
				...(dueAt === undefined ? {} : { dueAt }),
				...(key === undefined ? {} : { key }),
			},
		]);
		return Object.freeze(receipt as DeliveryReceipt);
	};

	const enqueue: JobEnqueuer = async (name, input, options, scope) => {
		const job = jobOf(name);
		const { key, ...when } = optionsOf(options, fail);
		return store(
			job,
			payloadOf(job, input),
			{ ...when, ...(key === undefined ? {} : { key: `${name}:${key}` }) },
			scope,
		);
	};
	const run = async (
		job: Job,
		payload: JsonValue,
		delivery: { readonly id: string; readonly attempt: number },
		span: ITraceSpan | undefined,
		/** What is wrong with the input, in words a log may have. */
		wordsOf: (blueprint: AnyBlueprint, issues: readonly Issue[]) => string = (
			_,
			issues,
		) => issuesSummaryOf(issues),
	): Promise<Summary | undefined> => {
		const reject = (
			what: string,
			blueprint: AnyBlueprint,
			issues: readonly Issue[],
		): never => {
			throw new DeliveryRejected({
				source: job.name,
				details: {
					reason: `The stored input no longer ${what} "${job.settings.run}"${wordsOf(blueprint, issues)}`,
				},
			});
		};
		const parsed = job.useCase.blueprint.safeParse(payload as never);
		if (parsed.issues)
			return reject("fits", job.useCase.blueprint, parsed.issues);
		const context = contextFor(job, parsed.value);
		const refused = contextIssuesOf(job, context);
		if (refused) {
			const blueprint = job.operation?.command.context ?? job.useCase.context;
			reject(
				"gives the context of",
				(blueprint ?? job.useCase.blueprint) as AnyBlueprint,
				refused,
			);
		}
		const { operation } = job;
		// A job runs as no principal: its `access.flag` is read for none, and a
		// flag that is off fails the attempt.
		const gate = flagGateOf(
			job.name,
			settings.boundUseCase(job.useCase),
			operation?.command.context,
		);
		const flags =
			gate === undefined ? undefined : await gate(undefined, context);
		if (operation !== undefined) {
			const answer = await settings.boundCommand(operation.command).run(
				operation.name,
				payload as never,
				{
					...(context === undefined ? {} : { context }),
					[CurrentDeliveryKey]: delivery,
					[CallerSpanKey]: span,
					[FlagsKey]: flags,
				} as never,
			);
			return summaryOf(job.useCase, answer);
		}
		const Bound = settings.boundUseCase(job.useCase);
		const scope: ExecutionScope = {
			providers: new Map(),
			delivery,
			...(flags === undefined ? {} : { flags }),
			...(span === undefined ? {} : { span }),
		};
		const bound = new Bound(payload, { context, [ScopeKey]: scope });
		return summaryOf(job.useCase, await bound.execute());
	};

	return {
		handles: Object.freeze(
			Object.fromEntries(
				[...jobs.keys()].map((name) => [
					name,
					Object.freeze({
						enqueue: (input?: unknown, options?: JobEnqueueOptions) =>
							inRuntime(() => enqueue(name, input, options, undefined)),
					}),
				]),
			),
		),
		enqueue,
		enqueueOnce: async (name, input, key, dueAt) => {
			const job = jobOf(name);
			return store(
				job,
				payloadOf(job, input),
				{ key, ...(dueAt === undefined ? {} : { dueAt }) },
				undefined,
				true,
			);
		},
		payloadOf: (name, input) => payloadOf(jobOf(name), input),
		targetOf: (name) => {
			const job = jobs.get(name);
			if (job === undefined) return undefined;
			const backend = backendOf(queues, job.queue);
			return backend !== undefined
				? relayTargetOf(name, backend)
				: {
						...job.attempts,
						handle: ({ id, attempt, payload }, span) =>
							run(job, payload, Object.freeze({ id, attempt }), span),
					};
		},
		runOf: (queue, name) => {
			const job = jobs.get(name);
			return job === undefined || job.queue !== queue
				? undefined
				: async (input, delivery, span) => {
						// Anyone who may write to the queue wrote it.
						await run(
							job,
							input,
							delivery,
							span,
							(blueprint, issues) => `: ${safeIssuesOf(blueprint, issues)}.`,
						);
					};
		},
	};
}
