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

/** The exceptions of the core that answer a 409 on their own. */
const CORE_CONFLICTS = [
	"RepositoryUniqueViolation",
	"RepositoryConcurrencyConflict",
	"UseCaseEntityConflict",
	"RepositoryDeleteRestricted",
	"IdempotencyKeyInUse",
];

/** A value of a step as a line shows it: a reference as it is, the rest as JSON. */
const text = (value: unknown): string =>
	typeof value === "string" && value.startsWith("$")
		? value
		: JSON.stringify(value);

/** The names `value` refers to: `event` for `"$event.organizerId"`. */
function namesIn(value: unknown): string[] {
	if (typeof value === "string") {
		return [...value.matchAll(/\$([A-Za-z_]\w*)/g)].map(
			([, name = ""]) => name,
		);
	}
	return typeof value === "object" && value !== null
		? Object.values(value).flatMap(namesIn)
		: [];
}

/** Each value inside `value`, with its path: `where.organizer`. */
function leavesOf(value: unknown, path = ""): [path: string, leaf: unknown][] {
	return typeof value === "object" && value !== null
		? Object.entries(value).flatMap(([key, held]) =>
				leavesOf(held, path === "" ? key : `${path}.${key}`),
			)
		: [[path, value]];
}

/** The keys of a step that hold values, not steps. */
const VALUES: ReadonlySet<string> = new Set([
	"args",
	"cases",
	"collect",
	"details",
	"each",
	"ensure",
	"input",
	"other",
	"params",
	"return",
	"value",
	"values",
	"when",
]);

/** The lists of steps a step holds, each with what says when it runs. */
function nestedIn(step: Json): [when: string, steps: readonly unknown[]][] {
	const base =
		step.each !== undefined
			? `each of ${text(step.each)}`
			: step.cases !== undefined
				? `case of ${text(step.cases)}`
				: "inside a step";
	return Object.entries(step).flatMap(
		([key, held]): [string, readonly unknown[]][] => {
			if (VALUES.has(key)) return [];
			if (Array.isArray(held)) {
				return [[key === "steps" ? base : `${base}: ${key}`, held]];
			}
			return isObject(held)
				? Object.entries(held).flatMap(
						([name, steps]): [string, readonly unknown[]][] =>
							Array.isArray(steps)
								? [[`${base}: ${JSON.stringify(name)}`, steps]]
								: [],
					)
				: [];
		},
	);
}

/**
 * What the steps of the use case `name` check: who calls, and what is a 409
 * (`conflicts` has the exceptions that are one). A line has what is compared
 * and what it runs under, so that a check of something else, or one that is
 * skipped more often, is another line. A name loaded by the caller (`me`, of
 * `findById($context.userId)`) counts as the caller.
 */
function stepLines(
	name: string,
	{ implementation }: Json,
	conflicts: ReadonlySet<string>,
): string[] {
	const lines: string[] = [];
	const callers = new Set(["context"]);
	/** What each name was loaded by. */
	const loaded = new Map<string, string>();
	/** The conditions under which an earlier step already ended the use case. */
	const ended: string[] = [];
	const readsCaller = (value: unknown) =>
		namesIn(value).some((held) => callers.has(held));
	const from = (value: unknown): string => {
		const known = [...new Set(namesIn(value))].flatMap((held) => {
			const by = loaded.get(held);
			return by === undefined ? [] : [`$${held} = ${by}`];
		});
		return known.length > 0 ? `, with ${known.join(", ")}` : "";
	};
	const visit = (steps: unknown, within: readonly string[]): void => {
		for (const step of Array.isArray(steps) ? steps : []) {
			if (!isObject(step)) continue;
			const runs =
				step.when === undefined
					? within
					: [...within, `when ${text(step.when)}`];
			const under = [...runs, ...ended];
			const tell = (line: string) =>
				lines.push(under.length > 0 ? `${line} (${under.join("; ")})` : line);
			const caller = (value: unknown) =>
				leavesOf(value).filter(([, leaf]) => readsCaller(leaf));
			if (step.ensure !== undefined) {
				const compared =
					typeof step.ensure === "string"
						? [step.value, step.other].filter((side) => side !== undefined)
						: [step.ensure];
				const check = `ensures ${[
					...(typeof step.ensure === "string" ? [step.ensure] : []),
					compared.map(text).join(", "),
				].join(" ")}`;
				const error = isObject(step.error) ? step.error.core : step.error;
				if (step.ensure === "holds") tell(`access: ${name} ${check}`);
				else if (readsCaller(compared)) {
					tell(`owner: ${name} ${check}${from(compared)}`);
				}
				if (typeof error === "string" && conflicts.has(error)) {
					tell(`409: ${name} ${check}, ${error}${from(compared)}`);
				}
			}
			for (const [verb, value] of [
				["find", step.args],
				["call", step.input],
				["invoke", step.args],
				["enqueue", step.input],
				["run", step.args],
				["build", step.values],
			] as const) {
				if (step[verb] === undefined) continue;
				for (const [path, leaf] of caller(value)) {
					tell(
						`owner: ${name} ${verb}s ${step[verb]} with ${path === "" ? "" : `${path} = `}${text(leaf)}`,
					);
				}
			}
			if (step.change !== undefined && readsCaller(step.value)) {
				tell(
					`owner: ${name} sets ${text(step.change)}.${step.key} = ${text(step.value)}`,
				);
			}
			if (step.each !== undefined) {
				const item = typeof step.item === "string" ? step.item : "item";
				if (readsCaller(step.each)) callers.add(item);
				else callers.delete(item);
			}
			for (const [when, held] of nestedIn(step)) visit(held, [...runs, when]);
			if (typeof step.as === "string") {
				const read = [
					...(step.find === undefined ? [] : [step.args]),
					...(step.call === undefined ? [] : [step.input]),
					...(step.each === undefined ? [] : [step.each, step.collect]),
				];
				if (readsCaller(read)) callers.add(step.as);
				else callers.delete(step.as);
				loaded.delete(step.as);
				if (step.find !== undefined) {
					const args = Array.isArray(step.args) ? step.args : [step.args];
					loaded.set(
						step.as,
						`${step.find}(${args
							.filter((arg) => arg !== undefined)
							.map(text)
							.join(", ")})`,
					);
				}
			}
			if (step.return !== undefined && runs.length > 0) {
				ended.push(`unless it returned ${runs.join("; ")}`);
			}
		}
	};
	visit(isObject(implementation) ? implementation.steps : [], []);
	return lines;
}

/** Who may call the use case `name`, as its `access` says. */
function accessLines(name: string, access: unknown): string[] {
	if (!isObject(access) || access.public === true) return [];
	return [
		`access: ${name} needs a caller`,
		...strings(access.scopes).map((scope) => `access: ${name} needs ${scope}`),
		...Object.entries(isObject(access.context) ? access.context : {}).map(
			([key, claim]) => `access: ${name} takes ${key} from ${claim}`,
		),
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

/** Whose rows the standard use case `name` reaches: its option `owner`. */
function ownerLines(name: string, { options }: Json): string[] {
	const owner = isObject(options) ? options.owner : undefined;
	return isObject(owner)
		? [`owner: ${name} by ${owner.key ?? "ownerId"} = ${owner.context}`]
		: [];
}

/** The use cases of a spec by name, those a command makes in place by `Command.operation`. */
const useCasesOf = (spec: Json): [string, Json][] => [
	...objects(spec.useCases),
	...objects(spec.commands).flatMap(([command, { useCases }]) =>
		objects(useCases).map(([operation, useCase]): [string, Json] => [
			`${command}.${operation}`,
			useCase,
		]),
	),
];

/** How the sinks of an output read who calls: each setting of their `auth`. */
const authLines = (output: string, { pipe }: Json): string[] =>
	(Array.isArray(pipe) ? pipe : []).flatMap((stage) => {
		const options = isObject(stage) ? stage.options : undefined;
		const auth = isObject(options) ? options.auth : undefined;
		return auth === undefined
			? []
			: leavesOf(auth).map(
					([path, value]) =>
						`access: ${output} reads callers with ${path === "" ? "" : `${path} = `}${text(value)}`,
				);
	});

/** What answers a 409: exceptions, the steps that throw them, and what repositories refuse. */
function conflictLines(spec: Json): {
	lines: string[];
	/** The exceptions that answer one. */
	names: ReadonlySet<string>;
} {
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
	/** Whether an output gives an exception of the core, a 409 on its own, another status. */
	const remapped = (name: string) =>
		answers.some((answer) => answer.name === name && answer.status !== 409);
	const names = new Set([
		...conflicts.map(({ name }) => name),
		...own,
		...CORE_CONFLICTS.filter((name) => !remapped(name)),
	]);
	const properties = isObject(spec.properties) ? spec.properties : {};
	const repositories = objects(spec.repositories);
	const stored = new Set(repositories.map(([, { entity }]) => entity));
	const entities = objects(spec.entities).filter(([name]) => stored.has(name));
	const lines = [
		...conflicts.map(({ output, name }) => `409: ${name} in ${output}`),
		...own.map((name) => `409: ${name}`),
		...useCasesOf(spec).flatMap(([name, { generic, options }]) => {
			const errors = isObject(options) ? options.errors : undefined;
			const thrown: Json = {
				...(generic === "register"
					? { conflict: "UseCaseEntityConflict" }
					: {}),
				...(isObject(errors) ? errors : {}),
			};
			return Object.entries(thrown).flatMap(([kind, error]) => {
				const exception = isObject(error) ? error.core : error;
				return typeof exception === "string" && names.has(exception)
					? [`409: ${name} answers one for "${kind}"`]
					: [];
			});
		}),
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
	return { lines, names };
}

/** Every guarantee of a complete spec. */
function linesOf({ spec: own, extended }: CheckedGuarantees): string[] {
	const spec = withInherited(own, extended);
	const properties = isObject(spec.properties) ? spec.properties : {};
	const useCases = useCasesOf(spec);
	const conflicts = conflictLines(spec);
	const declared = new Set([
		...useCases.flatMap(([name, useCase]) => [
			...accessLines(name, useCase.access),
			...ownerLines(name, useCase),
			...(useCase.idempotent === true ? [`idempotent: ${name}`] : []),
		]),
		...objects(spec.outputs).flatMap(([name, output]) =>
			authLines(name, output),
		),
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
		...conflicts.lines,
		...[spec.entities, spec.records, spec.blueprints].flatMap((collection) =>
			objects(collection).flatMap(([name, declaration]) =>
				keysWith(declaration, "sensitive", properties).map(
					(key) => `masked: ${name}.${key}`,
				),
			),
		),
	]);
	// The same check made twice is two lines.
	return [
		...declared,
		...useCases.flatMap(([name, useCase]) =>
			stepLines(name, useCase, conflicts.names),
		),
	];
}

/** The lines of `lines` that `others` does not have, or has fewer times. */
function beyond(lines: readonly string[], others: readonly string[]): string[] {
	const left = new Map<string, number>();
	for (const line of others) left.set(line, (left.get(line) ?? 0) + 1);
	return lines.filter((line) => {
		const count = left.get(line) ?? 0;
		left.set(line, count - 1);
		return count <= 0;
	});
}

/** The lines of a spec that was in the file, which may be anything: none for one nested deeper than the stack, so that it can be replaced. */
function readable(spec: CheckedGuarantees): string[] {
	try {
		return linesOf(spec);
	} catch (error) {
		if (error instanceof RangeError) return [];
		throw error;
	}
}

/** What `after` no longer guarantees, and what it does that `before` did not; all of it is added with no `before`. */
export function guaranteesOf(
	before: CheckedGuarantees | undefined,
	after: CheckedGuarantees,
): Guarantees {
	const old = before === undefined ? [] : readable(before);
	const now = linesOf(after);
	return {
		lost: beyond(old, now),
		added: beyond(now, old),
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
