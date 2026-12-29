import { checkAggregate } from "./aggregate";
import { checkApiKey } from "./api-key";
import { accountAttemptsProblem, attemptsProblem } from "./attempts";
import { checkAuditUseCase } from "./audit";
import {
	catalog,
	genericUseCase,
	identityKeysOf,
	knownUseCases,
	recordPlugin,
	stdProperty,
} from "./catalog";
import { changeShapeOf, changeSourceOf, checkChangeStep } from "./change-step";
import { checkEmailLink, checkVerifiedInput } from "./email-link";
import { checkStoredKeys, encryptedKeysOf, maskedKeysOf } from "./encrypted";
import { ENSURE_KINDS } from "./ensure-kinds";
import { checkExpression } from "./expression";
import { flagFieldsOf } from "./flags";
import { checkRefreshToken } from "./generic-token";
import { entitiesIn, fieldsOfDecl, flagOf } from "./graph";
import { checkIdempotent } from "./idempotency";
import { checkInclude } from "./include";
import { checkIncrement } from "./increment";
import {
	checkDerivedTokenKeys,
	checkOmitted,
	makesEntity,
	sensitiveInputOf,
} from "./input-keys";
import { checkEnqueue, jobDependencyOf, jobNameOf } from "./jobs";
import { checkLimits, contextsOf } from "./limits";
import { checkLive } from "./live";
import { isManyKind, MANY_SHAPES } from "./many-kinds";
import { checkManyStep } from "./many-step";
import type { Field } from "./model";
import { isStepOf } from "./nested-steps";
import { checkOAuth } from "./oauth";
import { checkParts } from "./parts";
import { checkPasswordReset } from "./password-reset";
import { checkPatchStep, PATCH_SHAPE } from "./patch-step";
import { checkProbe, isProbeKind } from "./probes";
import { checkImport, isImportObject } from "./provider";
import { hasWrongOption, lockRefusal, locksInArgs } from "./read-lock";
import {
	checkGenericScope,
	checkScopeContext,
	checkTenantAccess,
	scopeOfRepository,
} from "./repository-scope";
import { CALLING_STEPS, checkCatch, checkRetry } from "./retry";
import { checkAccess, checkRoute } from "./route";
import { type Decl, issue, type Scope } from "./scope";
import { queryAt, searchArgsProblem } from "./search";
import { checkSecondFactor, countsCodes } from "./second-factor";
import { sequencesGivenBy } from "./sequence";
import { checkServiceStep } from "./service-step";
import { checkSessions } from "./sessions";
import { isIdentifier, isListResponseSpec, isObject } from "./spec/field";
import type { SpecIssue } from "./spec/types";
import {
	checkOrdered,
	checkStepTypes,
	rootTypesOf,
	typeOfReference,
	typeOfValueAt,
} from "./step-check";
import { StepNames } from "./step-scope";
import {
	itemOf,
	listOfType,
	maybeType,
	recordOf,
	type StepType,
	typeOfSpec,
	UNKNOWN,
} from "./step-types";
import { suggestionOf } from "./suggest";
import { checkOverMembers, checkTeamUseCase } from "./team";
import { checkInvitation } from "./team-invitations";
import { checkListSearch } from "./text";
import { checkTransfer } from "./transfer";
import { checkTry } from "./try";
import { checkVerifyEmail } from "./verify-email";
import { checkListFilter, holdsNoScalar, keysOfWhere } from "./where-operators";

type Path = readonly (string | number)[];

/** The kind of each step, with the fields it requires and those it may add. Any step may add `when`, and those of `CALLING_STEPS` `catch` and `retry`. */
const STEP_SHAPES = {
	find: { required: ["find"], optional: ["args", "include", "lock", "as"] },
	ensure: {
		required: ["ensure", "value", "error"],
		optional: ["other", "details"],
	},
	build: { required: ["build", "values", "as"], optional: [] },
	change: {
		required: ["change", "key", "value"],
		optional: ["ifPresent", "clear", "trim", "as"],
	},
	invoke: { required: ["invoke", "method"], optional: ["args", "as"] },
	create: { required: ["create", "value"], optional: ["as"] },
	update: { required: ["update", "value"], optional: ["as"] },
	delete: { required: ["delete", "value"], optional: ["as"] },
	restore: { required: ["restore", "value"], optional: ["as"] },
	increment: {
		required: ["increment", "id", "by"],
		optional: ["create", "as"],
	},
	patch: PATCH_SHAPE,
	...MANY_SHAPES,
	call: { required: ["call", "input"], optional: ["as"] },
	service: { required: ["service"], optional: ["args", "as"] },
	enqueue: {
		required: ["enqueue", "input"],
		optional: ["delay", "at", "key", "as"],
	},
	run: {
		required: ["run", "fn"],
		optional: ["args", "params", "returns", "as"],
	},
	cases: {
		required: ["cases"],
		optional: ["of", "default", "present", "absent"],
	},
	each: {
		required: ["each", "item", "steps"],
		optional: ["collect", "limit", "as"],
	},
	try: { required: ["try", "catch"], optional: [] },
	return: { required: ["return"], optional: [] },
} as const;

/** The fields of an `ensure` whose condition is an expression. */
const ENSURE_EXPRESSION = {
	required: ["ensure", "error"],
	optional: ["details"],
} as const;

/** How long the path of a step with lists may be, from the steps: they nest at most about eight deep, as in the core. */
const MAX_NESTING = 24;

type StepKind = keyof typeof STEP_SHAPES;
const STEP_KINDS = Object.keys(STEP_SHAPES) as StepKind[];

const ENSURE_KIND_NAMES = ENSURE_KINDS.map((info) => info.kind);
const COMPARE_KINDS = new Set(
	ENSURE_KINDS.filter((info) => info.other).map((info) => info.kind),
);
const READ_ACTION =
	/^(?:findBy.+|findManyBy.+|findMany|exists|findPage|findCursor|explain|count|aggregate|search)$/;
const QUERY_OPTIONS = [
	"where",
	"orderBy",
	"limit",
	"offset",
	"withDeleted",
	"withExpired",
];
const QUERY_ACTION_OPTIONS: Readonly<Record<string, readonly string[]>> = {
	findMany: QUERY_OPTIONS,
	exists: QUERY_OPTIONS,
	findPage: QUERY_OPTIONS,
	count: QUERY_OPTIONS,
	findCursor: [
		"where",
		"orderBy",
		"limit",
		"withDeleted",
		"withExpired",
		"after",
	],
	aggregate: ["where", "withDeleted", "withExpired", "by", "give", "maxGroups"],
	explain: ["where", "orderBy", "limit", "offset", "withDeleted", "after"],
	search: [
		"where",
		"limit",
		"offset",
		"withDeleted",
		"withExpired",
		"excerpts",
	],
};
/** Whether what `value` gives is known only when the step runs. */
const isRef = (value: unknown): boolean =>
	(typeof value === "string" && value.startsWith("$")) ||
	isComputedValue(value);
export const WRITE_ACTIONS: ReadonlySet<string> = new Set([
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
]);
/** The names a step cannot bind with `as`: they are roots or escapes of values. */
const RESERVED_NAMES = ["input", "context", "env", "now", "literal"];
/** Why a name a step binds is not taken. */
const nameReason = (name: unknown): string =>
	name === "now"
		? '"now" is reserved: $now is the time of the call. Bind another name.'
		: `"${String(name)}" must be an identifier, not reserved, bound once.`;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SEGMENT = /^(?:[A-Za-z_][A-Za-z0-9_]*|0|[1-9][0-9]*)$/;

const isStepName = (value: unknown): value is string =>
	typeof value === "string" && IDENTIFIER.test(value);

/** Splits `$root.a.0.b`; `undefined` when `text` is not a well-formed reference. */
export function parseReference(
	text: string,
): { root: string; path: string[] } | undefined {
	if (!text.startsWith("$")) return undefined;
	const [root, ...path] = text.slice(1).split(".");
	if (
		root !== undefined &&
		IDENTIFIER.test(root) &&
		path.every((segment) => SEGMENT.test(segment))
	) {
		return { root, path };
	}
	return undefined;
}

/**
 * For a reference whose segment right after `prefix` names nothing: the whole
 * reference with that segment replaced by the one name of `among` it was most
 * likely meant to be, as `issue` takes it.
 */
function referenceMeant(
	text: string,
	prefix: string,
	segment: string,
	among: readonly string[],
): { name: string; among: string[] } | undefined {
	const meant = suggestionOf(segment, among);
	return meant === undefined
		? undefined
		: {
				name: text,
				among: [
					`${prefix}${meant}${text.slice(prefix.length + segment.length)}`,
				],
			};
}

export const isLiteralEscape = (value: unknown): boolean =>
	isObject(value) &&
	Object.keys(value).length === 1 &&
	Object.hasOwn(value, "literal");

/**
 * Whether `value` is `{ "expr": <expression> }`, a value computed when the
 * step runs, as the core tells it: an object with other keys, or whose `expr`
 * is no object (a reference, a list, a `literal`), is a mapping.
 */
export const isComputedValue = (
	value: unknown,
): value is { readonly expr: Record<string, unknown> } =>
	isObject(value) &&
	Object.keys(value).length === 1 &&
	isObject(value.expr) &&
	!isLiteralEscape(value.expr);

/**
 * Visits the references of a value; reports what cannot be a value. With
 * `onComputed`, a `{ "expr" }` is given to it, with where it is, and not
 * walked; without it, it is a mapping, as outside of steps.
 */
export function walkValue(
	value: unknown,
	onReference: (text: string, path: Path) => void,
	onIssue: (
		code: "invalid_value" | "invalid_reference",
		text: string,
		path: Path,
	) => void,
	onComputed?: (expression: unknown, path: Path) => void,
	path: Path = [],
): void {
	if (typeof value === "string") {
		if (!value.startsWith("$")) return;
		if (parseReference(value)) onReference(value, path);
		else onIssue("invalid_reference", value, path);
		return;
	}
	if (
		value === null ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return;
	}
	if (isLiteralEscape(value)) return;
	if (Array.isArray(value)) {
		for (const [index, item] of value.entries()) {
			walkValue(item, onReference, onIssue, onComputed, [...path, index]);
		}
		return;
	}
	if (onComputed !== undefined && isComputedValue(value)) {
		onComputed(value.expr, [...path, "expr"]);
		return;
	}
	if (isObject(value)) {
		for (const [key, item] of Object.entries(value)) {
			walkValue(item, onReference, onIssue, onComputed, [...path, key]);
		}
		return;
	}
	onIssue("invalid_value", String(value), path);
}

// ---------------------------------------------------------------- blueprints

/** What `input`, `response` or `context` is: a blueprint by name, or fields in place. */
type BlueprintRef =
	| { readonly kind: "named"; readonly name: string; readonly decl: Decl }
	| { readonly kind: "inline"; readonly fields: Record<string, Field> };

/** Checks `fields` declared in place; gives them parsed. Supplied by the validator. */
export type InlineChecker = (
	value: unknown,
	path: Path,
) => Record<string, Field> | undefined;

export function checkBlueprintRef(
	value: unknown,
	path: Path,
	scope: Scope,
	inline: InlineChecker,
	issues: SpecIssue[],
): BlueprintRef | undefined {
	if (typeof value === "string") {
		const decl = scope.decls.get(value);
		if (decl?.kind !== "blueprint") {
			issues.push(
				issue(
					path,
					decl ? "wrong_kind" : "unknown_blueprint",
					decl
						? `"${value}" is a ${decl.kind}; expected a blueprint.`
						: `"${value}" is not a declared blueprint. Name one, or write { "fields": {...} }.`,
				),
			);
			return undefined;
		}
		return { kind: "named", name: value, decl };
	}
	if (isObject(value) && Object.keys(value).every((key) => key === "fields")) {
		const fields = inline(value.fields, [...path, "fields"]);
		return fields ? { kind: "inline", fields } : undefined;
	}
	issues.push(
		issue(
			path,
			"invalid_blueprint",
			'Expected the name of a blueprint or { "fields": {...} }.',
		),
	);
	return undefined;
}

/**
 * Checks a `response` written as a list field: a field like any other (its
 * type, its options), that is a list, not optional, and not of variants.
 */
function checkListResponse(
	value: unknown,
	path: Path,
	inline: InlineChecker,
	issues: SpecIssue[],
): void {
	// Checked as the one field of an object, under its own key, so that the
	// issues keep the path of the response.
	const key = path.at(-1) as string;
	const field = inline({ [key]: value }, path.slice(0, -1))?.[key];
	if (!field) return;
	if (!field.list || field.optional || field.kind === "variant") {
		issues.push(
			issue(
				path,
				"invalid_blueprint",
				'A response is a blueprint (a name or { "fields": {...} }) or a list of a type or of fields: "Article[]", { "type": "Article", "list": { "maxItems": 50 } } or { "fields": {...}, "list": true }. Not optional, nor a list of variants.',
			),
		);
	}
}

// ---------------------------------------------------------------- exceptions

/** Checks one `exceptions` declaration. */
export function checkException(decl: Decl, issues: SpecIssue[]): void {
	const path = ["exceptions", decl.name];
	const { spec } = decl;
	for (const key of Object.keys(spec)) {
		if (key !== "layer" && key !== "message" && key !== "status") {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: layer, message, status.`,
					{ name: key, among: ["layer", "message", "status"] },
				),
			);
		}
	}
	const layers = catalog().exceptionLayers;
	if (typeof spec.layer !== "string" || !layers.includes(spec.layer)) {
		issues.push(
			issue(
				[...path, "layer"],
				"invalid_layer",
				`"layer" must be one of: ${layers.join(", ")}.`,
				{ name: spec.layer, among: layers },
			),
		);
	}
	if (
		spec.message !== undefined &&
		(typeof spec.message !== "string" || spec.message === "")
	) {
		issues.push(
			issue(
				[...path, "message"],
				"invalid_message",
				'"message" must be a non-empty string.',
			),
		);
	}
	const { status } = spec;
	if (
		status !== undefined &&
		(!Number.isInteger(status) || Number(status) < 400 || Number(status) > 599)
	) {
		issues.push(
			issue(
				[...path, "status"],
				"invalid_status",
				`The status of "${decl.name}" must be an integer from 400 to 599.`,
			),
		);
	}
}

// ---------------------------------------------------------------- use cases

/** The name of an exception a step or `errors` mentions, if it is a valid reference to one. */
export function errorNameOf(value: unknown): string | undefined {
	if (typeof value === "string") return value;
	if (
		isObject(value) &&
		Object.keys(value).length === 1 &&
		typeof value.core === "string"
	) {
		return value.core;
	}
	return undefined;
}

/** Whether `name` is an exception declared in the spec, or exported by the core. */
function isKnownException(name: string, scope: Scope): boolean {
	return (
		scope.decls.get(name)?.kind === "exception" ||
		catalog().coreExceptions.includes(name)
	);
}

const DEPENDENCY_KINDS: ReadonlySet<string> = new Set([
	"useCase",
	"repository",
	"environment",
]);

/** The exceptions `errors` and `ensure.error` can name: the declared ones, then the core ones. */
function exceptionNames(scope: Scope): string[] {
	return [
		...[...scope.decls.values()]
			.filter((decl) => decl.kind === "exception")
			.map((decl) => decl.name),
		...catalog().coreExceptions,
	];
}

/** The change keys of a record or entity declaration: its own and its plugins'. */
export function changeKeysOf(decl: Decl): string[] {
	const own = Array.isArray(decl.spec.change)
		? decl.spec.change.filter((key): key is string => typeof key === "string")
		: [];
	const plugins = Array.isArray(decl.spec.plugins) ? decl.spec.plugins : [];
	return [
		...own,
		...plugins.flatMap((name) =>
			typeof name === "string" ? (recordPlugin(name)?.change ?? []) : [],
		),
	];
}

/** Whether a use case declaration is implemented by a hand-written class. */
export function isImported(spec: Record<string, unknown>): boolean {
	return isObject(spec.implementation) && isImportObject(spec.implementation);
}

/** Whether a use case declaration is a standard use case made for a repository. */
export function isGeneric(spec: Record<string, unknown>): boolean {
	return Object.hasOwn(spec, "generic");
}

const GENERIC_ERRORS = ["notFound", "conflict", "invalid", "owner"];

/** The keys of an entity declaration that hold an entity (or a list of them). */
function entityHoldingKeysOf(decl: Decl, scope: Scope): Set<string> {
	const held = new Set<string>();
	for (const [key, field] of Object.entries(fieldsOfDecl(decl) ?? {})) {
		if (
			field.kind === "type" &&
			scope.decls.get(field.type)?.kind === "entity"
		) {
			held.add(key);
		}
	}
	return held;
}

/** Why nothing a caller sees is ordered by the sensitive `key`. */
const sensitiveOrder = (key: string): string =>
	`"${key}" is sensitive, and the order would tell its value: order by another key.`;

/** The keys nothing is ordered by as they are sensitive. An encrypted one is told by the checks of `encrypted`. */
function sensitiveOrderKeysOf(decl: Decl, scope: Scope): Set<string> {
	const keys = sensitiveKeysOf(decl, scope);
	for (const key of encryptedKeysOf(decl.spec)) keys.delete(key);
	return keys;
}

/** The sensitive keys of an entity declaration: its option, its properties and its plugins'. */
export function sensitiveKeysOf(decl: Decl, scope: Scope): Set<string> {
	const sensitive = new Set<string>(maskedKeysOf(decl.spec));
	for (const [key, field] of Object.entries(fieldsOfDecl(decl) ?? {})) {
		if (flagOf(field, "sensitive", scope)) sensitive.add(key);
	}
	const plugins = Array.isArray(decl.spec.plugins) ? decl.spec.plugins : [];
	for (const name of plugins) {
		if (typeof name !== "string") continue;
		for (const key of recordPlugin(name)?.sensitive ?? []) sensitive.add(key);
	}
	return sensitive;
}

/**
 * What `update` refuses when it is declared, as the standard use case does:
 * an entity with no change key an input can take (each one holds an entity,
 * or is sensitive, like the password of `authenticatable`), and with
 * `owner`, a change key that holds the owner.
 */
function checkUpdate(
	entity: Decl,
	ownerKey: string | undefined,
	scopeKey: string | undefined,
	scope: Scope,
	refuse: (key: string | undefined, message: string) => void,
): void {
	const held = entityHoldingKeysOf(entity, scope);
	const sensitive = sensitiveKeysOf(entity, scope);
	const changeable = [...new Set(changeKeysOf(entity))].filter(
		// An entity never moves to another tenant.
		(key) => !held.has(key) && key !== scopeKey,
	);
	const taken = changeable.filter((key) => !sensitive.has(key));
	if (taken.length === 0) {
		const listed = changeable.map((key) => `"${key}"`).join(", ");
		refuse(
			undefined,
			changeable.length > 0
				? `"update" has no change key of "${entity.name}" an input can take: ${listed} is sensitive, and the standard use cases never take a sensitive key as input. Change a password with "changePassword" (it asks for the current one), and leave "update" out.`
				: `"update" has no change key of "${entity.name}" an input can take: add a key that holds no entity${scopeKey === undefined ? "" : `, other than the scope key "${scopeKey}",`} to its "change".`,
		);
	}
	if (ownerKey !== undefined && taken.includes(ownerKey)) {
		refuse(
			"owner",
			`"${ownerKey}" holds the owner, so with "owner" it cannot be a change key of "${entity.name}": the caller could give the entity away. Take it out of "change", or change it in a use case written by hand.`,
		);
	}
}

/**
 * Whether a key of `entity` is one `clear: "empty"` reads `""` for: optional,
 * and of a single value. A key of a record plugin is taken for one.
 */
function takesEmpty(entity: Decl, key: string, scope: Scope): boolean {
	const field = fieldsOfDecl(entity)?.[key];
	if (!field) return true;
	if (!field.optional || field.list) return false;
	if (field.kind === "type") {
		return scope.decls.get(field.type)?.kind !== "blueprint";
	}
	return field.kind === "enum" || field.kind === "file";
}

/** The keys of an entity declaration: identity, fields and the keys of its plugins. */
export function entityKeysOf(decl: Decl): string[] {
	const plugins = Array.isArray(decl.spec.plugins) ? decl.spec.plugins : [];
	return [
		...identityKeysOf(decl.spec),
		...Object.keys(fieldsOfDecl(decl) ?? {}),
		...plugins.flatMap((name) =>
			typeof name === "string" ? (recordPlugin(name)?.keys ?? []) : [],
		),
	];
}

/**
 * Checks a standard use case: that it exists, that the repository has its
 * actions and the entity its plugins, and the shape of its options. What an
 * option asks of the entity beyond its keys is checked by the use case
 * itself, when the generated code loads.
 */
function checkGenericUseCase(
	decl: Decl,
	scope: Scope,
	issues: SpecIssue[],
): void {
	const path: Path = ["useCases", decl.name];
	const { spec } = decl;
	const allowed = [
		"generic",
		"repository",
		"options",
		"description",
		"tags",
		"deprecated",
		"presentation",
		"route",
		"access",
		"idempotent",
		"limits",
		"live",
	];
	for (const key of Object.keys(spec)) {
		if (!allowed.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid in a standard use case. Valid keys: ${allowed.join(", ")}.`,
					{ name: key, among: allowed },
				),
			);
		}
	}
	checkMetadata(spec, path, issues);
	// What a standard use case takes and gives follows its repository: the
	// keys are checked by the generated code.
	if (spec.route !== undefined) {
		checkRoute(spec.route, [...path, "route"], {}, issues);
	}
	if (spec.access !== undefined) {
		checkAccess(spec.access, [...path, "access"], {}, issues);
		checkTenantAccess(decl, scope, issues);
	}
	const sensitive = sensitiveInputOf(spec, scope);
	checkIdempotent(spec, path, scope, [], issues, [...sensitive.values()][0]);
	checkLimits(spec, path, scope, { sensitive }, issues);
	checkLive(spec, path, scope, { secret: [...sensitive.values()][0] }, issues);
	const names = knownUseCases().map((useCase) => useCase.name);
	const info =
		typeof spec.generic === "string" ? genericUseCase(spec.generic) : undefined;
	if (!info) {
		issues.push(
			issue(
				[...path, "generic"],
				"unknown_generic",
				`"${String(spec.generic)}" is not a standard use case. Use one of: ${names.join(", ")}.`,
			),
		);
	}
	const repository =
		typeof spec.repository === "string"
			? scope.decls.get(spec.repository)
			: undefined;
	if (repository?.kind !== "repository") {
		issues.push(
			issue(
				[...path, "repository"],
				repository ? "wrong_kind" : "unknown_repository",
				repository
					? `"${spec.repository}" is a ${repository.kind}; a standard use case is made for a repository.`
					: `"repository" must name a declared repository${typeof spec.repository === "string" ? ` ("${spec.repository}" is not)` : ""}.`,
			),
		);
	}
	const entity =
		repository?.kind === "repository" &&
		typeof repository.spec.entity === "string"
			? scope.decls.get(repository.spec.entity)
			: undefined;
	if (info && repository?.kind === "repository") {
		const actions = Array.isArray(repository.spec.actions)
			? repository.spec.actions
			: [];
		for (const action of info.actions) {
			// A repository with no "actions" is told once, where they go.
			if (repository.spec.actions !== undefined && !actions.includes(action)) {
				issues.push(
					issue(
						[...path, "repository"],
						"generic_requires_action",
						`"${info.name}" needs the action "${action}" in the actions of "${repository.name}".`,
					),
				);
			}
		}
		const plugins =
			entity?.kind === "entity" && Array.isArray(entity.spec.plugins)
				? entity.spec.plugins
				: [];
		for (const plugin of info.plugins) {
			if (entity?.kind === "entity" && !plugins.includes(plugin)) {
				issues.push(
					issue(
						[...path, "repository"],
						"generic_requires_plugin",
						`"${info.name}" needs the plugin "${plugin}" on the entity "${entity.name}".`,
					),
				);
			}
		}
	}

	const scopeKey = scopeOfRepository(repository)?.key;
	checkGenericScope(decl, repository, scope, issues);
	const { options } = spec;
	checkStoredKeys(info?.name, entity, options, path, scope, issues);
	const invalid = (key: string | undefined, message: string): void => {
		issues.push(
			issue(
				key === undefined ? [...path, "options"] : [...path, "options", key],
				"invalid_generic_option",
				message,
			),
		);
	};
	if (options !== undefined && !isObject(options)) {
		invalid(undefined, '"options" must be an object.');
		return;
	}
	if (info?.name === "refresh") checkRefreshToken(options, invalid);
	checkEmailLink(spec, entity, repository, scope, invalid);
	checkPasswordReset(decl, entity, repository, scope, invalid);
	checkVerifyEmail(decl, entity, repository, scope, invalid);
	checkApiKey(spec, entity, repository, scope, invalid);
	checkSessions(spec, info?.options ?? [], entity, repository, scope, invalid);
	checkSecondFactor(decl, entity, scope, invalid);
	checkOAuth(decl, entity, repository, scope, invalid);
	checkTransfer(spec, entity, scope, invalid);
	checkVerifiedInput(decl, entity, scope, invalid);
	checkOverMembers(spec, entity, repository, scope, invalid);
	checkInvitation(spec, entity, repository, scope, invalid);
	checkAuditUseCase(spec, repository, scope, invalid, (message) =>
		issues.push(issue([...path, "access"], "invalid_access", message)),
	);
	checkTeamUseCase(spec, scope, invalid, (at, message) =>
		issues.push(issue([...path, "access", ...at], "invalid_access", message)),
	);
	checkOmitted(spec, entity, scope, invalid);
	checkDerivedTokenKeys(decl, entity, scope, invalid);
	if (info?.name === "update" && entity?.kind === "entity") {
		const owner = options?.owner;
		const ownerKey = isObject(owner)
			? typeof owner.key === "string"
				? owner.key
				: owner.key === undefined
					? "ownerId"
					: undefined
			: undefined;
		const omitted: unknown[] = Array.isArray(options?.omit) ? options.omit : [];
		if (
			options?.clear === "empty" &&
			!changeKeysOf(entity).some(
				(key) =>
					key !== scopeKey &&
					!omitted.includes(key) &&
					takesEmpty(entity, key, scope),
			)
		) {
			invalid(
				"clear",
				`"clear": "empty" needs an optional change key of "${entity.name}" that holds a single value.`,
			);
		}
		checkUpdate(entity, ownerKey, scopeKey, scope, (key, message) =>
			issues.push(
				issue(
					key === undefined ? [...path, "generic"] : [...path, "options", key],
					"generic_unavailable",
					message,
				),
			),
		);
	}
	if (info?.name === "report" && entity?.kind === "entity") {
		// `by`, `give` and `maxGroups` are those of an `aggregate`, written out here.
		const { by, give, maxGroups } = options ?? {};
		checkAggregate(
			{ by, give, maxGroups },
			{
				entity,
				scope,
				at: [...path, "options"],
				fail: (code, message, at) => {
					issues.push(issue(at, code, message));
				},
			},
		);
	}
	if (options === undefined) return;
	const known = info?.options ?? [];
	const keys = entity?.kind === "entity" ? entityKeysOf(entity) : undefined;
	const isKey = (key: unknown): boolean =>
		typeof key === "string" && (keys === undefined || keys.includes(key));
	const { owner, values } = options;
	if (
		["create", "register", "apiKeyCreate", "import", "importRun"].includes(
			String(info?.name),
		) &&
		isObject(owner) &&
		isObject(values)
	) {
		const ownerKey = owner.key ?? "ownerId";
		if (typeof ownerKey === "string" && Object.hasOwn(values, ownerKey)) {
			invalid(
				"values",
				`"${ownerKey}" is the owner key, which "owner" fills from the context: leave it out of "values".`,
			);
		}
	}
	for (const [key, message] of sequencesGivenBy(entity, options)) {
		invalid(key, message);
	}
	for (const [key, value] of Object.entries(options)) {
		// The options of a use case of a package are known by its code alone.
		if (info?.package !== undefined && !allowed.includes(key)) {
			if (key === "name") {
				invalid(
					key,
					'"name" is not an option here: it is the key of the declaration.',
				);
			} else if (["before", "after", "dependencies", "throws"].includes(key)) {
				invalid(
					key,
					`"${key}" is for the standard use cases; "${info.name}", of ${info.package}, takes only options that are JSON.`,
				);
			}
			continue;
		}
		// A formula says why the use case is not served over its entity.
		if (info && key === "refused" && typeof value === "string") {
			invalid(key, `"${info.name}" is not served here: ${value}.`);
			continue;
		}
		if (info && !known.includes(key)) {
			invalid(
				key,
				key === "name" || allowed.includes(key)
					? `"${key}" is not an option here: the name is the key of the declaration, and description, tags and deprecated go beside "generic".`
					: `"${info.name}" has no option "${key}". Options: ${known.join(", ")}.`,
			);
			continue;
		}
		if (key === "as" && !(typeof value === "string" && isIdentifier(value))) {
			invalid(key, '"as" must be an identifier: the key of the response.');
		}
		if (key === "clear" && value !== "null" && value !== "empty") {
			invalid(key, '"clear" must be "null" or "empty".');
		}
		if (key === "attempts") {
			const problem =
				info?.name === "changePassword" ||
				info?.name === "oauthLinkStart" ||
				countsCodes(info?.name)
					? accountAttemptsProblem(String(info?.name), value)
					: attemptsProblem(value, scopeOfRepository(repository)?.context);
			if (problem !== undefined) invalid(key, problem);
		}
		if (key === "takesTokenKeys") {
			const scopes = isObject(spec.access) ? spec.access.scopes : undefined;
			if (value !== true) invalid(key, '"takesTokenKeys" must be true.');
			else if (
				info?.name !== "register" ||
				!Array.isArray(scopes) ||
				scopes.length === 0
			) {
				invalid(
					key,
					'"takesTokenKeys" is for "register" and needs an "access" with "scopes": only a caller with a scope may choose the keys a token is made from.',
				);
			}
			continue;
		}
		if (key === "owner") {
			if (
				!isObject(value) ||
				typeof value.context !== "string" ||
				!isIdentifier(value.context) ||
				Object.keys(value).some((name) => name !== "key" && name !== "context")
			) {
				invalid(
					key,
					'"owner" is { "key"?: a key of the entity, "context": the context key with the id of the caller }.',
				);
			} else if (!isKey(value.key === undefined ? "ownerId" : value.key)) {
				invalid(
					key,
					`"${String(value.key ?? "ownerId")}" is not a key of the entity${value.key === undefined ? ' (the default "key", of the ownable plugin)' : ""}.`,
				);
			} else if (
				value.key === "id" &&
				info !== undefined &&
				makesEntity(spec)
			) {
				invalid(
					key,
					`owner.key "id" compares an entity with the caller, so "${info.name}", which makes the entity, cannot take it.`,
				);
			} else if (
				info?.name === "restore" &&
				value.key !== "id" &&
				repository?.kind === "repository" &&
				!(
					Array.isArray(repository.spec.actions) &&
					repository.spec.actions.includes("exists")
				)
			) {
				invalid(
					key,
					`"restore" with "owner" needs the action "exists" in the actions of "${repository.name}", to read the deleted entity and its owner (or owner.key "id").`,
				);
			}
		}
		if (key === "relations") {
			const held =
				entity?.kind === "entity"
					? new Set(
							Object.entries(fieldsOfDecl(entity) ?? {})
								.filter(([, field]) => entitiesIn({ field }, scope).size > 0)
								.map(([name]) => name),
						)
					: undefined;
			if (!isObject(value)) {
				invalid(
					key,
					'"relations" must be an object of { "shared"?: boolean } by key that holds an entity.',
				);
			} else {
				for (const [name, relation] of Object.entries(value)) {
					if (held !== undefined && !held.has(name)) {
						invalid(
							key,
							`relations.${name} must name a key of the entity that holds an entity.`,
						);
					} else if (
						!isObject(relation) ||
						Object.keys(relation).some((option) => option !== "shared") ||
						(relation.shared !== undefined &&
							typeof relation.shared !== "boolean")
					) {
						invalid(key, `relations.${name} must be { "shared"?: boolean }.`);
					}
				}
			}
		}
		if (key === "excerpts" && typeof value !== "boolean") {
			invalid(key, '"excerpts" must be true or false.');
		}
		if (key === "maxLimit") {
			if (!Number.isInteger(value) || (value as number) < 1) {
				invalid(
					key,
					'"maxLimit" must be a whole number above 0: the largest "limit" the input takes (100 by default).',
				);
			}
		}
		if (key === "omit") {
			if (!Array.isArray(value) || !value.every(isKey)) {
				invalid(key, '"omit" must be a list of keys of the entity.');
			}
		}
		if (key === "computed") {
			const fields =
				entity?.kind === "entity" ? fieldsOfDecl(entity) : undefined;
			if (!Array.isArray(value) || !value.every(isKey)) {
				invalid(
					key,
					'"computed" must be a list of keys of the entity, which the input does not take and "before" gives back.',
				);
			} else if (new Set(value).size !== value.length) {
				invalid(key, '"computed" names a key twice.');
			} else if (options.before === undefined) {
				invalid(
					key,
					'"computed" needs a "before": the function that gives the keys back.',
				);
			} else {
				for (const name of value as string[]) {
					if (
						options.omit !== undefined &&
						Array.isArray(options.omit) &&
						options.omit.includes(name)
					) {
						invalid(
							key,
							`"${name}" is also in "omit", which says where it comes from.`,
						);
					} else if (
						isObject(options.values) &&
						Object.hasOwn(options.values, name)
					) {
						invalid(
							key,
							`"${name}" is also in "values", which says where it comes from.`,
						);
					}
					const field = fields?.[name];
					if (
						field !== undefined &&
						(field.list !== undefined ||
							(field.kind === "type" &&
								scope.decls.get(field.type)?.kind === "entity"))
					) {
						invalid(
							key,
							`"${name}" holds a list or an entity, which "before" cannot give back for the entity to validate; give it in "values" or load it from an id of the input.`,
						);
					}
				}
			}
		}
		if (key === "values" || key === "set") {
			if (!isObject(value) || !Object.keys(value).every(isKey)) {
				invalid(key, `"${key}" must be an object by key of the entity.`);
			}
		}
		if (key === "where") {
			const fields =
				entity?.kind === "entity" ? fieldsOfDecl(entity) : undefined;
			if (!Array.isArray(value) || !value.every(isKey)) {
				invalid(
					key,
					'"where" must be a list of keys of the entity, each matched by equality with a required key of the input.',
				);
			} else if (new Set(value).size !== value.length) {
				invalid(key, '"where" names a key twice.');
			} else {
				const owner = isObject(options.owner) ? options.owner : undefined;
				const sensitive =
					entity?.kind === "entity"
						? sensitiveKeysOf(entity, scope)
						: new Set<string>();
				for (const name of value as string[]) {
					const field = fields?.[name];
					if (owner && name === (owner.key ?? "ownerId")) {
						invalid(
							key,
							`"${name}" is the key of "owner", which already matches it with the caller: leave it out of "where".`,
						);
					} else if (sensitive.has(name)) {
						invalid(
							key,
							`"${name}" is sensitive, and the input cannot match it by equality.`,
						);
					} else if (
						info?.name !== "report" &&
						(name === "limit" || name === "offset")
					) {
						invalid(
							key,
							`"${name}" would take the input of the page, "limit" and "offset".`,
						);
					} else if (
						field !== undefined &&
						(field.list !== undefined ||
							!(
								field.kind === "enum" ||
								(field.kind === "type" &&
									stdProperty(field.type) !== undefined &&
									!holdsNoScalar(field, scope))
							))
					) {
						invalid(
							key,
							`"${name}" does not hold a scalar value, which the input can match by equality.`,
						);
					} else if (field?.optional === true) {
						invalid(
							key,
							`"${name}" is optional, and the input requires each key of "where".`,
						);
					}
				}
			}
		}
		if (
			key === "filter" &&
			(info?.name === "list" ||
				info?.name === "export" ||
				info?.name === "report")
		) {
			checkListFilter(value, {
				repository,
				entity,
				options,
				isKey,
				scope,
				invalid: (message) => invalid(key, message),
			});
		}
		if (
			key === "search" &&
			(info?.name === "list" || info?.name === "export")
		) {
			checkListSearch(value, {
				repository,
				entity,
				keys: keys ?? [],
				options,
				isKey,
				scope,
				invalid: (message) => invalid(key, message),
			});
		}
		if (key === "orderBy") {
			if (
				!Array.isArray(value) ||
				!value.every(
					(order) =>
						isObject(order) &&
						isKey(order.key) &&
						(order.direction === undefined ||
							order.direction === "asc" ||
							order.direction === "desc"),
				)
			) {
				invalid(
					key,
					'"orderBy" must be a list of { "key": a key of the entity, "direction"?: "asc" | "desc" }.',
				);
			} else if (entity?.kind === "entity") {
				const sensitive = sensitiveOrderKeysOf(entity, scope);
				for (const { key: name } of value) {
					if (sensitive.has(name)) invalid(key, sensitiveOrder(name));
				}
			}
		}
		if (key === "before" || key === "after") {
			if (!isObject(value) || !isImportObject(value)) {
				invalid(
					key,
					`"${key}" must be { "import": "./file.ts#function" }: a function run ${key} the write.`,
				);
			} else {
				checkImport(value, [...path, "options", key], issues);
			}
		}
		if (key === "dependencies") {
			const given = checkDependencies(
				decl,
				value,
				[...path, "options", key],
				scope,
				issues,
			);
			for (const name of given.keys()) {
				// The use case names its own: the repository, and one per key that holds an entity.
				const held = name.endsWith("Repository")
					? name.slice(0, -"Repository".length)
					: undefined;
				if (
					name === "repository" ||
					(held !== undefined && keys?.includes(held))
				) {
					invalid(
						key,
						`"${name}" is a name the use case gives its own dependency.`,
					);
				}
			}
		}
		if (key === "throws") {
			const names = Array.isArray(value) ? value.map(errorNameOf) : undefined;
			if (
				names === undefined ||
				names.some(
					(name) => name === undefined || !isKnownException(name, scope),
				) ||
				new Set(names).size !== names.length
			) {
				invalid(
					key,
					'"throws" must be a list of distinct exceptions, each declared or a core one (a string, or { "core": "Name" }).',
				);
			}
		}
		if (key === "errors") {
			if (!isObject(value)) {
				invalid(key, '"errors" must be an object of exception names.');
				continue;
			}
			for (const [kind, error] of Object.entries(value)) {
				const name = errorNameOf(error);
				if (!GENERIC_ERRORS.includes(kind)) {
					invalid(
						key,
						`"errors.${kind}" is not one of ${GENERIC_ERRORS.join(", ")}.`,
					);
				} else if (name === undefined || !isKnownException(name, scope)) {
					invalid(
						key,
						`"errors.${kind}" must name a declared exception or a core one (a string, or { "core": "Name" }).`,
					);
				}
			}
		}
	}
}

/**
 * The `dependencies` of a use case, `key -> name` of a declared use case,
 * repository or environment, of a service, of a job (`"jobs.<name>"`),
 * `"Logger"` or `"CurrentDelivery"`: gives the valid declarations by key (the
 * others are not declarations).
 */
function checkDependencies(
	decl: Decl,
	value: unknown,
	path: Path,
	scope: Scope,
	issues: SpecIssue[],
): Map<string, Decl> {
	const dependencies = new Map<string, Decl>();
	if (value === undefined) return dependencies;
	if (!isObject(value)) {
		issues.push(
			issue(
				path,
				"invalid_dependencies",
				'"dependencies" must be an object of key -> declaration name.',
			),
		);
		return dependencies;
	}
	const ofJobs = scope.jobs.size > 0 ? '"jobs.<name>", ' : "";
	for (const [key, name] of Object.entries(value)) {
		const here = [...path, key];
		if (!isIdentifier(key)) {
			issues.push(issue(here, "invalid_key", `"${key}" is not a valid key.`));
			continue;
		}
		const target = typeof name === "string" ? scope.decls.get(name) : undefined;
		// The core's `Logger`: nothing to declare, and no step reads it.
		if (name === "Logger" && target === undefined) continue;
		// A service of the top-level `services`, which a `service` step calls.
		if (
			typeof name === "string" &&
			target === undefined &&
			scope.serviceNames.has(name)
		) {
			continue;
		}
		// The core's `CurrentDelivery`; a step reads `$delivery`.
		if (name === "CurrentDelivery" && target === undefined) continue;
		// A job: a step enqueues by its name, with no dependency.
		if (scope.jobs.has(jobNameOf(name) ?? "")) continue;
		// The repository `delivery` generates: no step reads it either.
		if (name === "Deliveries" && target === undefined && scope.delivery) {
			continue;
		}
		if (
			target?.kind !== "useCase" &&
			target?.kind !== "repository" &&
			target?.kind !== "environment"
		) {
			issues.push(
				issue(
					here,
					target ? "wrong_kind" : "unknown_dependency",
					target
						? `"${name}" is a ${target.kind}; a dependency is a use case, a repository, an environment, a service, ${ofJobs}"Logger" or "CurrentDelivery".`
						: `"${String(name)}" is not a declared use case, repository or environment, a key of "services", ${ofJobs}"Logger" nor "CurrentDelivery".`,
					target
						? undefined
						: {
								name,
								among: [
									...[...scope.decls.values()]
										.filter((decl) => DEPENDENCY_KINDS.has(decl.kind))
										.map((decl) => decl.name),
									...scope.serviceNames.keys(),
									...[...scope.jobs.keys()].map(jobDependencyOf),
									"Logger",
									"CurrentDelivery",
								],
							},
				),
			);
			continue;
		}
		if (target.kind === "useCase" && isContractUseCase(target)) {
			issues.push(
				issue(
					here,
					"contract_only",
					`"${name}" has no "implementation": it is a contract, which no use case can call.`,
				),
			);
			continue;
		}
		if (target.kind === "useCase" && target.name === decl.name) {
			issues.push(issue(here, "cycle", "A use case cannot depend on itself."));
			continue;
		}
		dependencies.set(key, target);
	}
	return dependencies;
}

/** Checks the `description`, `tags` and `deprecated` of a use case. */
function checkMetadata(
	spec: Record<string, unknown>,
	path: Path,
	issues: SpecIssue[],
): void {
	if (spec.description !== undefined && typeof spec.description !== "string") {
		issues.push(
			issue(
				[...path, "description"],
				"invalid_option",
				'"description" must be a string.',
			),
		);
	}
	if (spec.deprecated !== undefined && typeof spec.deprecated !== "boolean") {
		issues.push(
			issue(
				[...path, "deprecated"],
				"invalid_option",
				'"deprecated" must be a boolean.',
			),
		);
	}
	if (spec.tags !== undefined) {
		const tags = spec.tags;
		if (
			!Array.isArray(tags) ||
			tags.some((tag) => typeof tag !== "string" || tag === "") ||
			new Set(tags).size !== tags.length
		) {
			issues.push(
				issue(
					[...path, "tags"],
					"invalid_option",
					'"tags" must be distinct, non-empty strings.',
				),
			);
		}
	}
}

/** Checks one `useCases` declaration: metadata, references and the steps. */
export function checkUseCase(
	decl: Decl,
	scope: Scope,
	inline: InlineChecker,
	issues: SpecIssue[],
	/** Told what is valid, but most likely not what its author meant. */
	warn?: (message: string, at: Path) => void,
): void {
	const path: Path = ["useCases", decl.name];
	const { spec } = decl;
	if (isProbeKind(spec.generic)) {
		checkMetadata(spec, path, issues);
		checkProbe(spec, path, issues);
		return;
	}
	if (isGeneric(spec)) {
		checkGenericUseCase(decl, scope, issues);
		return;
	}
	const allowed = [
		"description",
		"tags",
		"deprecated",
		"presentation",
		"route",
		"access",
		"idempotent",
		"limits",
		"live",
		"versioned",
		"parts",
		"input",
		"response",
		"context",
		"flags",
		"dependencies",
		"errors",
		"implementation",
	];
	for (const key of Object.keys(spec)) {
		if (!allowed.includes(key)) {
			issues.push(
				issue(
					[...path, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: ${allowed.join(", ")}.`,
					{ name: key, among: allowed },
				),
			);
		}
	}
	checkMetadata(spec, path, issues);

	const blueprint = (key: "input" | "response" | "context" | "parts") => {
		if (spec[key] === undefined) {
			if (key === "input" || key === "response") {
				issues.push(
					issue(
						[...path, key],
						"invalid_blueprint",
						`"${key}" is required: a blueprint name or { "fields": {...} }.`,
					),
				);
			}
			return undefined;
		}
		return checkBlueprintRef(spec[key], [...path, key], scope, inline, issues);
	};
	const input = blueprint("input");
	const listResponse =
		spec.response !== undefined && isListResponseSpec(spec.response);
	if (listResponse) {
		checkListResponse(spec.response, [...path, "response"], inline, issues);
	}
	const response = listResponse ? undefined : blueprint("response");
	const context = blueprint("context");
	blueprint("parts");
	checkParts(spec, path, issues);
	const fieldsOf = (
		ref: BlueprintRef | undefined,
	): Readonly<Record<string, Field>> | undefined => {
		if (!ref) return undefined;
		return (
			(ref.kind === "inline" ? ref.fields : fieldsOfDecl(ref.decl)) ?? undefined
		);
	};
	const inputFields = fieldsOf(input);
	const contextFields = fieldsOf(context);
	const responseFields = fieldsOf(response);
	const known = {
		...(inputFields ? { input: Object.keys(inputFields) } : {}),
		...(listResponse
			? { response: [], listResponse: true }
			: responseFields
				? { response: Object.keys(responseFields) }
				: {}),
		...(context === undefined
			? { context: [] }
			: contextFields
				? { context: Object.keys(contextFields) }
				: {}),
	};
	if (spec.route !== undefined) {
		checkRoute(spec.route, [...path, "route"], known, issues);
	}
	if (spec.access !== undefined) {
		checkAccess(spec.access, [...path, "access"], known, issues);
		checkTenantAccess(decl, scope, issues);
	}
	checkIdempotent(spec, path, scope, [inputFields, contextFields], issues);
	checkLimits(
		spec,
		path,
		scope,
		{
			...(inputFields ? { input: inputFields } : {}),
			contexts: contextsOf(
				decl.name,
				{ declared: spec.context !== undefined, fields: contextFields },
				scope,
			),
		},
		issues,
	);
	checkLive(
		spec,
		path,
		scope,
		inputFields ? { input: inputFields } : {},
		issues,
	);
	checkVersioned(spec, path, inputFields, issues);

	const dependencies = checkDependencies(
		decl,
		spec.dependencies,
		[...path, "dependencies"],
		scope,
		issues,
	);

	// A contract runs nothing, so it depends on nothing; a context that is
	// not valid is reported on its own.
	if (
		spec.implementation !== undefined &&
		(spec.context === undefined || contextFields !== undefined)
	) {
		checkScopeContext(decl, dependencies, contextFields, scope, issues);
	}

	// errors
	const errors: string[] = [];
	if (spec.errors !== undefined) {
		if (
			!Array.isArray(spec.errors) ||
			!spec.errors.every((item) => typeof item === "string")
		) {
			issues.push(
				issue(
					[...path, "errors"],
					"invalid_option",
					'"errors" must be an array of exception names, a core exception by its name alone: ["PostNotFound", "RepositoryUniqueViolation"].',
				),
			);
		} else {
			for (const [index, name] of (spec.errors as string[]).entries()) {
				const here = [...path, "errors", index];
				if (!isKnownException(name, scope)) {
					issues.push(
						issue(
							here,
							"unknown_exception",
							`"${name}" is not a declared exception nor one exported by @afora/core (see afora_catalog coreExceptions).`,
							{ name, among: exceptionNames(scope) },
						),
					);
				} else if (errors.includes(name)) {
					issues.push(
						issue(here, "duplicate_error", `"${name}" is listed twice.`),
					);
				} else errors.push(name);
			}
		}
	}

	// implementation
	const implementation = spec.implementation;
	const implPath = [...path, "implementation"];
	if (implementation === undefined) {
		// A contract: what a client calls. It runs nothing, so it has nothing to run with.
		for (const key of ["context", "dependencies", "flags", "limits"] as const) {
			if (spec[key] !== undefined) {
				issues.push(
					issue(
						[...path, key],
						"contract_only",
						`A use case without "implementation" is a contract, which has no "${key}": add its implementation, or remove "${key}".`,
					),
				);
			}
		}
		return;
	}
	if (!isObject(implementation)) {
		issues.push(
			issue(
				implPath,
				"invalid_implementation",
				'"implementation" is { "steps": [...] } or { "import": "./file.ts#Class" }.',
			),
		);
		return;
	}
	if (isImportObject(implementation)) {
		checkImport(implementation, implPath, issues);
		if (scope.decls.has(`${decl.name}Base`)) {
			issues.push(
				issue(
					implPath,
					"name_collision",
					`"${decl.name}Base" is the generated base of "${decl.name}" and is already a declaration.`,
				),
			);
		}
		return;
	}
	for (const key of Object.keys(implementation)) {
		if (key !== "steps") {
			issues.push(
				issue(
					[...implPath, key],
					"unknown_key",
					`"${key}" is not valid here. Valid keys: steps (or import).`,
				),
			);
		}
	}
	const flags = flagFieldsOf(spec, scope);
	checkSteps(implementation.steps, implPath, {
		scope,
		roots: rootTypesOf(inputFields, contextFields, dependencies, flags),
		// Told at the response, when it is wrong.
		response: issues.some((one) => isWithin(one.path, [...path, "response"]))
			? UNKNOWN
			: typeOfSpec(spec.response),
		hasContext: context !== undefined,
		hasFlags: flags !== undefined,
		dependencies,
		given: spec.dependencies,
		errors,
		issues,
		inline,
		...(warn && { warn }),
	});
}

/** Whether a use case is a contract: written here, with no `implementation`. */
export function isContractUseCase(decl: Decl): boolean {
	return (
		decl.kind === "useCase" &&
		!isGeneric(decl.spec) &&
		decl.spec.implementation === undefined
	);
}

export const PRIMITIVE_SCHEMAS = new Set([
	"string",
	"number",
	"integer",
	"boolean",
]);

/** The keys of a record or entity besides its fields: identity keys and those of its plugins. */
export function followedKeysOf(decl: Decl): string[] {
	return [
		...(decl.kind === "entity" ? identityKeysOf(decl.spec) : []),
		...(Array.isArray(decl.spec.plugins)
			? decl.spec.plugins.flatMap((name) =>
					typeof name === "string" ? (recordPlugin(name)?.keys ?? []) : [],
				)
			: []),
	];
}

/** Whether `path` is `outer`, or leads into it. */
const isWithin = (path: Path, outer: Path): boolean =>
	outer.every((segment, index) => path[index] === segment);

interface StepsContext {
	readonly scope: Scope;
	/** The types of what every use case may read. */
	readonly roots: ReadonlyMap<string, StepType>;
	/** What it returns. */
	readonly response: StepType;
	readonly hasContext: boolean;
	/** Whether it declares `flags`, which `$flags` then reads. */
	readonly hasFlags: boolean;
	readonly dependencies: ReadonlyMap<string, Decl>;
	/** The `dependencies` as the use case writes them: a service is no declaration. */
	readonly given: unknown;
	readonly errors: readonly string[];
	readonly issues: SpecIssue[];
	readonly inline: InlineChecker;
	readonly warn?: (message: string, at: Path) => void;
}

function checkSteps(steps: unknown, implPath: Path, ctx: StepsContext): void {
	const { issues } = ctx;
	const stepsPath = [...implPath, "steps"];
	if (!Array.isArray(steps) || steps.length === 0) {
		issues.push(
			issue(
				stepsPath,
				"missing_return",
				'"steps" must be a non-empty list ending in { "return": ... }.',
			),
		);
		return;
	}
	if (!checkList(steps, stepsPath, new StepNames(), new Set(), 0, ctx)) {
		issues.push(
			issue(
				[...stepsPath, steps.length],
				"missing_return",
				"The steps must end with return.",
			),
		);
	}
}

/**
 * Checks a list of steps at `listPath`, adding to `bound` the names it binds,
 * and gives whether it always returns. `depth` is how long its path is from
 * the steps of the use case, 0 for these.
 */
function checkList(
	steps: readonly unknown[],
	listPath: Path,
	bound: StepNames,
	/** The names of the `run` steps so far, unique in the use case. */
	runs: Set<string>,
	depth: number,
	ctx: StepsContext,
): boolean {
	const { scope, issues } = ctx;
	let returned = false;

	for (const [index, step] of steps.entries()) {
		const here = [...listPath, index];
		let seen = bound;
		const told = issues.length;
		/** What an `each` collects. */
		let collected: StepType | undefined;
		const fail = (
			code: string,
			message: string,
			/** The field of the step, or the path in it. */
			key?: string | Path,
			meant?: Parameters<typeof issue>[3],
		): void => {
			issues.push(issue(key ? here.concat(key) : here, code, message, meant));
		};
		/** Checks an expression at `field` of the step, each issue where it is in the tree. */
		const checkCondition = (expression: unknown, field: Path): void =>
			checkExpression(expression, {
				reference: (text, path) => {
					checkReference(text, [...field, ...path]);
				},
				operand: (value, path) =>
					checkOrdered(value, [...field, ...path], {
						...ctx,
						names: seen,
						fail,
					}),
				issue: (code, message, path) =>
					fail(code, message, [...field, ...path]),
			});

		const checkReference = (
			text: string,
			key: string | Path,
			names: StepNames = bound,
		): void => {
			const reference = parseReference(text);
			if (!reference) {
				fail("invalid_reference", `"${text}" is not a valid reference.`, key);
				return;
			}
			const { root, path } = reference;
			const first = path[0];
			/** Tells the segment of the path that names nothing, if any. */
			const checkPath = (holder: string): void => {
				const type = typeOfReference(text, { ...ctx, names });
				if (!("missing" in type)) return;
				const { missing, depth, among } = type;
				fail(
					"unknown_key",
					`"${text}" names "${missing}", which ${holder}.`,
					key,
					referenceMeant(
						text,
						`$${[root, ...path.slice(0, depth)].join(".")}.`,
						missing,
						among,
					),
				);
			};
			if (root === "input" || root === "context") {
				if (root === "context" && !ctx.hasContext) {
					fail(
						"invalid_reference",
						`"${text}" uses $context, but the use case declares no context.`,
						key,
					);
					return;
				}
				checkPath(`the ${root} does not declare`);
				return;
			}
			if (root === "env") {
				if (
					first === undefined ||
					ctx.dependencies.get(first)?.kind !== "environment"
				) {
					fail(
						"unknown_dependency",
						`"${text}" must name an environment dependency.`,
						key,
						first === undefined
							? undefined
							: referenceMeant(
									text,
									"$env.",
									first,
									[...ctx.dependencies]
										.filter(([, decl]) => decl?.kind === "environment")
										.map(([name]) => name),
								),
					);
				} else checkPath(`"${first}" does not declare`);
				return;
			}
			// The flags of the use case, unless an earlier step binds the name.
			if (root === "flags" && ctx.hasFlags && !names.has(root)) {
				if (first === undefined) {
					fail("unknown_key", `"${text}" must name a flag.`, key);
				} else checkPath("the use case does not declare in flags");
				return;
			}
			// The delivery the call runs for, unless an earlier step binds the name.
			if (root === "delivery" && !names.has(root)) {
				if (path.length !== 1 || (first !== "id" && first !== "attempt")) {
					fail(
						"unknown_key",
						`"${text}" must be $delivery.id or $delivery.attempt.`,
						key,
					);
				}
				return;
			}
			if (root === "now") {
				if (first !== undefined) {
					fail(
						"unknown_key",
						`"${text}" must be $now, a text with no keys.`,
						key,
					);
				}
				return;
			}
			if (RESERVED_NAMES.includes(root)) {
				fail("invalid_reference", `"${root}" is reserved.`, key);
				return;
			}
			if (!names.has(root)) {
				fail(
					"unbound_reference",
					`"${text}" uses "${root}", which no earlier step binds.`,
					key,
					referenceMeant(text, "$", root, [
						...names.keys(),
						"input",
						...(ctx.hasContext ? ["context"] : []),
						"env",
						"now",
					]),
				);
				return;
			}
			checkPath(`"${root}" does not have`);
		};
		const checkValue = (value: unknown, key: string): void =>
			walkValue(
				value,
				(text, path) => checkReference(text, [key, ...path]),
				(code, text, path) =>
					fail(
						code,
						code === "invalid_reference"
							? `"${text}" is not a valid reference.`
							: `${key} must hold only JSON values and references.`,
						[key, ...path],
					),
				(expression, path) => checkCondition(expression, [key, ...path]),
			);
		const checkArgs = (args: unknown): void => {
			if (args === undefined) return;
			if (typeof args === "string" && args.startsWith("$")) {
				checkReference(args, "args");
				return;
			}
			if (!Array.isArray(args)) {
				fail(
					"invalid_step",
					"args must be a list of values or a reference to one.",
					"args",
				);
				return;
			}
			checkValue(args, "args");
		};
		const checkTarget = (
			target: unknown,
			key: string,
			names: StepNames = bound,
		): void => {
			if (typeof target !== "string" || !target.startsWith("$")) {
				fail("invalid_reference", `${key} must be a reference.`, key);
				return;
			}
			checkReference(target, key, names);
		};
		const repository = (key: unknown, action: string, field: string): void => {
			const dependency =
				typeof key === "string" ? ctx.dependencies.get(key) : undefined;
			if (dependency?.kind !== "repository") {
				fail(
					"unknown_dependency",
					`"${String(key)}" is not a repository dependency.`,
					field,
				);
				return;
			}
			// Told once, at the repository.
			if (dependency.spec.actions === undefined) return;
			const actions = Array.isArray(dependency.spec.actions)
				? dependency.spec.actions
				: [];
			if (!actions.includes(action)) {
				fail(
					"unknown_action",
					`The repository "${String(key)}" (${dependency.name}) has no "${action}" action.`,
					field,
					{
						name: action.slice(action.indexOf(".") + 1),
						among: actions.filter(
							(name): name is string => typeof name === "string",
						),
					},
				);
			}
		};

		/** Checks the lists of a `cases` step, each in a scope of its own, and gives whether every way through it returns; `undefined` when they are malformed. */
		const checkCases = (
			step: Readonly<Record<string, unknown>>,
		): boolean | undefined => {
			const { of } = step;
			const byValue = of !== undefined;
			if (byValue && (!isObject(of) || Object.keys(of).length === 0)) {
				fail(
					"invalid_step",
					"cases.of must hold a list of steps by value.",
					"of",
				);
				return undefined;
			}
			if (
				byValue
					? step.present !== undefined || step.absent !== undefined
					: step.default !== undefined ||
						(step.present === undefined && step.absent === undefined)
			) {
				fail(
					"invalid_step",
					'cases takes "of", with an optional "default", or "present" and "absent", or one of these two.',
				);
				return undefined;
			}
			if (isObject(of) && Object.hasOwn(of, "__proto__")) {
				fail("invalid_step", '"__proto__" cannot be a case.', "of");
				return undefined;
			}
			if (depth + 1 > MAX_NESTING) {
				fail("invalid_step", "The lists of steps are nested too deep.");
				return undefined;
			}
			const named: [Path, unknown][] = [
				...Object.entries(isObject(of) ? of : {}).map(
					([name, list]): [Path, unknown] => [["of", name], list],
				),
				...["default", "present", "absent"]
					.filter((field) => step[field] !== undefined)
					.map((field): [Path, unknown] => [[field], step[field]]),
			];
			let malformed = false;
			const ends: StepNames[] = [];
			for (const [path, list] of named) {
				if (!Array.isArray(list)) {
					fail("invalid_step", "A case must be a list of steps.", path);
					malformed = true;
					continue;
				}
				const names = seen.copy();
				if (path[0] === "present") names.found(step.cases);
				const inner = depth + 1 + path.length;
				// What a list that returns binds is never read after it.
				if (!checkList(list, [...here, ...path], names, runs, inner, ctx)) {
					ends.push(names);
				}
			}
			// With no list for some value, nothing is bound for it.
			const total = byValue
				? step.default !== undefined
				: step.present !== undefined && step.absent !== undefined;
			if (!total) {
				const rest = seen.copy();
				// Left out, "present" is a list with no steps.
				if (!byValue && step.present === undefined) rest.found(step.cases);
				ends.push(rest);
			}
			if (step.when !== undefined) ends.push(bound.copy());
			bound.keepCommon(ends, scope);
			return malformed ? undefined : ends.length === 0;
		};

		/** Checks the steps of an `each`, in a scope of their own with the item. */
		const checkEach = (step: Readonly<Record<string, unknown>>): void => {
			const { item, collect, limit } = step;
			if (
				!isStepName(item) ||
				RESERVED_NAMES.includes(item) ||
				item === "delivery" ||
				bound.has(item) ||
				item === step.as
			) {
				fail("invalid_step_name", nameReason(item), "item");
			}
			if (
				limit !== undefined &&
				!(Number.isSafeInteger(limit) && (limit as number) > 0)
			) {
				fail("invalid_step", "each.limit must be a positive integer.", "limit");
			}
			if ((collect === undefined) !== (step.as === undefined)) {
				fail(
					"invalid_step",
					'each takes "collect" and "as" together: what each run gives, and the name of the list of them.',
				);
			}
			if (!Array.isArray(step.steps) || step.steps.length === 0) {
				fail("invalid_step", "each.steps must be a list of steps.", "steps");
				return;
			}
			if (depth + 1 > MAX_NESTING) {
				fail("invalid_step", "The lists of steps are nested too deep.");
				return;
			}
			const names = seen.copy();
			if (typeof item === "string") {
				const list = typeOfValueAt(step.each, { ...ctx, names });
				names.set(item, list.list ? itemOf(list) : UNKNOWN);
			}
			const path = [...here, "steps"];
			checkList(step.steps, path, names, runs, depth + 2, ctx);
			// Read where the steps end, not where they start.
			if (collect === undefined) return;
			checkTarget(collect, "collect", names);
			collected = listOfType(typeOfValueAt(collect, { ...ctx, names }));
		};

		if (!isObject(step)) {
			fail("unknown_step", "A step must be an object.");
			continue;
		}
		const kinds = STEP_KINDS.filter((kind) => isStepOf(step, kind));
		if (kinds.length !== 1) {
			fail(
				"unknown_step",
				kinds.length === 0
					? `Unknown step; expected one of ${STEP_KINDS.join(", ")}.`
					: `A step has one kind, found ${kinds.join(" and ")}.`,
				undefined,
				kinds.length === 0
					? {
							// The key that names the kind, misspelt: the one close to a kind.
							name: Object.keys(step).find(
								(key) => suggestionOf(key, STEP_KINDS) !== undefined,
							),
							among: STEP_KINDS,
						}
					: undefined,
			);
			continue;
		}
		const kind = kinds[0] as StepKind;
		const byExpression = kind === "ensure" && isObject(step.ensure);
		const shape = (
			byExpression
				? ENSURE_EXPRESSION
				: (changeShapeOf(step) ?? STEP_SHAPES[kind])
		) as {
			readonly required: readonly string[];
			readonly optional: readonly string[];
		};
		let shapeOk = true;
		for (const key of shape.required) {
			if (!Object.hasOwn(step, key) || step[key] === undefined) {
				fail("invalid_step", `A ${kind} step needs "${key}".`);
				shapeOk = false;
			}
		}
		for (const key of Object.keys(step)) {
			if (
				key !== "when" &&
				!((key === "catch" || key === "retry") && CALLING_STEPS.has(kind)) &&
				!shape.required.includes(key) &&
				!shape.optional.includes(key)
			) {
				fail("invalid_step", `A ${kind} step has no "${key}".`, key);
				shapeOk = false;
			}
		}
		if (!shapeOk) {
			if (kind === "ensure") bound.found(step.value);
			// Said once: not also that the list has no return.
			if (kind === "return" || kind === "cases" || kind === "try") {
				returned = true;
			}
			continue;
		}
		// What the condition of the step finds to exist does, in the step.
		if (step.when !== undefined) {
			seen = bound.copy();
			seen.holds(step.when);
			checkCondition(step.when, ["when"]);
		}
		const report = {
			errors: ctx.errors,
			isKnown: (name: string) => isKnownException(name, scope),
			fail,
		};
		if (step.catch !== undefined && kind !== "try") {
			checkCatch(step.catch, report);
		}
		if (step.retry !== undefined) checkRetry(step.retry, report);
		const as = step.as;
		if (as === "delivery" && depth > 0) {
			fail(
				"invalid_step_name",
				'"delivery" cannot be bound in a nested list.',
				"as",
			);
		}
		if (as !== undefined) {
			if (!isStepName(as) || RESERVED_NAMES.includes(as) || bound.has(as)) {
				fail("invalid_step_name", nameReason(as), "as");
			}
		}
		switch (kind) {
			case "find": {
				const target = step.find;
				const parts = typeof target === "string" ? target.split(".") : [];
				const [repo, action] = parts;
				if (parts.length !== 2 || !repo || !action) {
					fail("invalid_step", 'find must be "<repository>.<action>".', "find");
				} else if (WRITE_ACTIONS.has(action) || isManyKind(action)) {
					fail("write_in_find", `find cannot call "${action}".`, "find");
				} else if (action === "forEachPage") {
					fail(
						"unknown_action",
						'"forEachPage" runs a function on each page and cannot be a step; call it from a use case written in TypeScript.',
						"find",
					);
				} else if (!READ_ACTION.test(action)) {
					fail("unknown_action", `"${action}" is not a read action.`, "find");
				} else repository(repo, action, "find");
				checkArgs(step.args);
				if (action === "search") {
					const wrong = searchArgsProblem(step.args);
					if (wrong) fail("invalid_args", wrong, "args");
				}
				if (step.include !== undefined) {
					checkInclude(step, {
						dependencies: ctx.dependencies,
						scope,
						keysOf: entityKeysOf,
						fail,
					});
					checkValue(step.include, "include");
				}
				if (step.lock !== undefined) {
					const refused = lockRefusal(step.lock, action, step.args);
					if (refused) fail("invalid_lock", refused, "lock");
				} else if (locksInArgs(action, step.args)) {
					fail(
						"invalid_lock",
						'Write "lock": true beside args, not in it.',
						"args",
					);
				} else if (hasWrongOption(action, step.args)) {
					issues.push(
						issue(
							[...here, "args", 1],
							"invalid_args",
							`"${action}" takes one value in args, that of its key. Query options such as "withDeleted" are of findMany, which takes the key in "where".`,
						),
					);
				}
				const queryOptions =
					parts.length === 2 && action
						? QUERY_ACTION_OPTIONS[action]
						: undefined;
				const repoDep =
					parts.length === 2 && repo ? ctx.dependencies.get(repo) : undefined;
				if (
					queryOptions &&
					repoDep?.kind === "repository" &&
					Array.isArray(step.args)
				) {
					const entity =
						typeof repoDep.spec.entity === "string"
							? scope.decls.get(repoDep.spec.entity)
							: undefined;
					const entityKeys =
						entity?.kind === "entity" ? entityKeysOf(entity) : undefined;
					const at = queryAt(action);
					if (step.args.length > at + 1) {
						issues.push(
							issue(
								[...here, "args"],
								"invalid_args",
								`"${action}" takes at most one query argument, got ${step.args.length}.`,
							),
						);
					} else if (step.args.length === at + 1) {
						const query = step.args[at];
						if (!isRef(query)) {
							if (!isObject(query)) {
								issues.push(
									issue(
										[...here, "args", at],
										"invalid_args",
										`"${action}" expects a query object (options: ${queryOptions.join(", ")}).`,
									),
								);
							} else {
								for (const [key, val] of Object.entries(query)) {
									const optionPath = [...here, "args", at, key];
									if (!queryOptions.includes(key)) {
										if (entityKeys?.includes(key)) {
											// Direct object: Levenshtein distance in `issue()` would not match a field name to "where".
											issues.push({
												path: optionPath,
												code: "unknown_query_option",
												message: `"${key}" is not a query option of "${action}"; it is a field of "${entity?.name}". Put field filters under "where".`,
												suggestion: "where",
											});
										} else {
											issues.push(
												issue(
													optionPath,
													"unknown_query_option",
													`"${key}" is not a query option of "${action}". Valid options: ${queryOptions.join(", ")}.`,
													{ name: key, among: queryOptions },
												),
											);
										}
										continue;
									}
									if (isRef(val)) continue;
									if (key === "where") {
										if (!isObject(val)) {
											issues.push(
												issue(
													optionPath,
													"invalid_args",
													'"where" must be an object.',
												),
											);
										} else if (entityKeys) {
											for (const { key: whereKey, path: at } of keysOfWhere(
												val,
												entityKeys,
												(message, wrongAt) =>
													issues.push(
														issue(
															[...optionPath, ...wrongAt],
															"invalid_where",
															message,
														),
													),
											)) {
												if (!entityKeys.includes(whereKey)) {
													issues.push(
														issue(
															[...optionPath, ...at],
															"unknown_key",
															`"${whereKey}" is not a key of "${entity?.name}".`,
															{ name: whereKey, among: entityKeys },
														),
													);
												}
											}
										}
									} else if (key === "limit" || key === "offset") {
										const min =
											key === "limit" && action === "findCursor" ? 1 : 0;
										if (
											typeof val !== "number" ||
											!Number.isSafeInteger(val) ||
											val < min
										) {
											issues.push(
												issue(
													optionPath,
													"invalid_args",
													`Expected ${min === 1 ? "a positive" : "a nonnegative"} integer for "${key}".`,
												),
											);
										}
									} else if (
										key === "withDeleted" ||
										key === "withExpired" ||
										key === "excerpts"
									) {
										if (typeof val !== "boolean") {
											issues.push(
												issue(
													optionPath,
													"invalid_args",
													`Expected "${key}" to be a boolean.`,
												),
											);
										}
									} else if (key === "orderBy") {
										if (!Array.isArray(val)) {
											issues.push(
												issue(
													optionPath,
													"invalid_args",
													'Expected "orderBy" to be an array.',
												),
											);
										} else {
											for (const [orderIndex, order] of val.entries()) {
												if (isRef(order)) continue;
												const orderPath = [...optionPath, orderIndex];
												if (
													!isObject(order) ||
													typeof order.key !== "string" ||
													Object.keys(order).some(
														(k) => k !== "key" && k !== "direction",
													)
												) {
													issues.push(
														issue(
															orderPath,
															"invalid_args",
															'Expected an order with "key" and optional "direction".',
														),
													);
													continue;
												}
												if (entityKeys && !entityKeys.includes(order.key)) {
													issues.push(
														issue(
															[...orderPath, "key"],
															"unknown_key",
															`"${order.key}" is not a key of "${entity?.name}".`,
															{ name: order.key, among: entityKeys },
														),
													);
												}
												if (
													entity?.kind === "entity" &&
													sensitiveOrderKeysOf(entity, scope).has(order.key)
												) {
													issues.push(
														issue(
															[...orderPath, "key"],
															"invalid_args",
															sensitiveOrder(order.key),
														),
													);
												}
												if (
													order.direction !== undefined &&
													!isRef(order.direction) &&
													order.direction !== "asc" &&
													order.direction !== "desc"
												) {
													issues.push(
														issue(
															[...orderPath, "direction"],
															"invalid_args",
															'Expected order direction "asc" or "desc".',
														),
													);
												}
											}
										}
									}
								}
							}
						}
					}
				}
				break;
			}
			case "ensure": {
				if (byExpression) checkCondition(step.ensure, ["ensure"]);
				else if (!ENSURE_KIND_NAMES.includes(step.ensure as string)) {
					fail(
						"invalid_step",
						`ensure must be one of ${ENSURE_KIND_NAMES.join(", ")}, or an expression.`,
						"ensure",
						{ name: step.ensure, among: ENSURE_KIND_NAMES },
					);
				}
				const compares = COMPARE_KINDS.has(step.ensure as string);
				if (compares && step.other === undefined) {
					fail("invalid_step", `ensure "${step.ensure}" needs other.`);
				}
				if (!compares && step.other !== undefined) {
					fail(
						"invalid_step",
						`ensure "${String(step.ensure)}" has no other.`,
						"other",
					);
				}
				const name = errorNameOf(step.error);
				if (name === undefined || !isKnownException(name, scope)) {
					fail(
						"unknown_exception",
						'ensure.error must name a declared exception or a core one (a string, or { "core": "Name" }).',
						"error",
						// Only what passes: an exception the use case lists in its errors.
						{ name, among: ctx.errors },
					);
				} else if (!ctx.errors.includes(name)) {
					fail(
						"undeclared_error",
						`ensure.error "${name}" must be listed in the use case's errors.`,
						"error",
					);
				}
				if (!byExpression) checkValue(step.value, "value");
				if (step.ensure === "holds") {
					const held =
						isObject(step.value) && Object.hasOwn(step.value, "literal")
							? step.value.literal
							: step.value;
					// What a literal holds is data, even in the shape of a computed value.
					if (
						!isComputedValue(step.value) &&
						(typeof held !== "string" || held === "")
					) {
						fail(
							"invalid_step",
							'ensure "holds" takes a scope: a text, or a reference to one.',
							"value",
						);
					}
				}
				if (step.other !== undefined) checkValue(step.other, "other");
				if (step.details !== undefined) checkValue(step.details, "details");
				break;
			}
			case "build": {
				const target =
					typeof step.build === "string"
						? scope.decls.get(step.build)
						: undefined;
				if (target?.kind !== "record" && target?.kind !== "entity") {
					fail(
						"invalid_class",
						"build must name a declared record or entity.",
						"build",
					);
				}
				const values = step.values;
				if (
					!(typeof values === "string" && values.startsWith("$")) &&
					!isObject(values)
				) {
					fail(
						"invalid_step",
						"build.values must be a mapping or a reference.",
						"values",
					);
				}
				checkValue(values, "values");
				break;
			}
			case "change": {
				checkTarget(step.change, "change");
				const known = recordOf(
					typeOfValueAt(step.change, { ...ctx, names: seen }),
					scope,
				);
				checkChangeStep(
					step,
					known && { decl: known, keys: changeKeysOf(known) },
					scope,
					fail,
				);
				const source = changeSourceOf(step);
				checkValue(step[source], source);
				break;
			}
			case "invoke": {
				checkTarget(step.invoke, "invoke");
				if (typeof step.method !== "string" || step.method === "") {
					fail("invalid_step", "invoke.method must be a string.", "method");
				}
				checkArgs(step.args);
				break;
			}
			case "create":
			case "update":
			case "delete":
			case "restore": {
				repository(step[kind], kind, kind);
				checkValue(step.value, "value");
				break;
			}
			case "increment": {
				repository(step.increment, kind, kind);
				const target =
					typeof step.increment === "string"
						? ctx.dependencies.get(step.increment)
						: undefined;
				checkIncrement(
					step,
					target?.kind === "repository" ? target : undefined,
					scope,
					fail,
					checkValue,
				);
				break;
			}
			case "patch": {
				repository(step.patch, kind, kind);
				const target =
					typeof step.patch === "string"
						? ctx.dependencies.get(step.patch)
						: undefined;
				checkPatchStep(
					step,
					target?.kind === "repository" ? target : undefined,
					scope,
					entityKeysOf,
					fail,
					checkValue,
				);
				break;
			}
			case "patchMany":
			case "incrementMany":
			case "deleteMany": {
				repository(step[kind], kind, kind);
				const target =
					typeof step[kind] === "string"
						? ctx.dependencies.get(step[kind])
						: undefined;
				checkManyStep(
					kind,
					step,
					target?.kind === "repository" ? target : undefined,
					{
						scope,
						keysOf: entityKeysOf,
						fail,
						checkValue,
					},
				);
				break;
			}
			case "call": {
				if (
					typeof step.call !== "string" ||
					ctx.dependencies.get(step.call)?.kind !== "useCase"
				) {
					fail(
						"unknown_dependency",
						`"${String(step.call)}" is not a use case dependency.`,
						"call",
					);
				}
				checkValue(step.input, "input");
				break;
			}
			case "service":
				checkServiceStep(step.service, ctx.given, scope, fail);
				checkArgs(step.args);
				break;
			case "enqueue":
				checkEnqueue(step, scope, fail, checkValue);
				break;
			case "run": {
				const runName = step.run;
				if (!isStepName(runName) || runs.has(runName)) {
					fail(
						"invalid_step_name",
						typeof runName === "string" && runs.has(runName)
							? `Another run is named "${runName}": give this one a name of its own. It does not have to be the name of the function.`
							: `run "${String(runName)}" must be an identifier.`,
						"run",
					);
				} else runs.add(runName);
				if (!isObject(step.fn) || !isImportObject(step.fn)) {
					fail(
						"invalid_import",
						'run.fn must be { "import": "./file.ts#function" }.',
						"fn",
					);
				} else {
					checkImport(step.fn, [...here, "fn"], issues);
				}
				checkArgs(step.args);
				if (
					step.params === undefined &&
					step.args !== undefined &&
					!(Array.isArray(step.args) && step.args.length === 0)
				) {
					fail(
						"run_without_params",
						'run with "args" needs "params": a blueprint whose keys match the args by position, so they are checked before the function runs.',
						"args",
					);
				}
				if (step.returns !== undefined)
					ctx.inline({ returns: step.returns }, here);
				if (step.params !== undefined) {
					const ref = checkBlueprintRef(
						step.params,
						[...here, "params"],
						scope,
						ctx.inline,
						issues,
					);
					const fields =
						ref &&
						(ref.kind === "inline" ? ref.fields : fieldsOfDecl(ref.decl));
					const declared = fields ? Object.keys(fields).length : undefined;
					const given =
						step.args === undefined
							? 0
							: Array.isArray(step.args)
								? step.args.length
								: undefined;
					if (
						declared !== undefined &&
						given !== undefined &&
						declared !== given
					) {
						fail(
							"invalid_args",
							`run.params declares ${declared} parameter(s), args gives ${given}.`,
							"params",
						);
					}
				}
				break;
			}
			case "return": {
				checkValue(step.return, "return");
				if (step.when !== undefined) break;
				returned = true;
				if (index !== steps.length - 1) {
					fail(
						"misplaced_return",
						"return must be the last step, exactly once, unless it has a when.",
					);
				}
				break;
			}
			case "each": {
				checkTarget(step.each, "each");
				checkEach(step);
				break;
			}
			case "cases": {
				checkTarget(step.cases, "cases");
				const ends = checkCases(step);
				// Malformed, that is said once: not also that the list has no return.
				returned = ends !== false;
				if (ends === true && index !== steps.length - 1) {
					fail(
						"misplaced_return",
						"Every case returns, so no step after them runs.",
					);
				}
				break;
			}
			case "try": {
				if (depth + 1 > MAX_NESTING) {
					fail("invalid_step", "The lists of steps are nested too deep.");
					returned = true;
					break;
				}
				const ends = checkTry(step, {
					fail,
					bound,
					seen,
					scope,
					checkCondition,
					refusedName: (name) =>
						!isStepName(name) ||
						RESERVED_NAMES.includes(name) ||
						name === "delivery" ||
						bound.has(name)
							? nameReason(name)
							: undefined,
					checkList: (list, path, names) =>
						checkList(
							list,
							[...here, ...path],
							names,
							runs,
							depth + 1 + path.length,
							ctx,
						),
				});
				// As for cases.
				returned = ends !== false;
				if (ends === true && index !== steps.length - 1) {
					fail(
						"misplaced_return",
						"The try and each catch return, so no step after them runs.",
					);
				}
				break;
			}
		}
		const wrong = issues.slice(told).map(({ path }) => path.slice(here.length));
		// Of a step whose head is wrong nothing is known, nor is it told again.
		const unknown = wrong.some(
			([field]) => field === undefined || field === kind || field === "include",
		);
		const result = unknown
			? UNKNOWN
			: checkStepTypes(kind, step, {
					...ctx,
					names: seen,
					warn: (message, at) => ctx.warn?.(message, [...here, ...at]),
					fail: (code, message, at, meant) => {
						if (!wrong.some((path) => isWithin(path, at) || isWithin(at, path)))
							fail(code, message, at, meant);
					},
				});
		if (typeof as === "string") {
			bound.set(
				as,
				step.when === undefined
					? (collected ?? result)
					: maybeType(collected ?? result),
			);
		}
		if (step.when === undefined) {
			if (step.ensure === "exists" || (kind === "ensure" && unknown))
				bound.found(step.value);
			else if (byExpression) bound.holds(step.ensure);
		} else if (kind === "return") bound.fails(step.when);
	}
	return returned;
}

/**
 * Checks the `versioned` of a written use case at `path`: a boolean, true
 * only on a contract whose input has the key `version`, when the spec tells.
 */
function checkVersioned(
	spec: Readonly<Record<string, unknown>>,
	path: readonly (string | number)[],
	input: Readonly<Record<string, unknown>> | undefined,
	issues: SpecIssue[],
): void {
	const { versioned } = spec;
	if (versioned === undefined || versioned === false) return;
	const invalid = (message: string) =>
		issues.push(issue([...path, "versioned"], "invalid_versioned", message));
	if (versioned !== true) {
		invalid('"versioned" must be true or false.');
		return;
	}
	if (spec.implementation !== undefined) {
		invalid(
			'Only a contract (a use case without "implementation") declares it: the standard update, delete and restore of a versioned entity take the version by themselves.',
		);
	}
	if (input !== undefined && !Object.hasOwn(input, "version")) {
		invalid(
			'A versioned contract takes the version it expects: its input needs the key "version".',
		);
	}
}
