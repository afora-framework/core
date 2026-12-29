import { canonicalAudit } from "./audit";
import { catalog, identityKeysOf, recordPlugin } from "./catalog";
import { completeSpec } from "./complete";
import { canonicalDelivery } from "./delivery";
import { canonicalEncrypted, encryptedKeysOf } from "./encrypted";
import { eventListsOf } from "./entity-events";
import { canonicalExpires } from "./entity-expires";
import { canonicalEntitySchema } from "./entity-schema";
import { canonicalFlags } from "./flags";
import {
	canonicalFormulas,
	canonicalResources,
	compactResources,
	foldFormulas,
} from "./formulas";
import { flagOf } from "./graph";
import { canonicalIdempotency } from "./idempotency";
import { canonicalJobs } from "./jobs";
import { canonicalLimits } from "./limits";
import { type Field, parseField } from "./model";
import { everyStepOf, withLists } from "./nested-steps";
import { canonicalNotifications } from "./notifications";
import { canonicalPresentation } from "./presentation";
import { canonicalProbe, isProbeKind } from "./probes";
import { canonicalDerive } from "./record-derive";
import { canonicalSchedules } from "./schedules";
import { type Scope, scopeOf } from "./scope";
import { canonicalSequence } from "./sequence";
import { isListResponseSpec, isObject } from "./spec/field";
import {
	COLLECTIONS,
	type CodegenOptions,
	DEFAULT_OUTPUT_DIR,
	type FieldSpec,
	type ResolvedSpec,
	type Spec,
	type SpecIssue,
} from "./spec/types";
import { canonicalSubscriptions } from "./subscriptions";
import { canonicalTeams } from "./team";
import { errorNameOf } from "./use-case";
import { canonicalView } from "./views";

type Json = Record<string, unknown>;

const parse = (value: unknown): Field | undefined => parseField(value, [], []);

/** A field in the canonical object form: only what is not a default. */
export function canonicalField(field: Field): Json {
	const base: Json =
		field.kind === "type"
			? {
					type: field.type,
					...(field.with && Object.keys(field.with).length > 0
						? { with: field.with }
						: {}),
				}
			: field.kind === "enum"
				? {
						enum: [...field.values],
						...(field.name === undefined ? {} : { name: field.name }),
						...(field.default === undefined ? {} : { default: field.default }),
					}
				: field.kind === "variant"
					? { variant: canonicalVariant(field) }
					: field.kind === "file"
						? { file: canonicalFile(field) }
						: field.kind === "money"
							? { money: canonicalMoney(field) }
							: field.kind === "sequence"
								? { sequence: canonicalSequence(field) }
								: field.kind === "localized"
									? { localized: canonicalLocalized(field.of) }
									: { fields: canonicalFields(field.fields) };
	const evolution =
		field.kind === "inline" ||
		field.kind === "localized" ||
		field.kind === "variant" ||
		field.kind === "file" ||
		field.kind === "money" ||
		field.kind === "sequence"
			? {}
			: {
					...(field.fill === undefined ? {} : { fill: field.fill }),
					...(field.renamedFrom === undefined
						? {}
						: { renamedFrom: field.renamedFrom }),
				};
	return {
		...base,
		...evolution,
		...(field.optional ? { optional: true } : {}),
		...(field.list ? { list: { ...field.list } } : {}),
		...(field.clearable ? { clearable: true } : {}),
	};
}

/** What a localized field holds: its type by name when that says all. */
function canonicalLocalized(of: Field): Json | string {
	const canonical = canonicalField(of);
	return typeof canonical.type === "string" &&
		Object.keys(canonical).length === 1
		? canonical.type
		: canonical;
}

/** The options of a file, in their order: only those given. */
function canonicalFile(file: {
	readonly types?: readonly string[];
	readonly maxBytes?: number;
	readonly name?: string;
}): Json {
	return {
		...(file.types === undefined ? {} : { types: [...file.types] }),
		...(file.maxBytes === undefined ? {} : { maxBytes: file.maxBytes }),
		...(file.name === undefined ? {} : { name: file.name }),
	};
}

/** The options of an amount of money, in their order: only those given. */
function canonicalMoney(money: {
	readonly currency?: string | readonly string[];
	readonly min?: number;
	readonly max?: number;
	readonly nonNegative?: boolean;
	readonly name?: string;
}): Json {
	return {
		...(money.currency === undefined
			? {}
			: {
					currency:
						typeof money.currency === "string"
							? money.currency
							: [...money.currency],
				}),
		...(money.min === undefined ? {} : { min: money.min }),
		...(money.max === undefined ? {} : { max: money.max }),
		...(money.nonNegative === true ? { nonNegative: true } : {}),
		...(money.name === undefined ? {} : { name: money.name }),
	};
}

/** The `variant` of a variant field: its key, and each variant by name or with canonical fields. */
function canonicalVariant(field: Extract<Field, { kind: "variant" }>): Json {
	return {
		key: field.key,
		of: Object.fromEntries(
			Object.entries(field.variants).map(([tag, target]) => [
				tag,
				"type" in target
					? target.type
					: { fields: canonicalFields(target.fields) },
			]),
		),
	};
}

function canonicalFields(fields: Readonly<Record<string, Field>>): Json {
	return Object.fromEntries(
		Object.entries(fields).map(([key, field]) => [key, canonicalField(field)]),
	);
}

function fieldsOf(value: unknown): Json {
	if (!isObject(value)) return {};
	return Object.fromEntries(
		Object.entries(value).flatMap(([key, field]) => {
			const parsed = parse(field);
			return parsed ? [[key, canonicalField(parsed)]] : [];
		}),
	);
}

function keep(list: unknown): string[] | undefined {
	if (!Array.isArray(list)) return undefined;
	const unique = [...new Set(list.filter((item) => typeof item === "string"))];
	return unique.length > 0 ? unique : undefined;
}

/** The indexes of a repository, by name in order, each with its `where` and its `orderBy`, `startsWith` or `search`; none when empty. */
function canonicalIndexes(indexes: unknown): { indexes?: unknown } {
	if (typeof indexes !== "object" || indexes === null || Array.isArray(indexes))
		return {};
	const entries = Object.entries(indexes as Record<string, unknown>)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([name, index]) => {
			const { where, orderBy, startsWith, search, language } = (index ??
				{}) as {
				where?: unknown;
				orderBy?: unknown;
				startsWith?: unknown;
				search?: unknown;
				language?: unknown;
			};
			return [
				name,
				{
					where: Array.isArray(where) ? [...where] : where,
					...(orderBy === undefined ? {} : { orderBy }),
					...(startsWith === undefined ? {} : { startsWith }),
					...(search === undefined ? {} : { search }),
					...(language === undefined ? {} : { language }),
				},
			];
		});
	return entries.length > 0 ? { indexes: Object.fromEntries(entries) } : {};
}

/** The parents of a repository, by key in order, each with its repository and onDelete; none when empty. */
function canonicalParents(parents: unknown): { parents?: unknown } {
	if (typeof parents !== "object" || parents === null || Array.isArray(parents))
		return {};
	const entries = Object.entries(parents as Record<string, unknown>)
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([key, parent]) => {
			const { repository, onDelete } = (parent ?? {}) as {
				repository?: unknown;
				onDelete?: unknown;
			};
			return [key, { repository, onDelete }];
		});
	return entries.length > 0 ? { parents: Object.fromEntries(entries) } : {};
}

/** The scope of a repository: its key and the context key, in that order. */
function canonicalScope(scope: unknown): { scope?: unknown } {
	if (!isObject(scope)) return {};
	return { scope: { key: scope.key, context: scope.context } };
}

function canonicalRecord(
	name: string,
	value: Json,
	entity: boolean,
	scope: Scope,
): Json {
	const fields = isObject(value.fields) ? value.fields : {};
	const plugins = keep(value.plugins);
	const pluginKeys = new Set(
		(plugins ?? []).flatMap((plugin) => recordPlugin(plugin)?.keys ?? []),
	);
	const identity = new Set<string>(entity ? identityKeysOf(value) : []);
	const implied = (key: string, flag: "unique" | "sensitive") => {
		const parsed = parse(fields[key]);
		return parsed ? flagOf(parsed, flag, scope) : false;
	};
	const stored = encryptedKeysOf(value);
	const option = (
		key: "sensitive" | "unique" | "change",
	): string[] | undefined => {
		const list = keep(value[key])?.filter(
			(item) =>
				!pluginKeys.has(item) &&
				(key === "change" || !identity.has(item)) &&
				(key === "change" || !implied(item, key)) &&
				// An encrypted key is sensitive.
				!(key === "sensitive" && entity && stored.includes(item)),
		);
		return list && list.length > 0 ? list.sort() : undefined;
	};
	const [sensitive, unique, change] = [
		option("sensitive"),
		option("unique"),
		option("change"),
	];
	void name;
	const { encrypted, acceptPlain } = entity ? canonicalEncrypted(value) : {};
	const expires = entity ? canonicalExpires(value.expires) : undefined;
	// Events: a list per cycle and for `emits`, each a name or { name, handler }.
	const events = Object.fromEntries(
		Object.entries(entity ? eventListsOf(value.events) : {})
			.filter(([, list]) => list.length > 0)
			.map(([cycle, list]) => [
				cycle,
				list.map((entry) =>
					entry.handler === undefined && entry.payload === undefined
						? entry.name
						: {
								name: entry.name,
								...(entry.handler === undefined
									? {}
									: { handler: { import: entry.handler } }),
								...(entry.payload === undefined
									? {}
									: { payload: canonicalBlueprintRef(entry.payload) }),
								...(entry.from === undefined ? {} : { from: entry.from }),
							},
				),
			]),
	);
	return {
		fields: fieldsOf(value.fields),
		...(sensitive ? { sensitive } : {}),
		...(encrypted ? { encrypted } : {}),
		...(acceptPlain ? { acceptPlain } : {}),
		...(unique ? { unique } : {}),
		...(change ? { change } : {}),
		...canonicalDerive(value),
		...(plugins ? { plugins } : {}),
		...(entity ? canonicalFormulas(value.formulas) : {}),
		...(Object.keys(events).length > 0 ? { events } : {}),
		...(entity &&
		(value.id === "uuid" || value.id === "key" || value.id === "serial")
			? { id: value.id }
			: {}),
		...(entity && value.versioned === true ? { versioned: true } : {}),
		...(entity ? canonicalPresentation(value) : {}),
		...(expires ? { expires: expires as Json } : {}),
		...(entity ? canonicalEntitySchema(value) : {}),
		...(isObject(value.implementation)
			? { implementation: { ...value.implementation } }
			: {}),
	};
}

function canonicalProperty(name: string, value: Json): Json {
	const optional = value.optional === true ? { optional: true } : {};
	if (value.opaque === true) {
		return {
			opaque: true,
			ref: typeof value.ref === "string" ? value.ref : name,
			import: value.import,
		};
	}
	if (isObject(value.file)) {
		return { file: canonicalFile(value.file), ...optional };
	}
	if (isObject(value.money)) {
		return { money: canonicalMoney(value.money), ...optional };
	}
	if (Array.isArray(value.enum)) {
		return {
			enum: [...value.enum],
			...(value.name === undefined ? {} : { name: value.name }),
			...(value.default === undefined ? {} : { default: value.default }),
			...optional,
		};
	}
	return {
		base: value.base,
		...(isObject(value.with) && Object.keys(value.with).length > 0
			? { with: value.with }
			: {}),
		...optional,
	};
}

/**
 * A provider in its long form: `"inMemory"` is `{ use: "inMemory", options: {} }`.
 * A provider that is not declared stays undeclared: it is never the same as a shared one.
 */
function canonicalProvider(value: unknown): unknown {
	if (value === "inMemory") return { use: "inMemory", options: {} };
	if (isObject(value) && typeof value.use === "string") {
		return {
			use: value.use,
			options: isObject(value.options) ? value.options : {},
		};
	}
	return value;
}

/** The default message of a declared exception without one. */
export const defaultMessageOf = (name: string): string => `${name}.`;

function canonicalException(name: string, value: Json): Json {
	return {
		layer: value.layer,
		...(typeof value.message === "string" &&
		value.message !== defaultMessageOf(name)
			? { message: value.message }
			: {}),
	};
}

/** A blueprint reference as written: a name stays a name, fields get canonical. */
function canonicalBlueprintRef(value: unknown): unknown {
	return isObject(value) ? { fields: fieldsOf(value.fields) } : value;
}

/** A response: a blueprint, or a list field in its canonical form. */
function canonicalResponse(value: unknown): unknown {
	if (!isListResponseSpec(value)) return canonicalBlueprintRef(value);
	const field = parse(value);
	return field ? canonicalField(field) : value;
}

function cloneJson<Value>(value: Value): Value {
	return JSON.parse(JSON.stringify(value)) as Value;
}

/** A core exception is `{ core }` in a step; a declared one is its name. */
function canonicalStep(step: unknown): unknown {
	if (!isObject(step)) return step;
	const copy = withLists(cloneJson(step) as Json, (steps) =>
		steps.map(canonicalStep),
	) as Json;
	const canonicalError = (error: unknown): unknown => {
		const name = errorNameOf(error);
		return name !== undefined && catalog().coreExceptions.includes(name)
			? { core: name }
			: error;
	};
	if (Object.hasOwn(copy, "ensure")) copy.error = canonicalError(copy.error);
	if (isObject(copy.catch)) {
		copy.catch = Object.fromEntries(
			Object.entries(copy.catch).map(([name, target]) => [
				name,
				canonicalError(target),
			]),
		);
	}
	if (Object.hasOwn(copy, "run") && copy.params !== undefined) {
		copy.params = canonicalBlueprintRef(copy.params) as Json;
	}
	if (Object.hasOwn(copy, "run") && copy.returns !== undefined) {
		const field = parseField(copy.returns, [], []);
		if (field) copy.returns = canonicalField(field);
	}
	return copy;
}

/** The options of a standard use case: core exceptions as `{ core }`, no `name`. */
function canonicalGenericOptions(options: Json): Json {
	const { name: _name, ...rest } = cloneJson(options) as Json;
	const canonicalError = (error: unknown): unknown => {
		const name = errorNameOf(error);
		return name !== undefined && catalog().coreExceptions.includes(name)
			? { core: name }
			: error;
	};
	if (isObject(rest.errors)) {
		rest.errors = Object.fromEntries(
			Object.entries(rest.errors).map(([kind, error]) => [
				kind,
				canonicalError(error),
			]),
		);
	}
	if (Array.isArray(rest.throws)) rest.throws = rest.throws.map(canonicalError);
	return rest;
}

/**
 * The `route`, `access`, `idempotent`, `limits` and `live` of a use case as `useCaseOf` keeps them: the
 * method and the header names in lower case, the keys in one order, and no
 * `public: false` nor `idempotent: false`.
 */
function canonicalRouting(value: Json): Json {
	const out: Json = {};
	const { route, access } = value;
	if (isObject(route)) {
		const headers = isObject(route.headers)
			? Object.fromEntries(
					Object.entries(route.headers).map(([key, name]) => [
						key,
						typeof name === "string" ? name.toLowerCase() : name,
					]),
				)
			: route.headers;
		out.route = {
			method:
				typeof route.method === "string"
					? route.method.toLowerCase()
					: route.method,
			...(route.path === undefined ? {} : { path: route.path }),
			...(route.status === undefined ? {} : { status: route.status }),
			...(route.statuses === undefined ? {} : { statuses: route.statuses }),
			...(route.query === undefined ? {} : { query: route.query }),
			...(headers === undefined ? {} : { headers }),
			...(route.cookie === undefined ? {} : { cookie: route.cookie }),
			...(route.setCookie === undefined ? {} : { setCookie: route.setCookie }),
			...(route.body === undefined ? {} : { body: route.body }),
			...(route.cache === undefined ? {} : { cache: route.cache }),
		};
	} else if (route !== undefined) out.route = route;
	if (isObject(access)) {
		const flag = access.flag === undefined ? {} : { flag: access.flag };
		out.access =
			access.public === true
				? { public: true, ...flag }
				: {
						...flag,
						...(access.scopes === undefined ? {} : { scopes: access.scopes }),
						...(access.owner === undefined ? {} : { owner: access.owner }),
						...(access.context === undefined
							? {}
							: { context: access.context }),
						...(access.tenant === undefined ? {} : { tenant: access.tenant }),
						...(access.verified === undefined
							? {}
							: { verified: access.verified }),
						...(access.secondFactor === undefined
							? {}
							: { secondFactor: access.secondFactor }),
					};
	} else if (access !== undefined) out.access = access;
	if (value.idempotent !== undefined && value.idempotent !== false) {
		out.idempotent = value.idempotent;
	}
	if (value.limits !== undefined) out.limits = canonicalLimits(value.limits);
	if (value.live !== undefined) out.live = value.live;
	if (value.versioned !== undefined && value.versioned !== false) {
		out.versioned = value.versioned;
	}
	return out;
}

function canonicalUseCase(value: Json): Json {
	const tags = keep(value.tags);
	if (isProbeKind(value.generic)) return canonicalProbe(value) as Json;
	if (typeof value.generic === "string") {
		const options = isObject(value.options)
			? canonicalGenericOptions(value.options)
			: undefined;
		return {
			generic: value.generic,
			repository: value.repository,
			...(options && Object.keys(options).length > 0 ? { options } : {}),
			...(typeof value.description === "string"
				? { description: value.description }
				: {}),
			...(tags ? { tags } : {}),
			...(value.deprecated === true ? { deprecated: true } : {}),
			...canonicalRouting(value),
		};
	}
	const errors = keep(value.errors);
	const dependencies =
		isObject(value.dependencies) && Object.keys(value.dependencies).length > 0
			? { dependencies: { ...value.dependencies } }
			: {};
	const implementation = isObject(value.implementation)
		? Array.isArray(value.implementation.steps)
			? { steps: value.implementation.steps.map(canonicalStep) }
			: { ...value.implementation }
		: value.implementation;
	return {
		...(typeof value.description === "string"
			? { description: value.description }
			: {}),
		...(tags ? { tags } : {}),
		...(value.deprecated === true ? { deprecated: true } : {}),
		...canonicalRouting(value),
		input: canonicalBlueprintRef(value.input),
		response: canonicalResponse(value.response),
		...(value.context === undefined
			? {}
			: { context: canonicalBlueprintRef(value.context) }),
		...(value.parts === undefined
			? {}
			: { parts: canonicalBlueprintRef(value.parts) }),
		...dependencies,
		...(Array.isArray(value.flags) ? { flags: [...value.flags] } : {}),
		...(errors ? { errors } : {}),
		implementation,
	};
}

function canonicalCommand(value: Json, scope: Scope): Json {
	const tags = keep(value.tags);
	return {
		...(typeof value.description === "string"
			? { description: value.description }
			: {}),
		...(tags ? { tags } : {}),
		...(value.context === undefined
			? {}
			: { context: canonicalBlueprintRef(value.context) }),
		...canonicalResources(value.resources, scope),
		useCases: isObject(value.useCases) ? { ...value.useCases } : value.useCases,
		...(value.transaction === true ? { transaction: true } : {}),
		...(Array.isArray(value.environments) && value.environments.length > 0
			? { environments: [...value.environments] }
			: {}),
		...(value.events !== undefined && value.events !== "after-commit"
			? { events: canonicalEvents(value.events) }
			: {}),
		...(value.onEventError === undefined
			? {}
			: { onEventError: cloneJson(value.onEventError) }),
	};
}

/** The events policy: a policy without options loses its empty `options`. */
function canonicalEvents(events: unknown): unknown {
	if (
		isObject(events) &&
		Object.hasOwn(events, "policy") &&
		isObject(events.options) &&
		Object.keys(events.options).length === 0
	) {
		return { policy: events.policy };
	}
	return cloneJson(events);
}

function canonicalPipeEntry(entry: unknown): unknown {
	if (!isObject(entry)) return entry;
	const kind = Object.hasOwn(entry, "sink") ? "sink" : "transform";
	if (!Object.hasOwn(entry, kind)) return cloneJson(entry);
	const options = entry.options;
	return {
		[kind]: entry[kind],
		...(isObject(options) && Object.keys(options).length > 0
			? { options: cloneJson(options) }
			: {}),
	};
}

function canonicalOutput(value: Json): Json {
	return {
		commands: Array.isArray(value.commands) ? [...value.commands] : [],
		...(isObject(value.statuses) && Object.keys(value.statuses).length > 0
			? { statuses: { ...value.statuses } }
			: {}),
		...(isObject(value.access) && value.access.required === true
			? { access: { required: true } }
			: {}),
		pipe: Array.isArray(value.pipe) ? value.pipe.map(canonicalPipeEntry) : [],
	};
}

const providerOf = (value: unknown): Json =>
	value === undefined ? {} : { provider: canonicalProvider(value) };

/**
 * The spec in a canonical form, where equivalent specs are equal: every field
 * in object form, defaults left out, `unique`/`sensitive` without what a
 * property or plugin already implies, and `output.dir` filled in. Two specs
 * that generate the same code have the same normalized form, so what `input`
 * leaves out is derived (with the catalogs of `options`), and the `status` of
 * an exception is in the `statuses` of the outputs.
 */
export function normalizeSpec(
	input: Spec,
	extended: Readonly<Record<string, ResolvedSpec>> = {},
	options: CodegenOptions = {},
): Spec {
	const complete = completeSpec(input, extended, options);
	return writtenForm(complete.spec as Spec, complete.extended);
}

/** The canonical form of a complete spec as its author writes it: what formulas give is theirs. */
export const writtenForm = (
	complete: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
): Spec =>
	foldFormulas(
		normalizeComplete(complete, extended) as unknown as Json,
		complete,
	) as unknown as Spec;

/** The canonical form of a spec already complete. */
export function normalizeComplete(
	input: Spec,
	extended: Readonly<Record<string, ResolvedSpec>>,
): Spec {
	const spec = input as unknown as Json;
	const sink: SpecIssue[] = [];
	const scope = scopeOf(spec, extended, sink);
	const out: Json = { version: 1 };
	if (typeof spec.name === "string") out.name = spec.name;
	if (isObject(spec.languages)) out.languages = spec.languages;
	if (Array.isArray(spec.extends) && spec.extends.length > 0) {
		out.extends = [...spec.extends];
	}
	out.output = {
		dir:
			isObject(spec.output) && typeof spec.output.dir === "string"
				? spec.output.dir
				: DEFAULT_OUTPUT_DIR,
	};
	Object.assign(out, providerOf(spec.provider));
	// Named providers in their long form, by key in order.
	if (isObject(spec.providers) && Object.keys(spec.providers).length > 0) {
		out.providers = Object.fromEntries(
			Object.keys(spec.providers)
				.sort()
				.map((key) => [key, canonicalProvider((spec.providers as Json)[key])]),
		);
	}
	// The level in full (info when omitted); an import stays as it is.
	if (isObject(spec.log)) {
		out.log = Object.hasOwn(spec.log, "import")
			? { ...spec.log }
			: {
					level: typeof spec.log.level === "string" ? spec.log.level : "info",
					providers: Array.isArray(spec.log.providers)
						? [...spec.log.providers]
						: [],
				};
	}
	if (isObject(spec.trace)) out.trace = { ...spec.trace };
	// Publishers by key in order.
	if (isObject(spec.publishers) && Object.keys(spec.publishers).length > 0) {
		out.publishers = Object.fromEntries(
			Object.keys(spec.publishers)
				.sort()
				.map((key) => [key, cloneJson((spec.publishers as Json)[key])]),
		);
	}
	const delivery = canonicalDelivery(spec.delivery);
	if (delivery !== undefined) out.delivery = delivery;
	const idempotency = canonicalIdempotency(spec.idempotency);
	if (idempotency !== undefined) out.idempotency = idempotency;
	const audit = canonicalAudit(spec.audit);
	if (audit !== undefined) out.audit = audit;
	Object.assign(
		out,
		canonicalJobs(spec),
		canonicalSchedules(spec),
		canonicalFlags(spec),
		canonicalNotifications(spec),
		canonicalTeams(spec),
	);
	const subscriptions = canonicalSubscriptions(spec.subscriptions);
	if (subscriptions !== undefined) out.subscriptions = subscriptions;
	// Services by name in order; a service of the catalog without empty options.
	if (isObject(spec.services) && Object.keys(spec.services).length > 0) {
		out.services = Object.fromEntries(
			Object.keys(spec.services)
				.sort()
				.map((key) => {
					const service = cloneJson((spec.services as Json)[key]);
					if (
						isObject(service) &&
						typeof service.use === "string" &&
						isObject(service.options) &&
						Object.keys(service.options).length === 0
					) {
						delete service.options;
					}
					return [key, service];
				}),
		);
	}
	// Remotes by name in order.
	if (isObject(spec.remotes) && Object.keys(spec.remotes).length > 0) {
		out.remotes = Object.fromEntries(
			Object.keys(spec.remotes)
				.sort()
				.map((key) => [key, cloneJson((spec.remotes as Json)[key])]),
		);
	}
	for (const collection of COLLECTIONS) {
		const declared = spec[collection];
		if (!isObject(declared)) continue;
		const entries = Object.entries(declared).filter(([, value]) =>
			isObject(value),
		) as [string, Json][];
		if (entries.length === 0) continue;
		out[collection] = Object.fromEntries(
			entries.map(([name, value]) => {
				switch (collection) {
					case "properties":
						return [name, canonicalProperty(name, value)];
					case "blueprints":
					case "environments":
						return [
							name,
							{
								fields: fieldsOf(value.fields),
								...canonicalPresentation(value),
							},
						];
					case "records":
					case "entities":
						return [
							name,
							canonicalRecord(name, value, collection === "entities", scope),
						];
					case "views":
						return [name, canonicalView(value)];
					case "exceptions":
						return [name, canonicalException(name, value)];
					case "useCases":
						return [
							name,
							{ ...canonicalUseCase(value), ...canonicalPresentation(value) },
						];
					case "commands":
						return [name, canonicalCommand(value, scope)];
					case "outputs":
						return [name, canonicalOutput(value)];
					default: {
						const relations = keep(value.relations);
						const environments = keep(value.environments);
						const text = keep(value.text);
						return [
							name,
							{
								entity: value.entity,
								actions: Array.isArray(value.actions) ? [...value.actions] : [],
								...providerOf(value.provider),
								...(value.deletion === "soft" ? { deletion: "soft" } : {}),
								...(relations ? { relations } : {}),
								...(environments ? { environments } : {}),
								...(text ? { text } : {}),
								...canonicalIndexes(value.indexes),
								...(value.scans === "warn" || value.scans === "reject"
									? { scans: value.scans }
									: {}),
								...canonicalParents(value.parents),
								...canonicalScope(value.scope),
								...(value.audit === true ? { audit: true } : {}),
							},
						];
					}
				}
			}),
		);
	}
	return out as unknown as Spec;
}

function compactField(field: Json): FieldSpec {
	const { type, optional, list, ...rest } = field as {
		type?: string;
		optional?: boolean;
		list?: Json;
		[key: string]: unknown;
	};
	const bounded = isObject(list) && Object.keys(list).length > 0;
	if (typeof type === "string" && Object.keys(rest).length === 0 && !bounded) {
		return `${type}${list ? "[]" : ""}${optional ? "?" : ""}`;
	}
	const compactFields = (fields: Json): Json =>
		Object.fromEntries(
			Object.entries(fields).map(([key, inner]) => [
				key,
				compactField(inner as Json),
			]),
		);
	if (isObject(rest.fields)) rest.fields = compactFields(rest.fields);
	if (isObject(rest.variant) && isObject(rest.variant.of)) {
		rest.variant = {
			...rest.variant,
			of: Object.fromEntries(
				Object.entries(rest.variant.of).map(([tag, target]) => [
					tag,
					isObject(target) && isObject(target.fields)
						? { fields: compactFields(target.fields) }
						: target,
				]),
			),
		};
	}
	return {
		...(type === undefined ? {} : { type }),
		...rest,
		...(optional ? { optional: true } : {}),
		...(list ? { list: bounded ? list : true } : {}),
	} as unknown as FieldSpec;
}

/** A provider in its shortest form: `"inMemory"`, or `{ use }` without empty options. */
function compactProvider(value: unknown): unknown {
	if (!isObject(value) || typeof value.use !== "string") return value;
	const empty =
		!isObject(value.options) || Object.keys(value.options).length === 0;
	if (!empty) return { use: value.use, options: value.options };
	return value.use === "inMemory" ? "inMemory" : { use: value.use };
}

/** A normalized spec with its fields in shorthand wherever the shorthand says the same. */
export function compactSpec(normalized: Spec): Spec {
	const spec = JSON.parse(JSON.stringify(normalized)) as Json;
	if (spec.provider !== undefined) {
		spec.provider = compactProvider(spec.provider);
	}
	if (isObject(spec.providers)) {
		for (const [key, value] of Object.entries(spec.providers)) {
			spec.providers[key] = compactProvider(value);
		}
	}
	if (isObject(spec.log) && spec.log.level === "info") {
		delete spec.log.level;
	}
	if (isObject(spec.repositories)) {
		for (const value of Object.values(spec.repositories)) {
			if (isObject(value) && value.provider !== undefined) {
				value.provider = compactProvider(value.provider);
			}
		}
	}
	const compactFields = (value: unknown): Json =>
		Object.fromEntries(
			Object.entries(isObject(value) ? value : {}).map(([key, field]) => [
				key,
				compactField(field as Json),
			]),
		);
	for (const collection of [
		"blueprints",
		"records",
		"entities",
		"environments",
	] as const) {
		const declared = spec[collection];
		if (!isObject(declared)) continue;
		for (const value of Object.values(declared)) {
			if (!isObject(value)) continue;
			value.fields = compactFields(value.fields);
			if (collection !== "entities" || !isObject(value.events)) continue;
			for (const event of Object.values(value.events).flat()) {
				if (isObject(event) && isObject(event.payload)) {
					event.payload.fields = compactFields(event.payload.fields);
				}
			}
		}
	}
	for (const view of Object.values(isObject(spec.views) ? spec.views : {})) {
		if (!isObject(view) || !isObject(view.fields)) continue;
		for (const given of Object.values(view.fields)) {
			if (!isObject(given)) continue;
			if (isObject(given.params)) {
				given.params.fields = compactFields(given.params.fields);
			}
			if (isObject(given.returns)) given.returns = compactField(given.returns);
		}
	}
	if (isObject(spec.commands)) {
		for (const value of Object.values(spec.commands)) {
			if (isObject(value)) compactResources(value);
			if (isObject(value) && isObject(value.context)) {
				value.context.fields = compactFields(value.context.fields);
			}
		}
	}
	if (isObject(spec.useCases)) {
		for (const value of Object.values(spec.useCases)) {
			if (!isObject(value)) continue;
			for (const key of ["input", "response", "context", "parts"]) {
				const ref = value[key];
				if (key === "response" && isListResponseSpec(ref)) {
					value[key] = compactField(ref as Json) as unknown as Json;
				} else if (isObject(ref)) ref.fields = compactFields(ref.fields);
			}
			const implementation = value.implementation;
			for (const { step } of everyStepOf(implementation)) {
				if (isObject(step.params)) {
					step.params.fields = compactFields(step.params.fields);
				}
				if (Object.hasOwn(step, "run") && isObject(step.returns)) {
					step.returns = compactField(step.returns);
				}
			}
		}
	}
	return spec as unknown as Spec;
}
