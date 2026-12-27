import { isAppendOnly } from "../../core/audit/append-only";
import { blueprintBuilderOf } from "../../core/blueprint/blueprint";
import { optionalOf } from "../../core/blueprint/optional";
import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { isVersionedEntityClass } from "../../core/entity/abstract-entity";
import { isEncryptedKey } from "../../core/entity/encrypted";
import { isDeclaredException } from "../../core/exception/exception";
import { hasPlugin } from "../../core/record/plugin";
import { assertVersion } from "../../core/repository/current";
import { findState, type RepositoryState } from "../../core/repository/state";
import { isPublicAccess } from "../../core/use-case/access";
import { UseCaseEntityNotFound } from "../../core/use-case/exceptions";
import { isPlain } from "../../core/use-case/steps/references";
import type { AccessDeclaration } from "../../core/use-case/types/access.interface";
import type {
	UseCaseCompilation,
	UseCaseFieldPlan,
	UseCaseTargetInfo,
} from "../../core/use-case/types/plugin.interface";
import type {
	AnyExceptionClass,
	UseCaseDependency,
} from "../../core/use-case/use-case";
import { Integer } from "../properties/primitives";
import { Identity } from "../record-plugins";

/** A blueprint of the fields given, with no context of properties. */
export const fields = blueprintBuilderOf();

export type Options = Readonly<Record<string, unknown>>;
export type Step = Readonly<Record<string, unknown>>;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const capitalize = (key: string): string =>
	`${key.charAt(0).toUpperCase()}${key.slice(1)}`;

/** A value given in options as a step takes it: a string that starts with `$` is not a reference. */
export function literal(value: unknown): unknown {
	if (typeof value === "string") {
		return value.startsWith("$") ? { literal: value } : value;
	}
	if (Array.isArray(value)) return value.map(literal);
	if (isPlain(value)) {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, literal(item)]),
		);
	}
	return value;
}

/** The option `key`, checked to be one of the `allowed` options of the use case. */
export function checkOptions(
	target: UseCaseTargetInfo,
	options: Options,
	allowed: readonly string[],
): void {
	const known = [...COMMON, ...allowed];
	for (const key of Object.keys(options)) {
		if (!known.includes(key)) {
			target.unavailable(
				`it has no option "${key}" (options: ${known.join(", ")})`,
			);
		}
	}
}

const COMMON = [
	"name",
	"description",
	"tags",
	"deprecated",
	"errors",
	"route",
	"access",
	"idempotent",
	"limits",
	"live",
];

/** The options of the use cases that write: `before`, `after`, `dependencies`, `throws`. */
export const HOOKS = ["before", "after", "dependencies", "throws"] as const;

/** The use cases over one entity that would say whose an account of a provider is. */
const MAKES_IDENTITY = ["Create", "Register", "Restore"];

/** The use cases over one entity that would go around the rules of a team. */
const AROUND_TEAM = ["Create", "Register", "Restore", "Delete"];

/**
 * The members of a team are changed by the use cases of the team, which hold
 * its row and keep an owner; the others read them, or change the keys the
 * application adds, inside one tenant or for the member itself.
 */
function refuseTeamRows(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
): void {
	if (verb === "Restore" && hasPlugin(target.entity, "apiKey")) {
		target.unavailable(
			"its entity is an API key, and one that was deleted never works again: make another with apiKeyCreate",
		);
	}
	if (hasPlugin(target.entity, Identity) && MAKES_IDENTITY.includes(verb)) {
		target.unavailable(
			"its entity has the identity plugin, and whoever makes one chooses the account it signs in to: oauthCallback and oauthLink make it, from what the provider says",
		);
	}
	refuseTeamRelations(target);
	if (hasPlugin(target.entity, "teamInvitation")) {
		refuseInvitationRows(target, verb);
	}
	if (!hasPlugin(target.entity, "teamMember")) return;
	if (AROUND_TEAM.includes(verb)) {
		target.unavailable(
			"its entity has the teamMember plugin: a member is made, given a role and removed by the use cases of its team (teamCreate, teamRole, teamRemove), which keep an owner",
		);
	}
	const { owner } = options;
	if (target.scope?.key === "teamId") return;
	if (isPlain(owner) && owner.key === "memberId") return;
	target.unavailable(
		'its entity has the teamMember plugin, and this repository gives the members of every team: use one with scope: { key: "teamId", context }, or owner: { key: "memberId", context } for the memberships of the caller',
	);
}

/**
 * An entity that holds a member or an invitation gives the whole row, read by
 * the repository of its `relations`: that of one team.
 */
function refuseTeamRelations(target: UseCaseTargetInfo): void {
	const seen = new Set<RepositoryState>();
	const visit = (state: RepositoryState | undefined): void => {
		if (state === undefined || seen.has(state)) return;
		seen.add(state);
		for (const related of state.relations.values()) {
			const plugin = ["teamMember", "teamInvitation"].find((name) =>
				hasPlugin(related.entity, name),
			);
			if (plugin !== undefined && related.scope?.key !== "teamId") {
				target.unavailable(
					`it reaches "${related.name}" by its relations, whose entity has the ${plugin} plugin, and that repository gives the rows of every team: name one with scope: { key: "teamId", context }`,
				);
			}
			visit(related);
		}
	};
	visit(findState(target.repository));
}

/** An invitation is made by `teamInvite`, and read or revoked inside one team. */
function refuseInvitationRows(target: UseCaseTargetInfo, verb: string): void {
	if (AROUND_TEAM.includes(verb) && verb !== "Delete") {
		target.unavailable(
			"its entity has the teamInvitation plugin: teamInvite makes an invitation, and checks the role its caller may give",
		);
	}
	if (target.scope?.key !== "teamId") {
		target.unavailable(
			'its entity has the teamInvitation plugin, and this repository gives the invitations of every team: use one with scope: { key: "teamId", context }, or teamInvitations for those of the caller',
		);
	}
}

/** The name, description, tags, `deprecated`, route, access, `idempotent`, `limits` and `live` of the use case. */
export function metaOf(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
): Pick<
	UseCaseCompilation,
	| "name"
	| "description"
	| "tags"
	| "deprecated"
	| "route"
	| "access"
	| "idempotent"
	| "limits"
	| "live"
> {
	const {
		name,
		description,
		tags,
		deprecated,
		route,
		access,
		idempotent,
		limits,
		live,
	} = options;
	if (name !== undefined && (typeof name !== "string" || name === "")) {
		target.unavailable("the option name must be a non-empty string");
	}
	refuseTeamRows(target, options, verb);
	if (
		isAppendOnly(target.entity) &&
		(!isPlain(access) || isPublicAccess(access as AccessDeclaration))
	) {
		target.unavailable(
			"it reads the audit log, and needs access, not a public one: whoever calls it reads the values of the entities the log tells of",
		);
	}
	return {
		name: (name as string | undefined) ?? `${verb}${target.entityName}`,
		...(description === undefined
			? {}
			: { description: description as string }),
		...(tags === undefined ? {} : { tags: tags as readonly string[] }),
		...(deprecated === undefined ? {} : { deprecated: deprecated as boolean }),
		// Checked by `useCaseOf`, against the input and the response it is given.
		...(route === undefined
			? {}
			: { route: route as UseCaseCompilation["route"] }),
		...(access === undefined
			? {}
			: { access: access as UseCaseCompilation["access"] }),
		...(idempotent === undefined ? {} : { idempotent: idempotent as boolean }),
		...(limits === undefined
			? {}
			: { limits: limits as UseCaseCompilation["limits"] }),
		...(live === undefined ? {} : { live: live as UseCaseCompilation["live"] }),
	};
}

/** The key of the response that holds the entity: the option `as`, `item` by default. */
export function asOf(target: UseCaseTargetInfo, options: Options): string {
	const { as = "item" } = options;
	if (typeof as !== "string" || !IDENTIFIER.test(as)) {
		target.unavailable("the option as must be an identifier");
	}
	return as as string;
}

/** The error of `kind` the options give, else `fallback`. */
export function errorOf(
	target: UseCaseTargetInfo,
	options: Options,
	kind: "notFound" | "conflict" | "invalid" | "owner",
	fallback: AnyExceptionClass,
): AnyExceptionClass {
	const { errors } = options;
	if (errors === undefined) return fallback;
	if (!isPlain(errors)) {
		return target.unavailable(
			"the option errors must be an object of exception classes",
		);
	}
	const given = errors[kind];
	if (given === undefined) return fallback;
	if (!isDeclaredException(given)) {
		return target.unavailable(
			`errors.${kind} must be a class made by exceptionOf`,
		);
	}
	return given as unknown as AnyExceptionClass;
}

/** The list of names an option gives, each a key of the entity. */
export function keysOf(
	target: UseCaseTargetInfo,
	options: Options,
	option: string,
): readonly UseCaseFieldPlan[] {
	const given = options[option];
	if (given === undefined) return [];
	if (!Array.isArray(given) || given.some((key) => typeof key !== "string")) {
		return target.unavailable(`the option ${option} must be a list of keys`);
	}
	return (given as readonly string[]).map((key) => target.field(key));
}

/** The object an option gives, by key of the entity. */
export function valuesOf(
	target: UseCaseTargetInfo,
	options: Options,
	option: string,
): Readonly<Record<string, unknown>> {
	const given = options[option];
	if (given === undefined) return {};
	if (!isPlain(given)) {
		return target.unavailable(`the option ${option} must be an object`);
	}
	for (const key of Object.keys(given)) {
		if (target.field(key).identity) {
			target.unavailable(`${option}.${key} is an identity key`);
		}
	}
	return given;
}

/** Who owns the entity, as the option `owner` says. */
export interface Owner {
	readonly plan: UseCaseFieldPlan;
	/** The key of the context that holds the id of the caller. */
	readonly context: string;
	/** The field of that context key: an id. */
	readonly field: BlueprintField;
	/** The reference to the id of the owner of the entity bound as `item`. */
	readonly reference: string;
}

/**
 * The option `owner: { key?, context }`: `key` (`ownerId` by default) holds
 * the owner, an id or an entity, and `context` names the context key with
 * the id of the caller. `key: "id"` says the entity is the caller itself (a
 * user, an account): its own id is compared with the context; `self: false`
 * refuses it, for a use case that makes the entity.
 */
export function ownerOf(
	target: UseCaseTargetInfo,
	options: Options,
	{ self = true }: { readonly self?: boolean } = {},
): Owner | undefined {
	const { owner } = options;
	if (owner === undefined) return undefined;
	if (
		!isPlain(owner) ||
		typeof owner.context !== "string" ||
		!IDENTIFIER.test(owner.context) ||
		(owner.key !== undefined && typeof owner.key !== "string")
	) {
		return target.unavailable(
			"the option owner must be { key?, context }, context naming a context key",
		);
	}
	const plan = target.field((owner.key as string | undefined) ?? "ownerId");
	if (plan.key === "id") {
		if (!self) {
			target.unavailable(
				'owner.key "id" compares an entity with the caller, so it cannot make one',
			);
		}
		return {
			plan,
			context: owner.context,
			field: plan.field,
			reference: "$item.id",
		};
	}
	if (
		target.scope?.key === plan.key &&
		target.scope.context !== owner.context
	) {
		target.unavailable(
			`owner.key "${plan.key}" is the key of the scope of the repository, which the context key "${target.scope.context}" gives: "${owner.context}" cannot say who owns it`,
		);
	}
	if (plan.identity || plan.optional) {
		target.unavailable(`owner.key "${plan.key}" must be a required key`);
	}
	if (plan.kind === "entity" && plan.related) {
		return {
			plan,
			context: owner.context,
			field: plan.related.blueprint.properties.id as BlueprintField,
			reference: `$item.${plan.key}.id`,
		};
	}
	if (plan.kind !== "property") {
		target.unavailable(`owner.key "${plan.key}" must hold an id or an entity`);
	}
	return {
		plan,
		context: owner.context,
		field: plan.field,
		reference: `$item.${plan.key}`,
	};
}

/** Refuses the key of `plan`, which `use` matches or orders by in the store, when it is encrypted. */
export function assertReadable(
	target: UseCaseTargetInfo,
	key: string,
	use: string,
): void {
	if (!isEncryptedKey(target.entity, key)) return;
	target.unavailable(`${use} "${key}" is encrypted: the store cannot read it`);
}

/** The context blueprint an owner needs, if there is one. */
export function contextOf(
	owner: Owner | undefined,
): Pick<UseCaseCompilation, "context"> {
	return owner
		? { context: fields(() => ({ [owner.context]: owner.field })) }
		: {};
}

/**
 * The steps that load the entity of `$input.id` as `item`, throw `notFound`
 * when there is none, and when it is not the caller's.
 */
export function loadSteps(
	owner: Owner | undefined,
	notFound: AnyExceptionClass,
): Step[] {
	return [
		{ find: "repository.findById", args: ["$input.id"], as: "item" },
		{ ensure: "exists", value: "$item", error: notFound },
		...(owner
			? [
					{
						ensure: "equals",
						value: owner.reference,
						other: `$context.${owner.context}`,
						error: notFound,
					},
				]
			: []),
	];
}

/**
 * The optional input `version` of a use case that changes a versioned entity,
 * and the step that compares it with the one of `item`, loaded and allowed
 * to the caller. Nothing for any other entity.
 */
export function versionOf(target: UseCaseTargetInfo): {
	readonly input: Readonly<Record<string, BlueprintField>>;
	readonly steps: readonly Step[];
	readonly settings: Pick<UseCaseCompilation, "versioned">;
} {
	if (!isVersionedEntityClass(target.entity)) {
		return { input: {}, steps: [], settings: {} };
	}
	return {
		input: { version: optionalOf(Integer) },
		steps: [
			{
				run: "checkVersion",
				fn: (entity: object, expected: number | undefined) =>
					assertVersion(target.repositoryName, entity, expected, true),
				args: ["$item", "$input.version"],
			},
		],
		settings: { versioned: true },
	};
}

type Hook = (args: Readonly<Record<string, unknown>>) => unknown;

/** What `run` gives a function after its args. */
interface RunOptions {
	readonly context: unknown;
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/** What the options `before`, `after`, `dependencies` and `throws` add to a use case. */
export interface Hooks {
	/** The root of the input the steps read: the one given to `hooksOf`, or `$prepared` after `before`. */
	readonly input: string;
	/** The dependencies the options give, joined to those the use case makes. */
	readonly dependencies: Readonly<Record<string, UseCaseDependency>>;
	readonly throws: readonly AnyExceptionClass[];
	/** The step of `before`, if any: it binds `prepared`, the input it gives back or the one it got. */
	before(entity?: string): Step[];
	/** The step of `after`, if any, over the entity written. */
	after(entity: string): Step[];
}

/**
 * The options `before`, `after`, `dependencies` and `throws`, checked: each
 * hook becomes a `run` step, whose function gets `{ input, entity?,
 * dependencies, context }` (the bound dependencies of the call, overrides
 * included). `root` is the input they get, for a use case that fills it first.
 */
export function hooksOf(
	target: UseCaseTargetInfo,
	options: Options,
	root = "$input",
): Hooks {
	const { before, after, dependencies = {}, throws = [] } = options;
	for (const [key, hook] of [
		["before", before],
		["after", after],
	] as const) {
		if (hook !== undefined && typeof hook !== "function") {
			target.unavailable(`the option ${key} must be a function`);
		}
	}
	if (
		!isPlain(dependencies) ||
		Object.keys(dependencies).some((key) => !IDENTIFIER.test(key))
	) {
		target.unavailable(
			"the option dependencies must be an object of repositories, use cases or environments by name",
		);
	}
	if (
		!Array.isArray(throws) ||
		throws.some((error) => !isDeclaredException(error))
	) {
		target.unavailable(
			"the option throws must be a list of classes made by exceptionOf",
		);
	}
	const input = before === undefined ? root : "$prepared";
	return {
		input,
		dependencies: dependencies as Readonly<Record<string, UseCaseDependency>>,
		throws: throws as readonly AnyExceptionClass[],
		before: (entity) =>
			before === undefined
				? []
				: [
						{
							run: "before",
							fn: async (given: unknown, ...rest: unknown[]) => {
								const { context, dependencies } = rest.at(-1) as RunOptions;
								const replaced = await (before as Hook)({
									input: given,
									...(entity === undefined ? {} : { entity: rest[0] }),
									dependencies,
									context,
								});
								return replaced === undefined ? given : replaced;
							},
							args: entity === undefined ? [root] : [root, entity],
							as: "prepared",
						},
					],
		after: (entity) =>
			after === undefined
				? []
				: [
						{
							run: "after",
							fn: async (
								written: unknown,
								given: unknown,
								{ context, dependencies }: RunOptions,
							) => {
								await (after as Hook)({
									entity: written,
									input: given,
									dependencies,
									context,
								});
							},
							args: [entity, input],
						},
					],
	};
}

/**
 * The dependencies a use case makes, joined to those of the option
 * `dependencies`; a name taken by both is unavailable.
 */
export function joinDependencies(
	target: UseCaseTargetInfo,
	made: Readonly<Record<string, UseCaseDependency>>,
	hooks: Hooks,
): Readonly<Record<string, UseCaseDependency>> {
	for (const key of Object.keys(hooks.dependencies)) {
		if (Object.hasOwn(made, key)) {
			target.unavailable(
				`dependencies.${key} is a name the use case gives its own dependency`,
			);
		}
	}
	return { ...made, ...hooks.dependencies };
}

/** The id field of the entity of `target`. */
export const idOf = (target: UseCaseTargetInfo): BlueprintField =>
	target.field("id").field;

/** The classes of `errors`, each once. */
export const distinct = (
	...errors: readonly AnyExceptionClass[]
): AnyExceptionClass[] => [...new Set(errors)];

/**
 * A use case over one entity found by id: `{ id }` in, `{ [as]: entity }`
 * out; loads it, checks the owner, runs `before` (with `hooks`), `steps`
 * (which leave the entity to give under `result`) and `after`, and gives it.
 * `steps` read the input under `input`: `$input`, or what `before` gave.
 * With `versioned`, the input takes the version a versioned entity must have.
 */
export function entityUseCase(
	target: UseCaseTargetInfo,
	options: Options,
	verb: string,
	allowed: readonly string[],
	steps: (context: {
		readonly owner: Owner | undefined;
		readonly input: string;
	}) => {
		readonly steps: readonly Step[];
		readonly result: string;
	},
	hooks = false,
	versioned = false,
): UseCaseCompilation {
	checkOptions(target, options, [
		"as",
		"owner",
		...allowed,
		...(hooks ? HOOKS : []),
	]);
	const owner = ownerOf(target, options);
	const notFound = errorOf(target, options, "notFound", UseCaseEntityNotFound);
	const hooked = hooksOf(target, options);
	const body = steps({ owner, input: hooked.input });
	const meta = metaOf(target, options, verb);
	const version = versioned ? versionOf(target) : undefined;
	return {
		...meta,
		...version?.settings,
		blueprint: fields(() => ({ id: idOf(target), ...version?.input })),
		response: fields(() => ({ [asOf(target, options)]: target.entity })),
		...contextOf(owner),
		dependencies: joinDependencies(
			target,
			{ repository: target.repository },
			hooked,
		),
		errors: distinct(notFound, ...hooked.throws),
		steps: [
			...loadSteps(owner, notFound),
			...hooked.before("$item"),
			// After `before`, which may refuse the call whatever its version.
			...(version?.steps ?? []),
			...body.steps,
			...hooked.after(body.result),
			{ return: { [asOf(target, options)]: body.result } },
		],
	};
}
