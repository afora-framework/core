/** The top-level `notifications`, `notificationChannels` and `recipients`. */
import type { ApplicationDescription } from "@afora/core/adapters";
import { flagOf } from "./graph";
import { sensitivePathIn } from "./jobs";
import type { Field } from "./model";
import { checkImport } from "./provider";
import { type Decl, issue, type Scope } from "./scope";
import { isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import { insideOf } from "./views";

type Json = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];

/** The fields of each channel, and whether each is required: as the package takes them. */
const FIELDS: Readonly<Record<string, Readonly<Record<string, boolean>>>> = {
	mail: { subject: true, text: true, html: false },
	inApp: { title: true, text: true, link: false },
	push: { title: true, body: true, link: false },
	sms: { text: true },
};

const ENTRY_KEYS = [
	"blueprint",
	"channels",
	"mutable",
	"defaults",
	"preferences",
	"inbox",
	"tenant",
];

const NAME = /^[a-z][A-Za-z0-9]*$/;
const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PLACEHOLDER = /\{\{\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\}\}/g;

/** The exports of the generated `notifications.ts` for the notification `name`. */
export function notificationNamesOf(name: string) {
	const title = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
	return {
		notification: `${title}Notification`,
		notifier: `${title}Notifier`,
		send: `Notify${title}`,
		deliver: `Deliver${title}`,
		box: `Box${title}`,
	};
}

/**
 * The context key that says the tenant of a notification, as the package
 * reads it: the option, or the scope of its preferences or of its box.
 */
function tenantContextOf(entry: Json, spec: Json): string | undefined {
	if (typeof entry.tenant === "string") return entry.tenant;
	const repositories = isObject(spec.repositories) ? spec.repositories : {};
	const scopedBy = (name: unknown) => {
		const repository = repositories[name as string];
		const scope = isObject(repository) ? repository.scope : undefined;
		return isObject(scope) && typeof scope.context === "string"
			? scope.context
			: undefined;
	};
	return (
		scopedBy(entry.preferences) ??
		(isObject(entry.inbox) ? scopedBy(entry.inbox.repository) : undefined)
	);
}

/**
 * The use cases `notifications` gives that a spec names: `Notify<Name>` as a
 * dependency, and `Box<Name>` in a command.
 */
export function notificationDeclarations(spec: Json): Decl[] {
	const { notifications } = spec;
	if (!isObject(notifications)) return [];
	return Object.entries(notifications).flatMap(([name, entry]) => {
		if (!NAME.test(name) || !isObject(entry)) return [];
		const names = notificationNamesOf(name);
		const made = (
			declared: string,
			input: Json,
			response: Json,
			contextKey?: string,
		): Decl => ({
			...(contextKey === undefined ? {} : { contextKey }),
			kind: "useCase",
			name: declared,
			spec: {
				input: { fields: input },
				response: { fields: response },
				// Made by the package: what a command or a use case runs.
				implementation: { import: `./notifications#${declared}` },
			},
			origin: '"notifications"',
			via: declared,
			builtIn: "generated",
			file: "notifications.ts",
		});
		return [
			made(
				names.send,
				{ to: "json", data: entry.blueprint, key: "string?" },
				{ queued: "integer", skipped: "integer" },
				tenantContextOf(entry, spec),
			),
			...(isObject(entry.inbox)
				? [made(names.box, { receiver: "string", data: "json" }, {})]
				: []),
		];
	});
}

/** The formulas the entity of the repository `name` of this spec lists. */
function formulasOf(name: unknown, scope: Scope): string[] | undefined {
	const repository = scope.decls.get(name as string);
	if (repository?.kind !== "repository" || repository.via !== undefined) {
		return undefined;
	}
	const entity = scope.decls.get(repository.spec.entity as string);
	const entries = entity?.spec.formulas;
	return Array.isArray(entries)
		? entries.map((entry) =>
				isObject(entry) ? String(entry.use) : String(entry),
			)
		: [];
}

/** Why `path` of a template cannot be read from the blueprint `name`. */
function pathProblemOf(
	name: string,
	path: readonly string[],
	scope: Scope,
): string | undefined {
	let field: Field = { kind: "type", type: name, optional: false } as Field;
	for (const [index, key] of path.entries()) {
		if (field.kind === "variant") {
			// Which variant is read is only known with the data.
			return sensitivePathIn({ at: field }, scope) === undefined
				? undefined
				: "names something in a variant that holds a sensitive value";
		}
		if ("list" in field && field.list) return "goes into a list";
		const inside = insideOf(field, scope);
		const next =
			inside && Object.hasOwn(inside.fields, key)
				? inside.fields[key]
				: undefined;
		if (next === undefined) {
			return `names no key "${path.slice(0, index + 1).join(".")}"`;
		}
		if (inside?.sensitive.has(key) || flagOf(next, "sensitive", scope)) {
			return "names a sensitive key";
		}
		field = next;
	}
	return ("list" in field && field.list) || insideOf(field, scope) !== undefined
		? "names no one value"
		: undefined;
}

interface Checking {
	readonly scope: Scope;
	readonly spec: Json;
	readonly issues: SpecIssue[];
	fail(path: Path, message: string, code?: string): void;
}

function checkKeysOf(
	value: Json,
	allowed: readonly string[],
	path: Path,
	checking: Checking,
): void {
	for (const key of Object.keys(value)) {
		if (allowed.includes(key)) continue;
		checking.issues.push(
			issue(
				[...path, key],
				"unknown_key",
				`"${key}" is not valid here. Valid keys: ${allowed.join(", ")}.`,
				{ name: key, among: allowed },
			),
		);
	}
}

/** The repository `name`, of an entity with `formula`. */
function checkRepositoryOf(
	name: unknown,
	formula: string,
	path: Path,
	checking: Checking,
): void {
	const formulas = formulasOf(name, checking.scope);
	if (formulas === undefined) {
		checking.fail(path, `Name a repository of this spec.`);
	} else if (!formulas.includes(formula)) {
		checking.fail(
			path,
			`The entity of "${String(name)}" needs the formula "${formula}".`,
		);
	}
}

function checkTemplates(entry: Json, path: Path, checking: Checking): string[] {
	const { channels, blueprint } = entry;
	const decl = checking.scope.decls.get(blueprint as string);
	const known = decl?.kind === "blueprint";
	if (!known) {
		checking.fail(
			[...path, "blueprint"],
			'"blueprint" is the name of a declared blueprint.',
		);
	}
	if (!isObject(channels) || Object.keys(channels).length === 0) {
		checking.fail(
			[...path, "channels"],
			'"channels" has one channel at least: mail, inApp, push or sms.',
		);
		return [];
	}
	checkKeysOf(channels, Object.keys(FIELDS), [...path, "channels"], checking);
	for (const [channel, templates] of Object.entries(channels)) {
		const fields = FIELDS[channel];
		const at = [...path, "channels", channel];
		if (!fields) continue;
		if (!isObject(templates)) {
			checking.fail(at, "A channel is an object of strings.");
			continue;
		}
		checkKeysOf(templates, Object.keys(fields), at, checking);
		for (const [field, required] of Object.entries(fields)) {
			const template = templates[field];
			if (template === undefined) {
				if (required) checking.fail(at, `"${field}" is missing.`);
				continue;
			}
			const here = [...at, field];
			if (typeof template !== "string") {
				checking.fail(here, "A template is a string with {{key.path}}.");
				continue;
			}
			if (/\{\{|\}\}/.test(template.replace(PLACEHOLDER, ""))) {
				checking.fail(here, "A {{ }} holds the path of a key, nothing else.");
			}
			if (!known) continue;
			for (const [, written] of template.matchAll(PLACEHOLDER)) {
				const problem = pathProblemOf(
					blueprint as string,
					(written as string).split("."),
					checking.scope,
				);
				if (problem !== undefined) {
					checking.fail(here, `{{${written}}} ${problem}.`);
				}
			}
		}
	}
	return Object.keys(channels).filter((channel) =>
		Object.hasOwn(FIELDS, channel),
	);
}

function checkInbox(
	name: string,
	entry: Json,
	channels: readonly string[],
	path: Path,
	checking: Checking,
): void {
	const { inbox } = entry;
	const at = [...path, "inbox"];
	if (!channels.includes("inApp")) {
		if (inbox !== undefined) checking.fail(at, "Only inApp has a box.");
		return;
	}
	if (!isObject(inbox)) {
		checking.fail(
			at,
			'inApp needs "inbox": { "repository", "operation": "Command.op" }.',
		);
		return;
	}
	checkKeysOf(inbox, ["repository", "operation"], at, checking);
	checkRepositoryOf(inbox.repository, "inbox", [...at, "repository"], checking);
	const box = notificationNamesOf(name).box;
	const [command, op, ...rest] = String(inbox.operation ?? "").split(".");
	const decl = checking.scope.decls.get(command as string);
	const operations = decl?.kind === "command" ? decl.spec.useCases : undefined;
	if (
		rest.length > 0 ||
		!isObject(operations) ||
		operations[op as string] !== box
	) {
		checking.fail(
			[...at, "operation"],
			`Name the operation of a command that holds "${box}": { "Desk": { "useCases": { "${name}": "${box}" } } }, then "Desk.${name}".`,
		);
	}
}

function checkVariable(value: unknown, path: Path, checking: Checking): void {
	if (
		isObject(value) &&
		Object.keys(value).length === 1 &&
		typeof value.env === "string" &&
		VARIABLE.test(value.env)
	) {
		return;
	}
	checking.fail(
		path,
		'A key is never written here: give { "env": "VARIABLE" }.',
		"literal_secret",
	);
}

function checkService(value: unknown, path: Path, checking: Checking): void {
	const { services } = checking.spec;
	if (
		typeof value !== "string" ||
		!isObject(services) ||
		!Object.hasOwn(services, value)
	) {
		checking.fail(path, 'Name a service of "services" of this spec.');
	}
}

function checkChannels(checking: Checking): void {
	const channels = checking.spec.notificationChannels;
	if (channels === undefined) return;
	const path = ["notificationChannels"];
	if (!isObject(channels)) {
		checking.fail(path, "An object by channel: mail, push, sms.");
		return;
	}
	checkKeysOf(channels, ["mail", "push", "sms"], path, checking);
	for (const [channel, settings] of Object.entries(channels)) {
		const at = [...path, channel];
		if (!isObject(settings)) {
			checking.fail(at, "An object.");
			continue;
		}
		if (channel === "mail" || channel === "sms") {
			checkKeysOf(
				settings,
				channel === "mail" ? ["service", "from"] : ["service"],
				at,
				checking,
			);
			checkService(settings.service, [...at, "service"], checking);
			continue;
		}
		if (channel !== "push") continue;
		checkKeysOf(settings, ["vapid", "subscriptions", "hosts"], at, checking);
		checkRepositoryOf(
			settings.subscriptions,
			"pushSubscriptions",
			[...at, "subscriptions"],
			checking,
		);
		const { vapid } = settings;
		if (!isObject(vapid)) {
			checking.fail(
				[...at, "vapid"],
				'"vapid" is { "publicKey": { "env" }, "privateKey": { "env" }, "subject" }.',
			);
			continue;
		}
		checkKeysOf(
			vapid,
			["publicKey", "privateKey", "subject"],
			[...at, "vapid"],
			checking,
		);
		checkVariable(vapid.publicKey, [...at, "vapid", "publicKey"], checking);
		checkVariable(vapid.privateKey, [...at, "vapid", "privateKey"], checking);
		if (!/^(mailto:|https:\/\/)./.test(String(vapid.subject))) {
			checking.fail([...at, "vapid", "subject"], "A mailto: or an https: URL.");
		}
	}
}

/** Checks `notifications`, `notificationChannels` and `recipients`. */
export function checkNotifications(
	spec: Json,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const checking: Checking = {
		scope,
		spec,
		issues,
		fail: (path, message, code = "invalid_notification") => {
			issues.push(issue(path, code, message));
		},
	};
	const { notifications, recipients } = spec;
	if (recipients !== undefined) {
		if (!isObject(recipients)) {
			checking.fail(["recipients"], '"recipients" is { "import" }.');
		} else checkImport(recipients, ["recipients"], issues);
	}
	checkChannels(checking);
	if (notifications === undefined) return;
	if (!isObject(notifications)) {
		checking.fail(["notifications"], "Notifications by name.");
		return;
	}
	if (spec.delivery === undefined) {
		checking.fail(["notifications"], 'Notifications need "delivery".');
	}
	for (const service of ["notificationChannels", "recipients"]) {
		if (isObject(spec.services) && Object.hasOwn(spec.services, service)) {
			checking.fail(
				["services", service],
				`"${service}" is a top-level key when the spec has notifications.`,
			);
		}
	}
	const channelsGiven = isObject(spec.notificationChannels)
		? spec.notificationChannels
		: {};
	let outside = false;
	for (const [name, entry] of Object.entries(notifications)) {
		const path = ["notifications", name];
		if (!NAME.test(name)) {
			checking.fail(path, "A notification is named in camelCase.");
			continue;
		}
		if (!isObject(entry)) {
			checking.fail(path, "A notification is an object.");
			continue;
		}
		checkKeysOf(entry, ENTRY_KEYS, path, checking);
		const names = notificationNamesOf(name);
		for (const taken of Object.values(names)) {
			const decl = scope.decls.get(taken);
			if (decl !== undefined && decl.builtIn === undefined) {
				checking.fail(
					path,
					`"${name}" generates "${taken}", which is already declared.`,
					"name_collision",
				);
			}
		}
		for (const job of [`${name}Delivery`, `${name}Inbox`]) {
			if (scope.jobs.has(job)) {
				checking.fail(path, `The job "${job}" is its own: rename yours.`);
			}
		}
		const channels = checkTemplates(entry, path, checking);
		for (const channel of channels) {
			if (channel === "inApp") continue;
			outside = true;
			if (!Object.hasOwn(channelsGiven, channel)) {
				checking.fail(
					[...path, "channels", channel],
					`No service delivers "${channel}": give "notificationChannels.${channel}".`,
				);
			}
		}
		const { mutable, defaults, preferences, tenant } = entry;
		if (mutable !== undefined && typeof mutable !== "boolean") {
			checking.fail([...path, "mutable"], "A boolean.");
		}
		if (
			defaults !== undefined &&
			(!isObject(defaults) ||
				Object.entries(defaults).some(
					([channel, on]) =>
						!channels.includes(channel) || typeof on !== "boolean",
				))
		) {
			checking.fail(
				[...path, "defaults"],
				"true or false for channels of this notification.",
			);
		}
		if (preferences !== undefined) {
			checkRepositoryOf(
				preferences,
				"notificationPreferences",
				[...path, "preferences"],
				checking,
			);
		}
		if (tenant !== undefined && typeof tenant !== "string") {
			checking.fail([...path, "tenant"], "The name of a context key.");
		}
		checkInbox(name, entry, channels, path, checking);
	}
	checkAllowlists(notifications, checking);
	if (outside && recipients === undefined) {
		checking.fail(
			["recipients"],
			'Give "recipients": { "import" }, the service that says where a receiver is reached.',
		);
	}
}

/**
 * Holds the list of the formula `notificationPreferences` to the notifications
 * that read it: each name is one of them, and each that can be turned off is
 * listed.
 */
function checkAllowlists(notifications: Json, checking: Checking): void {
	const { scope } = checking;
	const readers = new Map<string, Map<string, boolean>>();
	for (const [name, entry] of Object.entries(notifications)) {
		if (!isObject(entry) || typeof entry.preferences !== "string") continue;
		const repository = scope.decls.get(entry.preferences);
		if (repository?.kind !== "repository") continue;
		const entity = repository.spec.entity as string;
		const read = readers.get(entity) ?? new Map<string, boolean>();
		readers.set(entity, read.set(name, entry.mutable !== false));
	}
	for (const [entity, read] of readers) {
		const entries = scope.decls.get(entity)?.spec.formulas;
		const listed = (Array.isArray(entries) ? entries : []).find(
			(one) => isObject(one) && one.use === "notificationPreferences",
		) as { readonly notifications?: unknown } | undefined;
		if (!Array.isArray(listed?.notifications)) continue;
		const path = ["entities", entity, "formulas"];
		for (const name of listed.notifications) {
			if (!read.has(name)) {
				checking.fail(
					path,
					`No notification "${name}" reads these preferences.`,
				);
			}
		}
		for (const [name, mutable] of read) {
			if (mutable && !listed.notifications.includes(name)) {
				checking.fail(
					path,
					`The preferences of "${entity}" do not list "${name}": add it, or the receiver cannot turn it off.`,
				);
			}
		}
	}
}

/** The three keys in their canonical form: notifications by name. */
export function canonicalNotifications(spec: Json): Json {
	const { notifications, notificationChannels, recipients } = spec;
	return {
		...(isObject(notifications) && Object.keys(notifications).length > 0
			? {
					notifications: Object.fromEntries(
						Object.keys(notifications)
							.sort()
							.map((name) => {
								const { mutable, defaults, ...entry } = notifications[
									name
								] as Json;
								return [
									name,
									structuredClone({
										...entry,
										...(mutable === false ? { mutable } : {}),
										...(isObject(defaults) && Object.keys(defaults).length > 0
											? { defaults }
											: {}),
									}),
								];
							}),
					),
				}
			: {}),
		...(notificationChannels === undefined
			? {}
			: { notificationChannels: structuredClone(notificationChannels) }),
		...(recipients === undefined
			? {}
			: { recipients: structuredClone(recipients) }),
	};
}

type UseCaseDescription = ApplicationDescription["useCases"][string];

/** What `extractSpec` writes back as the three keys, and leaves out of the rest. */
export interface DescribedNotifications {
	readonly notifications: Readonly<Record<string, Json>>;
	readonly useCases: ReadonlySet<string>;
	readonly jobs: ReadonlySet<string>;
}

/**
 * The notifications of `description` that a spec can write: its own, declared
 * by `notifierOf` with string templates over a registered blueprint.
 * Any other use case of the package is read as one written by hand.
 */
export function describedNotifications(
	description: ApplicationDescription,
): DescribedNotifications {
	const found = new Map<string, Record<string, [string, UseCaseDescription]>>();
	for (const [key, useCase] of Object.entries(description.useCases)) {
		const { declared } = useCase;
		if (
			declared?.kind !== "notification" ||
			useCase.from !== description.name
		) {
			continue;
		}
		const { role } = declared.value as { readonly role: string };
		found.set(declared.name, {
			...found.get(declared.name),
			[role]: [key, useCase],
		});
	}
	const notifications: Record<string, Json> = {};
	const useCases = new Set<string>();
	const jobs = new Set<string>();
	for (const [name, { send, deliver, box }] of found) {
		if (send === undefined || deliver === undefined) continue;
		const [, sending] = send;
		const data = sending.input.data as { readonly ref?: string } | undefined;
		const value = sending.declared?.value as {
			readonly channels: Json;
			readonly mutable: boolean;
			readonly defaults: Json;
			readonly tenant?: string;
		};
		const inboxJob = description.jobs?.[`${name}Inbox`];
		const blueprint = data?.ref;
		if (blueprint === undefined || (box !== undefined) !== !!inboxJob) {
			continue;
		}
		const repositoryOf = (useCase: UseCaseDescription, key: string) =>
			useCase.dependencies[key]?.ref;
		const preferences = repositoryOf(sending, "preferences");
		notifications[name] = {
			blueprint,
			channels: structuredClone(value.channels),
			...(value.mutable === false ? { mutable: false } : {}),
			...(Object.keys(value.defaults).length > 0
				? { defaults: structuredClone(value.defaults) }
				: {}),
			...(preferences === undefined ? {} : { preferences }),
			...(box === undefined
				? {}
				: {
						inbox: {
							repository: repositoryOf(box[1], "inbox"),
							operation: inboxJob?.run,
						},
					}),
			...(value.tenant === undefined ? {} : { tenant: value.tenant }),
		};
		for (const [key] of [send, deliver, ...(box ? [box] : [])]) {
			useCases.add(key);
		}
		jobs.add(`${name}Delivery`).add(`${name}Inbox`);
	}
	return { notifications, useCases, jobs };
}
