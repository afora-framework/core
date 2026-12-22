import type { ResolvedSpec, Spec } from "@afora/codegen";
import { isObject, keysWith, objects, strings, withInherited } from "./receipt";

/**
 * What a spec holds that a change can take away without making it invalid:
 * who may call an operation, whose rows it reaches, its transaction, its 409s
 * and what a response masks. Each is a line, the same for the same guarantee,
 * so that two specs are compared line by line.
 */

type Json = Record<string, unknown>;

/** A complete spec and what it extends. */
export interface CheckedGuarantees {
	readonly spec: Spec;
	readonly extended: Readonly<Record<string, ResolvedSpec>>;
}

export interface Guarantees {
	readonly lost: readonly string[];
	readonly added: readonly string[];
}

const CONTEXT = /\$context\.[\w.]+/g;

/** Each step of a use case, one held by another included. */
function stepsIn(value: unknown): Json[] {
	if (Array.isArray(value)) return value.flatMap(stepsIn);
	if (!isObject(value)) return [];
	const isStep =
		typeof value.ensure === "string" || typeof value.find === "string";
	const inner = Object.values(value).flatMap(stepsIn);
	return isStep ? [value, ...inner] : inner;
}

const stepsOf = ({ implementation }: Json): Json[] =>
	isObject(implementation) ? stepsIn(implementation.steps) : [];

/** Who may call the use case `name`, as its `access` says. */
function accessLines(name: string, access: unknown): string[] {
	if (!isObject(access) || access.public === true) return [];
	return [
		`access: ${name} needs a caller`,
		...strings(access.scopes).map((scope) => `access: ${name} needs ${scope}`),
		...(isObject(access.owner)
			? [
					`owner: ${name} by input ${access.owner.input} = ${access.owner.claim ?? "subject"}`,
				]
			: []),
		...(isObject(access.tenant)
			? [`access: ${name} in the tenant ${access.tenant.context}`]
			: []),
	];
}

/** Whose rows the use case `name` reaches: its option `owner`, or its steps that read the caller. */
function ownerLines(name: string, useCase: Json): string[] {
	const owner = isObject(useCase.options) ? useCase.options.owner : undefined;
	return [
		...(isObject(owner)
			? [`owner: ${name} by ${owner.key ?? "ownerId"} = ${owner.context}`]
			: []),
		...stepsOf(useCase).flatMap((step) => {
			if (step.ensure === "holds") {
				return [`access: ${name} ensures holds ${JSON.stringify(step.value)}`];
			}
			const read =
				step.ensure === undefined ? step.args : [step.value, step.other];
			const caller = JSON.stringify(read ?? null).match(CONTEXT);
			if (caller === null) return [];
			const does =
				step.ensure === undefined
					? `finds ${step.find}`
					: `ensures ${step.ensure}`;
			return [`owner: ${name} ${does} by ${[...new Set(caller)].join(", ")}`];
		}),
	];
}

/** What answers a 409: exceptions, the steps that throw them, and what repositories refuse. */
function conflictLines(spec: Json): string[] {
	const outputs = objects(spec.outputs);
	const answers = outputs.flatMap(([output, { statuses }]) =>
		Object.entries(isObject(statuses) ? statuses : {}).map(
			([name, status]) => ({ output, name, status }),
		),
	);
	const conflicts = answers.filter(({ status }) => status === 409);
	const listed = new Set(answers.map(({ name }) => name));
	const own = objects(spec.exceptions)
		.filter(([name, { status }]) => status === 409 && !listed.has(name))
		.map(([name]) => name);
	const names = new Set([...conflicts.map(({ name }) => name), ...own]);
	/** Whether an output gives an exception of the core, a 409 on its own, another status. */
	const remapped = (name: string) =>
		answers.some((answer) => answer.name === name && answer.status !== 409);
	const properties = isObject(spec.properties) ? spec.properties : {};
	const repositories = objects(spec.repositories);
	const stored = new Set(repositories.map(([, { entity }]) => entity));
	const entities = objects(spec.entities).filter(([name]) => stored.has(name));
	return [
		...conflicts.map(({ output, name }) => `409: ${name} in ${output}`),
		...own.map((name) => `409: ${name}`),
		...objects(spec.useCases).flatMap(([name, useCase]) =>
			stepsOf(useCase)
				.filter(({ error }) => typeof error === "string" && names.has(error))
				.map(({ ensure, error }) => `409: ${name} ensures ${ensure}, ${error}`),
		),
		...(remapped("RepositoryUniqueViolation")
			? []
			: entities.flatMap(([name, entity]) =>
					keysWith(entity, "unique", properties).map(
						(key) => `409: ${name}.${key} is unique`,
					),
				)),
		...(remapped("RepositoryConcurrencyConflict")
			? []
			: entities
					.filter(([, { versioned }]) => versioned === true)
					.map(([name]) => `409: ${name} is versioned`)),
		...(remapped("RepositoryDeleteRestricted")
			? []
			: repositories.flatMap(([name, { parents }]) =>
					objects(parents)
						.filter(([, { onDelete }]) => onDelete === "restrict")
						.map(([key]) => `409: ${name}.${key} keeps its parent`),
				)),
	];
}

/** Every guarantee of a complete spec. */
function linesOf({ spec: own, extended }: CheckedGuarantees): Set<string> {
	const spec = withInherited(own, extended);
	const properties = isObject(spec.properties) ? spec.properties : {};
	return new Set([
		...objects(spec.useCases).flatMap(([name, useCase]) => [
			...accessLines(name, useCase.access),
			...ownerLines(name, useCase),
		]),
		...objects(spec.outputs)
			.filter(([, { access }]) => isObject(access) && access.required === true)
			.map(([name]) => `access: ${name} requires one of every operation`),
		...objects(spec.repositories).flatMap(([name, { scope }]) =>
			isObject(scope)
				? [`tenant: ${name} by ${scope.key} = ${scope.context}`]
				: [],
		),
		...objects(spec.commands)
			.filter(([, { transaction }]) => transaction === true)
			.flatMap(([name, { useCases }]) =>
				Object.keys(isObject(useCases) ? useCases : {}).map(
					(operation) => `transaction: ${name}.${operation}`,
				),
			),
		...conflictLines(spec),
		...[spec.entities, spec.records, spec.blueprints].flatMap((collection) =>
			objects(collection).flatMap(([name, declaration]) =>
				keysWith(declaration, "sensitive", properties).map(
					(key) => `masked: ${name}.${key}`,
				),
			),
		),
	]);
}

/** The lines of a spec that was in the file, which may be anything: none for one nested deeper than the stack, so that it can be replaced. */
function readable(spec: CheckedGuarantees): Set<string> {
	try {
		return linesOf(spec);
	} catch (error) {
		if (error instanceof RangeError) return new Set();
		throw error;
	}
}

/** What `after` no longer guarantees, and what it does that `before` did not; all of it is added with no `before`. */
export function guaranteesOf(
	before: CheckedGuarantees | undefined,
	after: CheckedGuarantees,
): Guarantees {
	const old = before === undefined ? new Set<string>() : readable(before);
	const now = linesOf(after);
	return {
		lost: [...old].filter((line) => !now.has(line)),
		added: [...now].filter((line) => !old.has(line)),
	};
}

/** The most lines `added` is told in: the receipt lists what the spec declares. */
const ADDED_TOLD = 12;

/** The guarantees as a tool answers them: every line lost, and the first of those added. */
export const guaranteesTold = ({ lost, added }: Guarantees): Guarantees => ({
	lost,
	added:
		added.length > ADDED_TOLD
			? [...added.slice(0, ADDED_TOLD), `and ${added.length - ADDED_TOLD} more`]
			: added,
});
