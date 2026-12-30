import {
	aroundInSpec,
	aroundUseCases,
	catalog,
	type IdWireType,
	idWireTypeOf,
	type Spec,
	type UseCaseIds,
	useCaseIdsOf,
} from "@afora/codegen";
import { deriveViewOf } from "./derive-view";
import { encryptedViewOf } from "./encrypted-view";
import { localizedViewOf } from "./localized-view";
import {
	type MessagesView,
	messagesCallerOf,
	messagesViewOf,
} from "./messages-view";
import { payloadsViewOf } from "./payloads-view";
import { sequencesViewOf } from "./sequence-view";
import { type SiteView, siteViewOf } from "./site-view";
import {
	type LiveView,
	liveViewOf,
	type StreamView,
	streamsViewOf,
} from "./streams-view";

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** What a use case says of itself, whatever it was read from. */
interface AroundFacts {
	/** What takes its place in a formula, or runs around it, a line for each. */
	readonly around: readonly string[];
	/** What it lets through that the use case of the formula it replaces would not, or may. */
	readonly wider: readonly string[];
}

interface UseCaseFacts {
	readonly description?: string;
	/** `steps`, `code` (a hand-written execute) or `standard:<name>`. */
	readonly implementation: string;
	readonly route?: Json;
	readonly access?: Json;
	readonly idempotent?: true;
	readonly limits?: readonly unknown[];
	readonly live?: LiveView;
	/** The flags it reads. */
	readonly flags?: readonly unknown[];
	readonly input?: readonly string[];
	/** The keys of each part of an answer given in parts. */
	readonly parts?: readonly string[];
	readonly ids?: UseCaseIds;
	/** Hand-written, depends on no repository, use case or service, and on an environment. */
	readonly wrapsClient?: true;
}

/** The id strategies of an entity, as `entities.<Name>.id` names them. */
type IdStrategy = "uuid7" | "uuid" | "key" | "serial";

/** How the id of an entity is made, and its type on the wire. */
interface EntityIdView {
	readonly strategy: IdStrategy;
	readonly wire: IdWireType;
}

const STRATEGIES: readonly string[] = catalog().idStrategies.map(
	(strategy) => strategy.name,
);

/** The strategy `value` names; `uuid7`, the default, for anything else. */
function strategyOf(value: unknown): IdStrategy {
	return typeof value === "string" && STRATEGIES.includes(value)
		? (value as IdStrategy)
		: "uuid7";
}

/** The view of the id of an entity with the strategy `strategy`. */
function idViewOf(strategy: IdStrategy): EntityIdView {
	return { strategy, wire: idWireTypeOf({ id: strategy }) };
}

/** The declarations of a project the view is made of. */
interface ProjectFacts {
	readonly namedViews: Pick<
		ProjectView,
		"queues" | "jobs" | "schedules" | "flags" | "teams" | "notifications"
	>;
	readonly name?: string;
	readonly entities: Readonly<Record<string, Json>>;
	/** The views, as the spec writes them. */
	readonly views: Readonly<Record<string, unknown>>;
	readonly repositories: Readonly<Record<string, Json>>;
	readonly useCases: Readonly<Record<string, UseCaseFacts>>;
	/** Command name -> operation name -> use case name. */
	readonly commands: Readonly<Record<string, Readonly<Record<string, string>>>>;
	/** What is around the operations that are of a formula, by id: one use case may be wider in a command and not in another. */
	readonly around: Readonly<Record<string, AroundFacts>>;
	readonly subscriptions: readonly SubscriptionView[];
	readonly outputs: Readonly<
		Record<
			string,
			{
				readonly commands: readonly string[];
				/** The output has `access: { required: true }`. */
				readonly requiresAccess?: true;
				readonly stages: readonly {
					readonly kind: string;
					readonly name?: string;
					readonly options?: Json;
					/** The stage was given hooks in code (an authenticator, middlewares). */
					readonly hooks?: true;
				}[];
			}
		>
	>;
}

/** An operation that runs when an event is raised, as `subscriptions` declares it. */
interface SubscriptionView {
	readonly name: string;
	readonly on: string;
	readonly run: string;
	readonly input?: Json;
	readonly context?: Json;
	readonly queue?: string;
}

/** One operation as an output serves it. */
export interface RouteView {
	readonly operation: string;
	readonly useCase: string;
	readonly method: string;
	readonly path: string;
	readonly status: number;
	/** Where the method and path come from. */
	readonly routedBy: "sink" | "use case" | "default";
	/** `public`, `open` (nothing declared), `authenticated` or `scopes: a, b`, plus `owner`. */
	readonly access: string;
}

/**
 * Something that may be done with what the project has now, never an error:
 * `code` is stable, `path` is where in the project (as `SpecIssue.path`).
 */
interface AdviceView {
	readonly code:
		| "scans_allowed"
		| "update_not_versioned"
		| "use_case_wraps_client";
	readonly path: readonly string[];
	/** What to use instead, and the page of docs that says how. */
	readonly message: string;
}

/** A declaration with its settings as they are written, such as a job. */
interface NamedView {
	readonly name: string;
	readonly [setting: string]: unknown;
}

/** What `afora_project` gives: the project as a map. */
export interface ProjectView {
	readonly name?: string;
	readonly entities: readonly {
		readonly name: string;
		readonly fields: readonly string[];
		/** The numbers `create` assigns, by key, with the key each is counted by (`null` for none). */
		readonly sequences?: Readonly<Record<string, string | null>>;
		/** The keys with one value per language (`localizedOf`). */
		readonly localized?: readonly string[];
		/** How it is shown, as declared: for interfaces only. */
		readonly presentation?: Json;
		/** The keys stored encrypted, which are masked too, and those that may still be stored in clear. */
		readonly encrypted?: readonly string[];
		readonly acceptPlain?: readonly string[];
		/** The keys filled when a new entity leaves them out, with the key each is copied from (`null` for a function). */
		readonly derive?: Readonly<Record<string, string | null>>;
		/** The events that carry a payload in place of the entity: its blueprint by name, or its keys. */
		readonly payloads?: Readonly<Record<string, string | readonly string[]>>;
		readonly plugins: readonly string[];
		/** The formulas it lists, with the parts left out; their plugins are in `plugins` too. */
		readonly formulas?: readonly (string | Json)[];
		/** How its id is made (`entities.<Name>.id`), and its type on the wire. */
		readonly id: EntityIdView;
	}[];
	/** What responses show of an entity, a record or a blueprint; left out when it declares none. */
	readonly views?: readonly {
		readonly name: string;
		readonly of: string;
		readonly fields: readonly string[];
	}[];
	readonly repositories: readonly {
		readonly name: string;
		readonly entity?: string;
		readonly actions: readonly string[];
		/** What keeps its tenants apart: the key of the entity and the context key giving it. */
		readonly scope?: { readonly key: string; readonly context: string };
		/** Whether each of its writes leaves an entry in the audit log. */
		readonly audit?: true;
	}[];
	/** The queues of its jobs; left out when it declares none. */
	readonly queues?: readonly NamedView[];
	/** What runs later, and how; left out when it declares none. */
	readonly jobs?: readonly NamedView[];
	/** What enqueues its jobs by itself, and when; left out when it declares none. */
	readonly schedules?: readonly NamedView[];
	/** The flags, their default and whether a client may be told of them; left out when it declares none. */
	readonly flags?: readonly NamedView[];
	/** Who is in a tenant and with which role; left out when it declares none. */
	readonly teams?: readonly NamedView[];
	/** Its notices, with the names of the channels of each; left out when it declares none. */
	readonly notifications?: readonly NamedView[];
	readonly operations: readonly {
		readonly id: string;
		readonly command: string;
		readonly useCase: string;
		readonly implementation: string;
		readonly description?: string;
		readonly input?: readonly string[];
		/** For a use case that answers in parts: the keys of each one. */
		readonly parts?: readonly string[];
		/**
		 * The ids of its input and response by path (`item.id`, `items[].id`,
		 * `authorId`), each `"string"` or `"integer"`: the `id` of an entity
		 * given whole, and each key that holds an entity or an id. `truncated`
		 * says that there are more paths than are listed (1,000 per side).
		 */
		readonly ids: UseCaseIds;
		readonly route?: Json;
		readonly access?: Json;
		readonly idempotent?: true;
		readonly limits?: readonly unknown[];
		/** The flags it reads. */
		readonly flags?: readonly unknown[];
		/** For a use case of a formula: what replaces it or runs around it; what it lets through that the formula would not is in `notes`. */
		readonly around?: readonly string[];
		readonly live?: LiveView;
	}[];
	readonly outputs: readonly {
		readonly name: string;
		readonly sink?: string;
		readonly basePath?: string;
		readonly docs?: string;
		/** `auth.jwt`, `auth.apiKey` or both, when the sink options hold them; hooks are code, which this view cannot see into. */
		readonly authentication: string;
		/** The queue it reads and what each message runs; only with the `messages` sink, which has no routes. */
		readonly messages?: MessagesView;
		/** What a `sitemap` or `feed` sink serves and the listings it reads; it has no routes. */
		readonly site?: SiteView;
		/** The sitemap and the feeds an HTTP sink serves by the options `sitemap` and `feed`. */
		readonly documents?: readonly SiteView[];
		readonly streams?: readonly StreamView[];
		/** The sink was given hooks in code (an authenticator, middlewares): read from an application only. */
		readonly hooks?: true;
		readonly routes: readonly RouteView[];
	}[];
	/** The operations that run when an event is raised; left out when there are none. */
	readonly subscriptions?: readonly SubscriptionView[];
	/** What deserves a look: operations that are open, or closed for lack of an authenticator. */
	readonly notes: readonly string[];
	/** What the core has that the project does not use (see `AdviceView`); `[]` when nothing. */
	readonly advice: readonly AdviceView[];
}

/**
 * `text` with `-` between its words, in one pass: before a capital that
 * follows a small letter or a digit (`changePassword`, `v2Api`), and before
 * the last capital of a run when a small letter follows (`HTTPServer`).
 */
function wordsOf(text: string): string {
	let words = "";
	for (let index = 0; index < text.length; index++) {
		const char = text.charCodeAt(index);
		if (index > 0 && isCapital(char)) {
			const before = text.charCodeAt(index - 1);
			if (
				isSmall(before) ||
				isDigit(before) ||
				(isCapital(before) && isSmall(text.charCodeAt(index + 1)))
			) {
				words += "-";
			}
		}
		words += text[index];
	}
	return words;
}

const isCapital = (char: number) => char >= 65 && char <= 90;
const isSmall = (char: number) => char >= 97 && char <= 122;
const isDigit = (char: number) => char >= 48 && char <= 57;

/** `text` without the `-` at its start and end, in one pass. */
function trimDashes(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && text.charCodeAt(start) === 45) start++;
	while (end > start && text.charCodeAt(end - 1) === 45) end--;
	return text.slice(start, end);
}

/** What the `auth` of a sink reads the caller from: a token, an API key or either. */
const readersOf = (auth: unknown): string =>
	["jwt", "apiKey"]
		.filter((reader) => isObject(auth) && auth[reader] !== undefined)
		.map((reader) => `auth.${reader}`)
		.join(" or ") || "auth";

/** `changePassword` -> `change-password`, as the sinks do. */
export function kebab(text: string): string {
	return trimDashes(
		wordsOf(text)
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-"),
	);
}

/** Whether `accessText` says anyone may call, behind a flag or not. */
const isPublicText = (access: string): boolean =>
	access === "public" || access.startsWith("public; ");

function accessText(access: Json | undefined): string {
	if (!access) return "open";
	const flag = typeof access.flag === "string" ? [`flag: ${access.flag}`] : [];
	if (access.public === true) return ["public", ...flag].join("; ");
	const scopes = Array.isArray(access.scopes) ? access.scopes : [];
	const parts = [
		scopes.length > 0 ? `scopes: ${scopes.join(", ")}` : "authenticated",
	];
	if (isObject(access.tenant))
		parts.push(`tenant: ${String(access.tenant.context)}`);
	if (isObject(access.owner))
		parts.push(`owner: ${String(access.owner.input)}`);
	if (access.verified === true) parts.push("verified email");
	if (access.secondFactor === true) parts.push("second factor");
	return [...parts, ...flag].join("; ");
}

/** The backend of a queue, the same from a spec and from a description: one of the catalog with its options, or written by hand. */
function backendViewOf({ use, options, opaque }: Json): unknown {
	if (use === undefined || opaque === true) return "written by hand";
	const given = isObject(options) && Object.keys(options).length > 0;
	return { use, ...(given ? { options } : {}) };
}

/**
 * The `notifications` of a spec, or those the use cases of a description were
 * declared as: the names of their channels, never their templates.
 */
function notificationViewsOf(source: Json): NamedView[] {
	const view = (
		name: string,
		{ blueprint, channels, mutable }: Json,
		operation: unknown,
	): NamedView => ({
		name,
		...(typeof blueprint === "string" ? { blueprint } : {}),
		channels: Object.keys(isObject(channels) ? channels : {}).sort(),
		...(mutable === false ? { mutable } : {}),
		...(typeof operation === "string" ? { inbox: operation } : {}),
	});
	if (isObject(source.notifications)) {
		return Object.entries(source.notifications).map(([name, entry]) => {
			const declared = isObject(entry) ? entry : {};
			const inbox = isObject(declared.inbox) ? declared.inbox : {};
			return view(name, declared, inbox.operation);
		});
	}
	const jobs = isObject(source.jobs) ? source.jobs : {};
	return Object.values(
		isObject(source.useCases) ? source.useCases : {},
	).flatMap((useCase) => {
		if (!isObject(useCase) || !isObject(useCase.declared)) return [];
		const { kind, name, value } = useCase.declared;
		if (kind !== "notification" || !isObject(value) || value.role !== "send") {
			return [];
		}
		const input = isObject(useCase.input) ? useCase.input : {};
		const data = isObject(input.data) ? input.data : {};
		const inbox = jobs[`${name}Inbox`];
		return [
			view(
				String(name),
				{ ...value, blueprint: data.ref },
				isObject(inbox) ? inbox.run : undefined,
			),
		];
	});
}

/** The `queues`, `jobs`, `schedules`, `flags`, `teams` and `notifications` of a spec or a description, when there are any. */
function namedViewsOf(source: Json): ProjectFacts["namedViews"] {
	const views = (declared: unknown): NamedView[] =>
		Object.entries(isObject(declared) ? declared : {}).map(
			([name, settings]) => {
				// A description also says which application declares each.
				const { from: _, ...own } = isObject(settings) ? settings : {};
				return { name, ...own };
			},
		);
	const queues = views(source.queues).map(({ backend, ...queue }) =>
		isObject(backend)
			? { ...queue, name: queue.name, backend: backendViewOf(backend) }
			: { ...queue, name: queue.name },
	);
	const jobs = views(source.jobs);
	const schedules = views(source.schedules);
	// What its value is reads differently in a spec and in a description.
	const flags = views(source.flags).map(({ field: _, ...flag }) => flag);
	const teams = views(source.teams);
	const notifications = notificationViewsOf(source);
	return {
		...(notifications.length > 0 ? { notifications } : {}),
		...(flags.length > 0 ? { flags } : {}),
		...(queues.length > 0 ? { queues } : {}),
		...(jobs.length > 0 ? { jobs } : {}),
		...(schedules.length > 0 ? { schedules } : {}),
		...(teams.length > 0 ? { teams } : {}),
	};
}

/** The scope of a repository, when it declares a whole one. */
function scopeViewOf(
	scope: unknown,
): Pick<ProjectView["repositories"][number], "scope"> {
	return isObject(scope) &&
		typeof scope.key === "string" &&
		typeof scope.context === "string"
		? { scope: { key: scope.key, context: scope.context } }
		: {};
}

/** The `subscriptions` of a spec or of a description, without what says nothing. */
function subscriptionViewsOf(value: unknown): SubscriptionView[] {
	return Object.entries(isObject(value) ? value : {}).flatMap(
		([name, subscription]) => {
			if (!isObject(subscription)) return [];
			const { on, run, input, context, queue } = subscription;
			const filled = (key: string, mapping: unknown) =>
				isObject(mapping) && Object.keys(mapping).length > 0
					? { [key]: mapping }
					: {};
			return [
				{
					name,
					on: String(on),
					run: String(run),
					...filled("input", input),
					...filled("context", context),
					...(typeof queue === "string" && queue !== "default"
						? { queue }
						: {}),
				},
			];
		},
	);
}

/** The repository actions that list: they read many rows. */
const isListing = (action: string) =>
	action === "findMany" ||
	action === "findPage" ||
	action === "findCursor" ||
	action === "search" ||
	action.startsWith("findManyBy");

/**
 * Advice from what the project declares. Each rule reads only what both
 * `describe()` and `afora.json` give: the provider capabilities are not
 * among them, so `scans_allowed` is a repository that lists, keeps the
 * default `scans: "allow"` and declares no `indexes`.
 */
function adviceOf(facts: ProjectFacts): AdviceView[] {
	const advice: AdviceView[] = [];
	for (const [name, repository] of Object.entries(facts.repositories)) {
		const actions = Array.isArray(repository.actions)
			? (repository.actions as string[])
			: [];
		const scans = repository.scans ?? "allow";
		const indexed =
			isObject(repository.indexes) &&
			Object.keys(repository.indexes).length > 0;
		const listing = actions.filter(isListing);
		if (listing.length > 0 && scans === "allow" && !indexed) {
			advice.push({
				code: "scans_allowed",
				path: ["repositories", name],
				message: `The repository "${name}" has ${listing.join(", ")} and no declared indexes, with scans "allow": a provider without capabilities.indexes reads the whole table for each. Declare \`indexes\` for the queries it serves and set \`scans: "warn"\` or \`"reject"\`, on a provider that serves them (see docs/repositories.md#indexes).`,
			});
		}
		const entity =
			typeof repository.entity === "string"
				? facts.entities[repository.entity]
				: undefined;
		if (actions.includes("update") && entity && entity.versioned !== true) {
			advice.push({
				code: "update_not_versioned",
				path: ["repositories", name],
				message: `The repository "${name}" has update and its entity "${repository.entity}" is not versioned: two writers overwrite each other's changes. Use \`versioned: true\` on the entity, so an update with a stale version throws RepositoryConcurrencyConflict (see docs/entities.md#versioned-entities).`,
			});
		}
	}
	for (const [name, useCase] of Object.entries(facts.useCases)) {
		if (useCase.wrapsClient) {
			advice.push({
				code: "use_case_wraps_client",
				path: ["useCases", name],
				message: `The use case "${name}" is written by hand, depends on an environment and on no repository, use case or service: if it only wraps a client of something outside, make that a \`serviceOf\` and depend on it, so a test replaces it without a use case of its own (see docs/use-cases.md#services).`,
			});
		}
	}
	return advice;
}

/** The sinks whose operations have a method, a path and a status. */
export const HTTP_SINKS: readonly string[] = [
	"hono",
	"fastify",
	"express",
	"elysia",
	"openapi",
];

/** What the note on operations with no access at all says: `afora_spec_write` leaves it out when `served_without_access` covers them. */
export const NO_ACCESS_AT_ALL = "declare no access, so anyone may call them";

const definedOf = (value: Json): Json =>
	Object.fromEntries(
		Object.entries(value).filter(([, held]) => held !== undefined),
	);

/** The formulas of an entity, as `describe()` or a spec says them, in the form of a spec. */
function formulasViewOf(formulas: unknown): {
	formulas?: readonly (string | Json)[];
} {
	if (!Array.isArray(formulas) || formulas.length === 0) return {};
	return {
		formulas: formulas.map((entry) => {
			if (!isObject(entry)) return String(entry);
			const {
				name,
				version: _,
				options,
				use = name,
				replace,
				before,
				after,
				...rest
			} = entry;
			// What it adds to the operations is the formula's, not said by an entry.
			if (name !== undefined) delete rest.operations;
			const said = {
				use,
				...(isObject(options) ? options : {}),
				...rest,
				...(name === undefined
					? definedOf({ replace, before, after })
					: aroundInSpec({ replace, before, after } as never)),
			};
			return Object.keys(said).length === 1 ? String(use) : said;
		}),
	};
}

function viewOf(facts: ProjectFacts): ProjectView {
	const notes: string[] = [];
	const operations: ProjectView["operations"][number][] = [];
	for (const [command, entries] of Object.entries(facts.commands)) {
		for (const [name, useCase] of Object.entries(entries)) {
			const known = facts.useCases[useCase];
			const around = facts.around[`${command}.${name}`];
			operations.push({
				id: `${command}.${name}`,
				command,
				useCase,
				implementation: known?.implementation ?? "unknown",
				...(known?.description ? { description: known.description } : {}),
				...(known?.input ? { input: known.input } : {}),
				...(known?.parts ? { parts: known.parts } : {}),
				ids: known?.ids ?? { input: {}, response: {} },
				...(known?.route ? { route: known.route } : {}),
				...(known?.access ? { access: known.access } : {}),
				...(known?.flags ? { flags: known.flags } : {}),
				...(known?.idempotent ? { idempotent: true as const } : {}),
				...(known?.limits ? { limits: known.limits } : {}),
				...(around ? { around: around.around } : {}),
				...liveViewOf(known),
			});
			for (const detail of around?.wider ?? []) {
				notes.push(
					`Operation "${command}.${name}" replaces a use case of a formula and is wider than it: ${detail}. See that it is meant.`,
				);
			}
		}
	}
	const outputs = Object.entries(facts.outputs).map(([name, output]) => {
		const sink = output.stages.find((stage) => stage.kind === "sink");
		const options = sink?.options ?? {};
		const http = sink?.name !== undefined && HTTP_SINKS.includes(sink.name);
		const basePath =
			typeof options.basePath === "string" ? options.basePath : "";
		const overrides = isObject(options.route) ? options.route : {};
		const hasAuth = isObject(options.auth);
		const routes: RouteView[] = [];
		for (const operation of operations) {
			if (!output.commands.includes(operation.command)) continue;
			const chosen = isObject(overrides[operation.id])
				? (overrides[operation.id] as Json)
				: {};
			const declared = operation.route ?? {};
			const [, operationName] = operation.id.split(".") as [string, string];
			routes.push({
				operation: operation.id,
				useCase: operation.useCase,
				method: String(chosen.method ?? declared.method ?? "post"),
				path:
					basePath +
					String(
						chosen.path ??
							declared.path ??
							`/${kebab(operation.command)}/${kebab(operationName)}`,
					),
				status: Number(chosen.status ?? declared.status ?? 200),
				routedBy:
					chosen.method !== undefined || chosen.path !== undefined
						? "sink"
						: operation.route
							? "use case"
							: "default",
				access: accessText(operation.access),
			});
		}
		if (http || sink?.name === "mcpTools" || sink?.name === "websocket") {
			const guarded = routes.filter(
				(route) => route.access !== "open" && !isPublicText(route.access),
			);
			if (guarded.length > 0 && !hasAuth && sink?.name !== "openapi") {
				notes.push(
					sink?.hooks
						? `Output "${name}": ${guarded.length} operation(s) declare an access and its sink options have no "auth"; the stage is given hooks in code, which must hold an authenticator, or they answer 401.`
						: `Output "${name}": ${guarded.length} operation(s) declare an access and its sink options have no "auth". Unless the stage is given an authenticator in code (its hooks), they answer 401.`,
				);
			}
			// The operations a `select` removes are not served; one that picks by
			// tag cannot be read here, so nothing is said of what it may keep.
			const selects = output.stages.filter((stage) => stage.name === "select");
			const byTag = selects.some((stage) => stage.options?.tags !== undefined);
			const served = (id: string) =>
				selects.every((stage) => {
					const { operations, exclude } = stage.options ?? {};
					return (
						(!Array.isArray(operations) || operations.includes(id)) &&
						!(Array.isArray(exclude) && exclude.includes(id))
					);
				});
			const open = byTag
				? []
				: routes.filter(
						(route) => route.access === "open" && served(route.operation),
					);
			if (open.length > 0 && !output.requiresAccess) {
				const ids = open.map((route) => route.operation).join(", ");
				notes.push(
					guarded.length > 0
						? `Output "${name}": ${ids} declare no access beside operations that do; say { "public": true } where anyone may call.`
						: `Output "${name}": ${ids} ${NO_ACCESS_AT_ALL}; say { "public": true } where that is meant, or set access: { "required": true } on the output to refuse them.`,
				);
			}
		}
		const siteOf = (kind: "sitemap" | "feed", given: Json): SiteView => {
			const site = siteViewOf(kind, given);
			for (const from of site.from) {
				if (routes.some((r) => r.operation === from && r.access === "open")) {
					notes.push(
						`Output "${name}": ${from} declares no access, so the ${kind} shows it to anyone; say { "public": true } where that is meant.`,
					);
				}
			}
			return site;
		};
		if (sink?.name === "sitemap" || sink?.name === "feed") {
			const site = siteOf(sink.name, options);
			return {
				name,
				sink: sink.name,
				authentication: "none: it reads as a caller with no principal",
				site,
				routes: [],
			};
		}
		if (sink?.name === "messages") {
			return {
				name,
				sink: sink.name,
				authentication: messagesCallerOf(options),
				messages: messagesViewOf(options, sink.hooks === true),
				routes: [],
			};
		}
		const documents = http
			? (["sitemap", "feed"] as const).flatMap((kind) =>
					[options[kind]]
						.flat()
						.filter(isObject)
						.map((given) => siteOf(kind, given as Json)),
				)
			: [];
		return {
			name,
			...(sink?.name ? { sink: sink.name } : {}),
			...(documents.length > 0 ? { documents } : {}),
			...(basePath ? { basePath } : {}),
			...(isObject(options.docs) && typeof options.docs.path === "string"
				? { docs: options.docs.path }
				: {}),
			authentication: hasAuth
				? readersOf(options.auth)
				: sink?.hooks
					? "not in the sink options; the sink is given hooks in code, which may hold an authenticator"
					: "not in the sink options (an authenticator hook is code)",
			...(sink?.hooks ? { hooks: true as const } : {}),
			...streamsViewOf(output.stages),
			routes: http ? routes : routes.map((route) => ({ ...route })),
		};
	});
	const served = new Set(
		Object.values(facts.outputs).flatMap((output) => output.commands),
	);
	const unserved = Object.keys(facts.commands).filter(
		(command) => !served.has(command),
	);
	if (unserved.length > 0) {
		notes.push(
			`No output serves the command(s) ${unserved.join(", ")}: their operations run only in process.`,
		);
	}
	return {
		...(facts.name ? { name: facts.name } : {}),
		entities: Object.entries(facts.entities).map(([name, entity]) => ({
			name,
			fields: Object.keys(isObject(entity.fields) ? entity.fields : {}),
			...sequencesViewOf(entity.fields),
			...localizedViewOf(entity.fields),
			...encryptedViewOf(entity),
			...deriveViewOf(entity.derive),
			...payloadsViewOf(entity.events),
			plugins: (Array.isArray(entity.plugins) ? entity.plugins : []).map(
				(plugin) =>
					typeof plugin === "string"
						? plugin
						: String((plugin as Json).name ?? "plugin"),
			),
			...formulasViewOf(entity.formulas),
			...(isObject(entity.presentation)
				? { presentation: entity.presentation }
				: {}),
			id: idViewOf(strategyOf(entity.id)),
		})),
		...viewsOf(facts.views),
		repositories: Object.entries(facts.repositories).map(
			([name, repository]) => ({
				name,
				...(typeof repository.entity === "string"
					? { entity: repository.entity }
					: {}),
				actions: Array.isArray(repository.actions)
					? (repository.actions as string[])
					: [],
				...scopeViewOf(repository.scope),
				...(repository.audit === true ? { audit: true as const } : {}),
			}),
		),
		...facts.namedViews,
		operations,
		outputs,
		...(facts.subscriptions.length > 0
			? { subscriptions: facts.subscriptions }
			: {}),
		notes,
		advice: adviceOf(facts),
	};
}

/** `views` of the project: what each is of, and its keys. */
function viewsOf(declared: Json): Pick<ProjectView, "views"> {
	const views = Object.entries(declared).flatMap(([name, view]) =>
		isObject(view) && typeof view.of === "string"
			? [
					{
						name,
						of: view.of,
						fields: Object.keys(isObject(view.fields) ? view.fields : {}),
					},
				]
			: [],
	);
	return views.length > 0 ? { views } : {};
}

/** The view of the project an `afora.json` describes. */
export function projectViewOfSpec(
	spec: Spec,
	/**
	 * What the running application's `describe()` gives, to read the stages named by an
	 * import (`{ "import": "./stages.ts#api" }`): they are matched by the output name and
	 * their index in the pipe.
	 */
	description?: unknown,
): ProjectView {
	const source = spec as unknown as Json;
	const described = isObject(description) ? description : {};
	const describedOutputs = isObject(described.outputs)
		? (described.outputs as Json)
		: {};
	const collection = (key: string): Json =>
		isObject(source[key]) ? (source[key] as Json) : {};
	const useCases: Record<string, UseCaseFacts> = {};
	for (const [name, value] of Object.entries(collection("useCases"))) {
		if (!isObject(value)) continue;
		const implementation = isObject(value.implementation)
			? Array.isArray(value.implementation.steps)
				? "steps"
				: "code"
			: typeof value.generic === "string"
				? `standard:${value.generic}`
				: "unknown";
		const fields =
			isObject(value.input) && isObject(value.input.fields)
				? Object.keys(value.input.fields)
				: undefined;
		// Parts name a blueprint or declare it in place.
		const delta =
			typeof value.parts === "string"
				? collection("blueprints")[value.parts]
				: value.parts;
		const partFields =
			isObject(delta) && isObject(delta.fields)
				? Object.keys(delta.fields)
				: undefined;
		const dependencies = isObject(value.dependencies)
			? Object.values(value.dependencies)
			: [];
		const known = (key: string, dependency: unknown) =>
			typeof dependency === "string" && dependency in collection(key);
		useCases[name] = {
			implementation,
			...(implementation === "code" &&
			dependencies.length > 0 &&
			dependencies.some((dep) => known("environments", dep)) &&
			!dependencies.some(
				(dep) =>
					known("repositories", dep) ||
					known("useCases", dep) ||
					known("services", dep) ||
					(typeof dep === "string" && dep.startsWith("jobs.")),
			)
				? { wrapsClient: true as const }
				: {}),
			...(typeof value.description === "string"
				? { description: value.description }
				: {}),
			...(isObject(value.route) ? { route: value.route } : {}),
			...(isObject(value.access) ? { access: value.access } : {}),
			...(Array.isArray(value.flags) ? { flags: value.flags } : {}),
			...(value.idempotent === true ? { idempotent: true as const } : {}),
			...(Array.isArray(value.limits) ? { limits: value.limits } : {}),
			...liveViewOf(value),
			...(fields ? { input: fields } : {}),
			...(partFields ? { parts: partFields } : {}),
			ids: useCaseIdsOf(spec, name),
		};
	}
	const around: Record<string, AroundFacts> = {};
	for (const each of aroundUseCases(spec)) {
		const { command, operation, useCase, lines, wider, replaced } = each;
		around[`${command}.${operation}`] = { around: lines, wider };
		const known = useCases[useCase];
		if (replaced && known !== undefined) {
			useCases[useCase] = { ...known, implementation: "code" };
		}
	}
	const commands: Record<string, Record<string, string>> = {};
	for (const [name, value] of Object.entries(collection("commands"))) {
		const entries: Record<string, string> = {};
		if (isObject(value) && isObject(value.useCases)) {
			for (const [operation, useCase] of Object.entries(value.useCases)) {
				// An operation names a declared use case, or declares a standard one in place.
				if (typeof useCase === "string") entries[operation] = useCase;
				else if (isObject(useCase)) {
					const inline = `${name}.${operation}`;
					entries[operation] = inline;
					useCases[inline] = {
						implementation:
							typeof useCase.generic === "string"
								? `standard:${useCase.generic}`
								: "unknown",
						...(isObject(useCase.route) ? { route: useCase.route } : {}),
						...(isObject(useCase.access) ? { access: useCase.access } : {}),
						...(useCase.idempotent === true
							? { idempotent: true as const }
							: {}),
						...(Array.isArray(useCase.limits)
							? { limits: useCase.limits }
							: {}),
						...liveViewOf(useCase),
						ids: useCaseIdsOf(spec, useCase),
					};
				}
			}
		}
		commands[name] = entries;
	}
	const outputs: Record<string, ProjectFacts["outputs"][string]> = {};
	for (const [name, value] of Object.entries(collection("outputs"))) {
		if (!isObject(value)) continue;
		outputs[name] = {
			commands: Array.isArray(value.commands)
				? (value.commands as string[])
				: [],
			...(isObject(value.access) && value.access.required === true
				? { requiresAccess: true as const }
				: {}),
			stages: (Array.isArray(value.pipe) ? value.pipe : []).map(
				(stage, index) => {
					const entry = isObject(stage) ? stage : {};
					if (typeof entry.import === "string") {
						const output = describedOutputs[name];
						const pipe =
							isObject(output) && Array.isArray(output.pipe) ? output.pipe : [];
						const seen = pipe[index];
						if (isObject(seen) && typeof seen.kind === "string") {
							return {
								kind: seen.kind,
								...(typeof seen.name === "string" ? { name: seen.name } : {}),
								...(isObject(seen.options) ? { options: seen.options } : {}),
								...(seen.hooks === true ? { hooks: true as const } : {}),
							};
						}
					}
					const kind = typeof entry.sink === "string" ? "sink" : "transform";
					const stageName = entry.sink ?? entry.transform;
					return {
						kind: typeof entry.import === "string" ? "opaque" : kind,
						...(typeof stageName === "string" ? { name: stageName } : {}),
						...(isObject(entry.options) ? { options: entry.options } : {}),
					};
				},
			),
		};
	}
	return viewOf({
		...(typeof source.name === "string" ? { name: source.name } : {}),
		entities: collection("entities") as Record<string, Json>,
		views: collection("views"),
		repositories: collection("repositories") as Record<string, Json>,
		useCases,
		commands,
		around,
		subscriptions: subscriptionViewsOf(source.subscriptions),
		outputs,
		namedViews: namedViewsOf(source),
	});
}

/** The names of the properties that hold an id: Std `Id`, and the id of each strategy. */
const ID_PROPERTIES = new Set(["id", "uuid", "key", "serial"]);

/** The strategy of an entity of a description, from the property of its id. */
function describedStrategyOf(entity: Json): IdStrategy {
	const property = isObject(entity.id) ? entity.id.property : undefined;
	return property === "uuid" || property === "key" || property === "serial"
		? property
		: "uuid7";
}

/** The bounds `useCaseIdsOf` puts on one side (input or response) of a use case. */
const MAX_PATHS = 1_000;
const MAX_VISITS = 20_000;
const MAX_DEPTH = 64;

/**
 * The ids of the fields of a description, as `useCaseIdsOf` finds them in a
 * spec, within the same bounds: an entity is given whole, at any depth (its
 * `id` and the ids of its keys), and a property of an id (Std `Id`, or the id
 * of a strategy) is an id.
 */
function describedIdsOf(
	source: Json,
	fields: unknown,
): { readonly ids: Record<string, IdWireType>; readonly truncated: boolean } {
	const out: Record<string, IdWireType> = {};
	let paths = 0;
	let visits = 0;
	let full = false;
	let truncated = false;
	const cut = () => {
		full = true;
		truncated = true;
	};
	const add = (path: string, wire: IdWireType) => {
		if (!Object.hasOwn(out, path)) {
			if (paths >= MAX_PATHS) {
				cut();
				return;
			}
			paths += 1;
		}
		out[path] = wire;
	};
	const collection = (key: string): Json =>
		isObject(source[key]) ? (source[key] as Json) : {};
	const walk = (
		held: unknown,
		prefix: string,
		seen: ReadonlySet<string>,
	): void => {
		if (!isObject(held)) return;
		for (const [key, field] of Object.entries(held)) {
			if (full) return;
			visit(field, prefix === "" ? key : `${prefix}.${key}`, seen);
		}
	};
	const visit = (
		field: unknown,
		path: string,
		seen: ReadonlySet<string>,
	): void => {
		if (full || !isObject(field)) return;
		visits += 1;
		if (visits > MAX_VISITS) {
			cut();
			return;
		}
		if (field.kind === "list") {
			visit(field.item, `${path}[]`, seen);
		} else if (field.kind === "variant" && isObject(field.variants)) {
			for (const variant of Object.values(field.variants)) {
				visit(variant, path, seen);
			}
		} else if (field.kind === "property") {
			if (typeof field.name === "string" && ID_PROPERTIES.has(field.name)) {
				const schema = isObject(field.schema) ? field.schema : {};
				add(path, schema.type === "integer" ? "integer" : "string");
			}
		} else if (isObject(field.fields)) {
			walk(field.fields, path, seen);
		} else if (typeof field.ref === "string" && !seen.has(field.ref)) {
			const kind = field.kind;
			const named = collection(
				kind === "entity"
					? "entities"
					: kind === "record"
						? "records"
						: "blueprints",
			)[field.ref];
			if (!isObject(named)) return;
			if (seen.size >= MAX_DEPTH) {
				truncated = true;
				return;
			}
			if (kind === "entity") {
				add(`${path}.id`, idViewOf(describedStrategyOf(named)).wire);
			}
			walk(named.fields, path, new Set([...seen, field.ref]));
		}
	};
	walk(fields, "", new Set());
	return { ids: out, truncated };
}

/** The ids of a use case of a description, by path. */
function describedUseCaseIdsOf(source: Json, useCase: Json): UseCaseIds {
	const input = describedIdsOf(source, useCase.input);
	const response = describedIdsOf(
		source,
		isObject(useCase.responseList)
			? { "": useCase.responseList }
			: useCase.response,
	);
	return {
		input: input.ids,
		response: response.ids,
		...(input.truncated || response.truncated
			? { truncated: true as const }
			: {}),
	};
}

/** `replaces` of an operation of a description, as the view says it. */
function replacedViewOf(replaces: unknown): AroundFacts | undefined {
	if (!isObject(replaces)) return undefined;
	const { part, differs, wider } = replaces;
	const other = Array.isArray(differs) ? differs.join(", ") : "";
	return {
		around: [
			`replaces "${String(part)}"${other === "" ? "" : `, with another ${other}`}`,
		],
		wider: Array.isArray(wider) ? wider.map(String) : [],
	};
}

/** The view of a running application, from what its `describe()` gives. */
export function projectViewOfDescription(description: unknown): ProjectView {
	const source = isObject(description) ? description : {};
	const collection = (key: string): Json =>
		isObject(source[key]) ? (source[key] as Json) : {};
	const useCases: Record<string, UseCaseFacts> = {};
	for (const [name, value] of Object.entries(collection("useCases"))) {
		if (!isObject(value)) continue;
		const generic = isObject(value.generic)
			? value.generic.name
			: isObject(value.probe)
				? value.probe.kind
				: undefined;
		const kind = isObject(value.implementation)
			? value.implementation.kind
			: undefined;
		const kinds = isObject(value.dependencies)
			? Object.values(value.dependencies).map((dependency) =>
					isObject(dependency) ? dependency.kind : undefined,
				)
			: [];
		useCases[name] = {
			implementation:
				typeof generic === "string"
					? `standard:${generic}`
					: kind === "steps"
						? "steps"
						: "code",
			...(kind === "opaque" &&
			typeof generic !== "string" &&
			kinds.includes("environment") &&
			!kinds.some((each) =>
				["repository", "use-case", "service", "job"].includes(String(each)),
			)
				? { wrapsClient: true as const }
				: {}),
			...(typeof value.description === "string"
				? { description: value.description }
				: {}),
			...(isObject(value.route) ? { route: value.route } : {}),
			...(isObject(value.access) ? { access: value.access } : {}),
			...(Array.isArray(value.flags) ? { flags: value.flags } : {}),
			...(value.idempotent === true ? { idempotent: true as const } : {}),
			...(Array.isArray(value.limits) ? { limits: value.limits } : {}),
			...liveViewOf(value),
			...(isObject(value.input) ? { input: Object.keys(value.input) } : {}),
			...(isObject(value.parts) ? { parts: Object.keys(value.parts) } : {}),
			ids: describedUseCaseIdsOf(source, value),
		};
	}
	const commands: Record<string, Record<string, string>> = {};
	const around: Record<string, AroundFacts> = {};
	for (const [name, value] of Object.entries(collection("commands"))) {
		const entries: Record<string, string> = {};
		if (isObject(value) && isObject(value.operations)) {
			for (const [operation, target] of Object.entries(value.operations)) {
				if (isObject(target) && typeof target.ref === "string") {
					entries[operation] = target.ref;
					const useCase = collection("useCases")[target.ref];
					const view = replacedViewOf(
						(isObject(value.resources) ? Object.values(value.resources) : [])
							.map((each) =>
								isObject(each) && isObject(each.replaces)
									? each.replaces[operation]
									: undefined,
							)
							.find(isObject) ??
							(isObject(useCase) ? useCase.replaces : undefined),
					);
					if (view !== undefined) around[`${name}.${operation}`] = view;
				}
			}
		}
		commands[name] = entries;
	}
	const outputs: Record<string, ProjectFacts["outputs"][string]> = {};
	for (const [name, value] of Object.entries(collection("outputs"))) {
		if (!isObject(value)) continue;
		outputs[name] = {
			commands: Array.isArray(value.commands)
				? (value.commands as string[])
				: [],
			...(isObject(value.access) && value.access.required === true
				? { requiresAccess: true as const }
				: {}),
			stages: (Array.isArray(value.pipe) ? value.pipe : []).map((stage) => {
				const entry = isObject(stage) ? stage : {};
				return {
					kind: String(entry.kind ?? "opaque"),
					...(typeof entry.name === "string" ? { name: entry.name } : {}),
					...(isObject(entry.options) ? { options: entry.options } : {}),
					...(entry.hooks === true ? { hooks: true as const } : {}),
				};
			}),
		};
	}
	const entities: Record<string, Json> = {};
	for (const [name, value] of Object.entries(collection("entities"))) {
		if (!isObject(value)) continue;
		entities[name] = {
			fields: value.fields,
			plugins: value.plugins,
			formulas: value.formulas,
			id: describedStrategyOf(value),
			versioned: value.versioned,
			encrypted: value.encrypted,
			acceptPlain: value.acceptPlain,
			presentation: value.presentation,
			derive: value.derive,
			events: value.events,
		};
	}
	const repositories: Record<string, Json> = {};
	for (const [name, value] of Object.entries(collection("repositories"))) {
		if (!isObject(value)) continue;
		repositories[name] = {
			entity: value.entity,
			actions: value.actions,
			scans: value.scans,
			...(value.text === undefined ? {} : { text: value.text }),
			indexes: value.indexes,
			scope: value.scope,
			audit: value.audit,
		};
	}
	return viewOf({
		...(typeof source.name === "string" ? { name: source.name } : {}),
		entities,
		views: Object.fromEntries(
			Object.entries(collection("blueprints")).flatMap(([name, value]) =>
				isObject(value) && isObject(value.view) ? [[name, value.view]] : [],
			),
		),
		repositories,
		useCases,
		commands,
		around,
		subscriptions: subscriptionViewsOf(source.subscriptions),
		outputs,
		namedViews: namedViewsOf(source),
	});
}

/** A value as text that does not depend on the order of its keys, nor on the case of a method. */
function canonical(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	if (isObject(value)) {
		return `{${Object.keys(value)
			.sort()
			.map((key) => {
				const item = value[key];
				return `${JSON.stringify(key)}:${
					key === "method" && typeof item === "string"
						? JSON.stringify(item.toLowerCase())
						: canonical(item)
				}`;
			})
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "undefined";
}

const shown = (value: unknown): string =>
	value === undefined ? "none" : JSON.stringify(value);

/**
 * Where the application and its `afora.json` say different things, one line
 * each; empty when they agree. Compared: which entities, repositories (and
 * their actions and scope), queues, jobs and schedules, operations and outputs exist, how each operation is
 * implemented, the route and the access it declares, the route each
 * output serves it at, the subscriptions and the id strategy of each entity. Fields are not compared: a plugin adds keys the spec
 * does not list. What a spec inherits with `extends` is in the application
 * only, so with `inherits` those are not reported as missing from the file;
 * neither are the names in `generated`, which the file says another way.
 */
export function projectDifferences(
	application: ProjectView,
	file: ProjectView,
	inherits = false,
	generated: readonly string[] = [],
): string[] {
	const differences: string[] = [];
	const names = <Item extends { readonly name: string }>(
		kind: string,
		inApp: readonly Item[],
		inFile: readonly Item[],
	): Item[][] => {
		const fileNames = new Map(inFile.map((item) => [item.name, item]));
		const appNames = new Set(inApp.map((item) => item.name));
		const both: Item[][] = [];
		for (const item of inApp) {
			const other = fileNames.get(item.name);
			if (other) both.push([item, other]);
			else if (!inherits && !generated.includes(item.name)) {
				differences.push(
					`The ${kind} "${item.name}" is in the application and not in afora.json.`,
				);
			}
		}
		for (const item of inFile) {
			if (!appNames.has(item.name)) {
				differences.push(
					`The ${kind} "${item.name}" is in afora.json and not in the application.`,
				);
			}
		}
		return both;
	};
	for (const [inApp, inFile] of names(
		"entity",
		application.entities,
		file.entities,
	)) {
		if (!inApp || !inFile) continue;
		if (canonical(inApp.derive) !== canonical(inFile.derive)) {
			differences.push(
				`The entity "${inApp.name}" derives ${shown(inApp.derive)} in the application and ${shown(inFile.derive)} in afora.json.`,
			);
		}
		if (canonical(inApp.payloads) !== canonical(inFile.payloads)) {
			differences.push(
				`The events of the entity "${inApp.name}" have the payloads ${shown(inApp.payloads)} in the application and ${shown(inFile.payloads)} in afora.json.`,
			);
		}
		if (inApp.id.strategy !== inFile.id.strategy) {
			differences.push(
				`The entity "${inApp.name}" makes its id with ${inApp.id.strategy} (${inApp.id.wire} on the wire) in the application and with ${inFile.id.strategy} (${inFile.id.wire}) in afora.json.`,
			);
		}
	}
	for (const [inApp, inFile] of names(
		"repository",
		application.repositories,
		file.repositories,
	)) {
		const a = [...(inApp?.actions ?? [])].sort().join(", ");
		const b = [...(inFile?.actions ?? [])].sort().join(", ");
		if (a !== b) {
			differences.push(
				`The repository "${inApp?.name}" has the actions [${a}] in the application and [${b}] in afora.json.`,
			);
		}
		if (canonical(inApp?.scope) !== canonical(inFile?.scope)) {
			differences.push(
				`The repository "${inApp?.name}" has the scope ${shown(inApp?.scope)} in the application and ${shown(inFile?.scope)} in afora.json.`,
			);
		}
		if (inApp?.audit !== inFile?.audit) {
			differences.push(
				`The repository "${inApp?.name}" is audited only in ${inApp?.audit ? "the application" : "afora.json"}.`,
			);
		}
	}
	// The jobs of a notification are made by the package: a file says them as it.
	const made = (file.notifications ?? []).flatMap(({ name }) => [
		`${name}Delivery`,
		`${name}Inbox`,
	]);
	for (const [kind, key] of [
		["notification", "notifications"],
		["queue", "queues"],
		["job", "jobs"],
		["schedule", "schedules"],
		["flag", "flags"],
		["team", "teams"],
		["subscription", "subscriptions"],
	] as const) {
		for (const [inApp, inFile] of names<{ readonly name: string }>(
			kind,
			(application[key] ?? []).filter(
				(item) => key !== "jobs" || !made.includes(item.name),
			),
			file[key] ?? [],
		)) {
			if (canonical(inApp) === canonical(inFile)) continue;
			differences.push(
				`The ${kind} "${inApp?.name}" is ${shown(inApp)} in the application and ${shown(inFile)} in afora.json.`,
			);
		}
	}
	const operations = (view: ProjectView) =>
		view.operations.map((operation) => ({ ...operation, name: operation.id }));
	for (const [inApp, inFile] of names(
		"operation",
		operations(application),
		operations(file),
	)) {
		if (!inApp || !inFile) continue;
		for (const key of [
			"implementation",
			"route",
			"access",
			"idempotent",
			"limits",
			"live",
			"flags",
		] as const) {
			// Topics an application derives are not in its file.
			if (key === "live" && inApp.live?.derived) continue;
			if (canonical(inApp[key]) !== canonical(inFile[key])) {
				differences.push(
					`The ${key} of "${inApp.id}" is ${shown(inApp[key])} in the application and ${shown(inFile[key])} in afora.json.`,
				);
			}
		}
	}
	for (const [inApp, inFile] of names(
		"output",
		application.outputs,
		file.outputs,
	)) {
		if (!inApp || !inFile) continue;
		const served = new Map(
			inFile.routes.map((route) => [route.operation, route]),
		);
		for (const route of inApp.routes) {
			const other = served.get(route.operation);
			if (!other) continue; // reported as an operation, or as inherited
			const a = `${route.method.toUpperCase()} ${route.path} (${route.status})`;
			const b = `${other.method.toUpperCase()} ${other.path} (${other.status})`;
			if (a !== b) {
				differences.push(
					`The output "${inApp.name}" serves "${route.operation}" at ${a} in the application and at ${b} in afora.json.`,
				);
			}
		}
	}
	return differences;
}
