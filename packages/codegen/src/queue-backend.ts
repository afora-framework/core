import * as core from "@afora/core";
import type { QueueDescription } from "@afora/core/experimental";
import { isReference, jobsInScope, specsOf } from "./jobs";
import { sameJson } from "./json-patch";
import { everyStepOf } from "./nested-steps";
import { isJson, isJsonSchema } from "./policy";
import { checkImport, isImportObject } from "./provider";
import { issue, type Scope } from "./scope";
import { isIdentifier, isObject } from "./spec/field";
import type { QueueCatalogEntry, SpecIssue } from "./spec/types";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
type Capabilities = NonNullable<QueueCatalogEntry["capabilities"]>;

/** What a job of a queue with a backend cannot say: the backend owns its attempts. */
const RETRY_KEYS = ["maxAttempts", "lease", "backoff"];
const UNITS: Readonly<Record<string, number>> = {
	days: 86_400_000,
	hours: 3_600_000,
	minutes: 60_000,
	seconds: 1000,
};

/** Problems of the queue catalog the packages of the project give. */
export function checkQueueCatalog(
	supplied: readonly QueueCatalogEntry[],
	issues: SpecIssue[],
): void {
	const seen = new Set<string>();
	for (const [index, entry] of supplied.entries()) {
		const bad = (message: string) =>
			issues.push(
				issue([], "invalid_queue_catalog", `queues[${index}]: ${message}`),
			);
		if (!isObject(entry)) {
			bad(
				"an entry is { name, module, export, description?, options?, capabilities? }.",
			);
			continue;
		}
		if (typeof entry.name !== "string" || !isIdentifier(entry.name)) {
			bad('"name" must be an identifier.');
		} else if (seen.has(entry.name)) {
			bad(`"${entry.name}" is listed twice.`);
		} else seen.add(entry.name);
		if (typeof entry.module !== "string" || entry.module === "") {
			bad(
				'"module" must be a package or a path relative to the output directory.',
			);
		}
		if (typeof entry.export !== "string" || !isIdentifier(entry.export)) {
			bad('"export" must be the name of the function that makes the backend.');
		}
		if (
			entry.description !== undefined &&
			typeof entry.description !== "string"
		) {
			bad('"description" must be a string.');
		}
		if (
			entry.options !== undefined &&
			(!isObject(entry.options) || !isJsonSchema(entry.options))
		) {
			bad(
				'"options" must be the JSON Schema (draft 2020-12) of the options, an object.',
			);
		}
		if (entry.capabilities !== undefined && !isObject(entry.capabilities)) {
			bad(
				'"capabilities" must be { "maxDelay"?, "uniqueKeys"?, "ordering"? }.',
			);
		}
	}
}

/** What the queues with a backend in scope are: the name of the backend, and what it can do as far as it is known. */
function backendsOf(
	input: Json,
	scope: Scope,
	known: ReadonlyMap<string, QueueCatalogEntry>,
): Map<
	string,
	{ readonly label: string; readonly can: Capabilities; readonly spec: Json }
> {
	const found = new Map<
		string,
		{ label: string; can: Capabilities; spec: Json }
	>();
	// Those of the spec win over those it inherits, a queue at a time.
	for (const { spec } of [...specsOf(scope.extended), { spec: input }]) {
		for (const [name, queue] of Object.entries(
			isObject(spec.queues) ? spec.queues : {},
		)) {
			found.delete(name);
			const backend = isObject(queue) ? queue.backend : undefined;
			if (!isObject(backend)) continue;
			const { use } = backend;
			found.set(name, {
				label: typeof use === "string" ? `"${use}"` : "a backend of its own",
				can: (typeof use === "string" && known.get(use)?.capabilities) || {},
				spec: backend,
			});
		}
	}
	return found;
}

/**
 * Checks the `backend` of each of the `queues`, and that nothing asks of a
 * queue with one what it cannot do: the attempts of a job, which the backend
 * owns, a key or a delay it has not, or to hold events. `kind` says what is
 * looked at: the queues and what jobs ask of them, or the subscriptions.
 */
export function checkQueueBackends(
	kind: "job" | "subscription",
	input: Json,
	scope: Scope,
	catalog: readonly QueueCatalogEntry[],
	issues: SpecIssue[],
): void {
	const known = new Map(
		catalog
			.filter((entry) => isObject(entry) && typeof entry.name === "string")
			.map((entry) => [entry.name, entry]),
	);
	for (const [name, queue] of Object.entries(
		kind === "job" && isObject(input.queues) ? input.queues : {},
	)) {
		if (!isObject(queue) || queue.backend === undefined) continue;
		checkBackend(queue.backend, ["queues", name, "backend"], known, issues);
	}
	const backends = backendsOf(input, scope, known);
	if (backends.size === 0) return;
	const refuse = (path: Path, message: string) =>
		issues.push(issue(path, "queue_backend_limit", message));

	if (kind === "job") {
		const all = [...backends];
		for (const [index, [name, { spec, label }]] of all.entries()) {
			const same = all
				.slice(0, index)
				.find(([, other]) => sameJson(other.spec, spec));
			if (same === undefined) continue;
			issues.push(
				issue(
					["queues", name],
					"queue_conflict",
					`"${same[0]}" and "${name}" are the same queue on ${label}, and each would receive the jobs of the other: give each a queue of its own.`,
				),
			);
		}
	}

	const holdsEvents = (path: Path, holder: string, queue: string) => {
		const backend = backends.get(queue);
		if (backend === undefined) return;
		refuse(
			path,
			`${holder} stores events in the queue "${queue}", which is on ${backend.label}: a queue with a backend holds jobs only. Name another queue.`,
		);
	};
	if (kind === "subscription") {
		for (const [name, subscription] of Object.entries(
			isObject(input.subscriptions) ? input.subscriptions : {},
		)) {
			if (!isObject(subscription)) continue;
			holdsEvents(
				["subscriptions", name, "queue"],
				`The subscription "${name}"`,
				typeof subscription.queue === "string" ? subscription.queue : "default",
			);
		}
		return;
	}

	const tuned = isObject(input.delivery) ? input.delivery.queues : undefined;
	for (const name of Object.keys(isObject(tuned) ? tuned : {})) {
		if (!backends.has(name)) continue;
		refuse(
			["delivery", "queues", name],
			`"${name}" has a backend in "queues", and "delivery.queues" tunes those of the database: take it out of here.`,
		);
	}

	const own = isObject(input.jobs) ? input.jobs : {};
	const jobs = jobsInScope(input, scope.extended);
	const backendOfJob = (job: unknown) => {
		const spec = typeof job === "string" ? jobs.get(job)?.spec : undefined;
		if (!isObject(spec)) return undefined;
		const queue = typeof spec.queue === "string" ? spec.queue : "default";
		const backend = backends.get(queue);
		return backend === undefined ? undefined : { ...backend, queue, spec };
	};
	for (const name of jobs.keys()) {
		const backend = backendOfJob(name);
		if (backend === undefined) continue;
		const { queue, label, spec } = backend;
		for (const key of RETRY_KEYS) {
			if (spec[key] === undefined) continue;
			refuse(
				Object.hasOwn(own, name) ? ["jobs", name, key] : ["queues", queue],
				`The job "${name}" has "${key}", and its queue "${queue}" is on ${label}, which owns the attempts of its messages: set them there, and leave "${key}" out.`,
			);
		}
	}

	holdsEvents(["queues", "events"], "The application", "events");
	for (const decl of scope.decls.values()) {
		if (decl.via !== undefined) continue;
		if (decl.kind === "command") {
			const { events } = decl.spec;
			const options = isObject(events) ? events.options : undefined;
			const queue = isObject(options) ? options.queue : undefined;
			if (typeof queue === "string" && queue !== "events") {
				holdsEvents(
					["commands", decl.name, "events", "options", "queue"],
					`"${decl.name}"`,
					queue,
				);
			}
		}
		if (decl.kind !== "useCase") continue;
		for (const { step, path } of everyStepOf(decl.spec.implementation)) {
			if (!Object.hasOwn(step, "enqueue")) continue;
			const backend = backendOfJob(step.enqueue);
			if (backend === undefined) continue;
			const { label, can } = backend;
			const here = ["useCases", decl.name, "implementation", ...path];
			if (step.key !== undefined && can.uniqueKeys === false) {
				refuse(
					[...here, "key"],
					`The job "${String(step.enqueue)}" takes no key: its queue is on ${label}, which has no unique keys.`,
				);
			}
			const delay = writtenDelayOf(step.delay);
			if (can.maxDelay !== undefined && delay > can.maxDelay) {
				refuse(
					[...here, "delay"],
					`The job "${String(step.enqueue)}" can wait ${can.maxDelay / 1000} seconds at most: its queue is on ${label}, which has no longer delay.`,
				);
			}
		}
	}
}

/** The milliseconds of a delay written in a step; 0 for what is known only when it runs. */
function writtenDelayOf(delay: unknown): number {
	if (!isObject(delay) || isReference(delay)) return 0;
	return Object.entries(delay).reduce(
		(sum, [unit, amount]) =>
			typeof amount === "number" ? sum + amount * (UNITS[unit] ?? 0) : sum,
		0,
	);
}

/** Checks one `backend`: `{ "use", "options"? }` of the catalog, or `{ "import" }`. */
function checkBackend(
	backend: unknown,
	path: Path,
	known: ReadonlyMap<string, QueueCatalogEntry>,
	issues: SpecIssue[],
): void {
	if (isImportObject(backend)) {
		checkImport(backend as Json, path, issues);
		return;
	}
	if (!isObject(backend) || !Object.hasOwn(backend, "use")) {
		issues.push(
			issue(
				path,
				"invalid_queue",
				'A backend is one of the catalog, { "use": "sqs", "options": {...} }, or one written by hand, { "import": "./queues.ts#emails" }.',
			),
		);
		return;
	}
	for (const key of Object.keys(backend)) {
		if (key === "use" || key === "options") continue;
		issues.push(
			issue(
				[...path, key],
				"unknown_key",
				`"${key}" is not a key of a backend of the catalog: { "use": name, "options": {...} }.`,
			),
		);
	}
	const { use, options } = backend;
	const entry = typeof use === "string" ? known.get(use) : undefined;
	if (entry === undefined) {
		const names = [...known.keys()];
		issues.push(
			issue(
				[...path, "use"],
				"unknown_queue_backend",
				`${typeof use === "string" ? `"${use}"` : "The backend"} is not a queue backend of the catalog. ${names.length > 0 ? `Known: ${names.join(", ")}; others` : "They"} come from the packages the project depends on ("sqs" from @afora/sqs).`,
				{ name: use, among: names },
			),
		);
		return;
	}
	const invalid = (at: Path, message: string) =>
		issues.push(
			issue([...path, "options", ...at], "invalid_queue_options", message),
		);
	if (options !== undefined && (!isObject(options) || !isJson(options))) {
		invalid([], '"options" is a JSON object.');
		return;
	}
	if (!isObject(entry.options) || !isJsonSchema(entry.options)) return;
	// Left out, the options are `{}`: the schema still applies (its `required`).
	for (const found of core.jsonSchemaIssues(entry.options, options ?? {}, {
		source: entry.name,
	})) {
		const at = found.path.map(String);
		invalid(
			at,
			`${at.length > 0 ? at.join(".") : "The options"} ${found.message} (the options of "${entry.name}").`,
		);
	}
}

/**
 * The description of an application with the `backend` of each of its queues
 * as a spec writes it; `importOf` gives the reference of one JSON cannot say.
 */
export function withQueueBackends<
	Description extends {
		readonly name: string;
		readonly queues?: Readonly<Record<string, QueueDescription>>;
	},
>(
	description: Description,
	importOf: (queue: string) => string,
): Omit<Description, "queues"> & {
	readonly name: string;
	readonly queues?: Readonly<Record<string, { readonly from: string }>>;
} {
	const { queues, ...rest } = description;
	if (queues === undefined) return rest;
	return {
		...rest,
		queues: Object.fromEntries(
			Object.entries(queues).map(([name, { backend, ...queue }]) => [
				name,
				backend === undefined || queue.from !== description.name
					? queue
					: {
							...queue,
							backend: backend.opaque
								? { import: importOf(name) }
								: {
										use: backend.use,
										...(Object.keys(backend.options).length > 0
											? { options: structuredClone(backend.options) }
											: {}),
									},
						},
			]),
		),
	};
}
