import type { AnyBlueprint } from "../blueprint/types/blueprint.interface";
import { Exception } from "../exception/exception";
import type { Issue } from "../parse/types/parse.interface";
import { sensitivePathIn } from "../record/sensitive";
import { isPublicAccess } from "../use-case/access";
import {
	isLiteralEscape,
	isPlain,
	type ParsedReference,
	parseReference,
	walkValue,
} from "../use-case/steps/references";
import type {
	AccessDeclaration,
	Principal,
} from "../use-case/types/access.interface";
import { accessGuardOf, handedContext, readerOf } from "./access";
import type { MessageMapping } from "./messages";
import { safeIssuesOf } from "./safe-issues";
import type { OperationDescriptor } from "./types/output.interface";

/** Refuses the declaration. */
type Refuse = (reason: string) => never;

/** `mapping` with its references looked up; a key whose value is not there is left out. */
export function mappedOf(
	mapping: unknown,
	lookup: (reference: ParsedReference) => unknown,
): unknown {
	if (typeof mapping === "string") {
		const reference = parseReference(mapping);
		return reference === undefined ? mapping : lookup(reference);
	}
	if (isLiteralEscape(mapping)) return mapping.literal;
	if (Array.isArray(mapping)) {
		return mapping.map((item) => mappedOf(item, lookup));
	}
	if (!isPlain(mapping)) return mapping;
	return Object.fromEntries(
		Object.entries(mapping).flatMap(([key, item]) => {
			const value = mappedOf(item, lookup);
			return value === undefined ? [] : [[key, value] as const];
		}),
	);
}

/** What `mapping` gives whatever the message is. */
const constantsOf = (mapping: unknown): unknown =>
	mappedOf(mapping, () => undefined);

/** Whether `value` takes something of the message. */
function isTaken(value: unknown): boolean {
	let taken = false;
	const see = () => {
		taken = true;
	};
	if (value !== undefined) walkValue(value, see, see as never);
	return taken;
}

/** Whether the message says something of what is at `path`: above it, there or below. */
function isTakenAt(
	mapping: unknown,
	path: readonly (string | number)[],
): boolean {
	let value = mapping;
	for (const key of path) {
		if (typeof value === "string") return isTaken(value);
		if (isLiteralEscape(value)) return false;
		if (typeof value !== "object" || value === null) return false;
		if (!Object.hasOwn(value, key)) return false;
		value = (value as Record<string | number, unknown>)[key];
	}
	return isTaken(value);
}

/** What `blueprint` refuses of `value`. */
export const issuesOf = (
	blueprint: AnyBlueprint,
	value: unknown,
): readonly Issue[] =>
	(
		blueprint as unknown as {
			safeParse(value: unknown): { readonly issues?: readonly Issue[] };
		}
	).safeParse(value).issues ?? [];

/**
 * Refuses a mapping no message could be valid with: a key `blueprint` does not
 * have, one it requires and is not given, a constant it does not take. And a
 * constant of a sensitive key, at any depth, which `describe()` would show.
 */
function checkConstants(
	name: "input" | "context",
	mapping: MessageMapping,
	blueprint: AnyBlueprint,
	refuse: Refuse,
): void {
	const unknown = Object.keys(mapping).find(
		(key) => !Object.hasOwn(blueprint.properties, key),
	);
	if (unknown !== undefined) {
		refuse(
			`messages.${name} gives "${unknown}", which is not a key of the ${name} of the operation.`,
		);
	}
	const secret = sensitivePathIn(blueprint, constantsOf(mapping));
	if (secret !== undefined) {
		refuse(
			`messages.${name} gives the sensitive key "${secret}", which app.describe() would show.`,
		);
	}
}

/** Refuses an input mapping that gives no valid input, whatever the message is. */
export function checkInput(
	mapping: MessageMapping,
	{ id, input }: OperationDescriptor,
	refuse: Refuse,
): void {
	checkConstants("input", mapping, input, refuse);
	const issues = issuesOf(input, constantsOf(mapping)).filter(
		({ path }) => !isTakenAt(mapping, path),
	);
	if (issues.length > 0) {
		refuse(
			`messages.input gives "${id}" no valid input, whatever the message is: ${safeIssuesOf(input, issues)}.`,
		);
	}
}

/**
 * Refuses a principal the access of the operation lets in for no message. What
 * depends on the message (the owner it names, its tenant) is checked with each.
 */
function checkAccess(
	{ id, context, input: blueprint }: OperationDescriptor,
	access: Exclude<AccessDeclaration, { readonly public: true }>,
	principal: Principal,
	input: MessageMapping | undefined,
	given: MessageMapping,
	refuse: Refuse,
): void {
	const { owner, tenant, scopes = [] } = access;
	const refuseScopes = (missing: readonly string[]) =>
		refuse(
			`"${id}" asks for ${missing.map((scope) => `"${scope}"`).join(", ")}, which messages.principal does not have${tenant === undefined ? "" : ` in the tenant "${tenant.context}" of the context names`}.`,
		);
	const refuseOwner = () =>
		refuse(
			`"${id}" is for the owner "${owner?.input}" of its input names, and messages.principal is never that one: give it the ${owner?.claim === undefined ? "subject" : `claim "${owner.claim}"`} of the owner.`,
		);
	const ownerTaken =
		owner !== undefined &&
		(input === undefined || isTakenAt(input, [owner.input]));
	if (ownerTaken) {
		const value = readerOf(
			owner.claim === undefined ? "subject" : `claims.${owner.claim}`,
		)(principal);
		if (!["string", "number", "boolean"].includes(typeof value)) refuseOwner();
	}
	const tenantTaken =
		tenant !== undefined &&
		!Object.hasOwn(access.context ?? {}, tenant.context) &&
		isTakenAt(given, [tenant.context]);
	if (tenantTaken) {
		const missing = scopes.filter((scope) => !principal.scopes.includes(scope));
		const held = Object.values(principal.tenants ?? {});
		if (
			missing.length > 0 &&
			!held.some((some) => missing.every((scope) => some.includes(scope)))
		) {
			refuseScopes(missing);
		}
	}
	try {
		accessGuardOf(
			id,
			{
				...access,
				...(ownerTaken ? { owner: undefined } : {}),
				...(tenantTaken ? { tenant: undefined, scopes: [] } : {}),
			} as AccessDeclaration,
			context,
			undefined,
			blueprint,
		).check(constantsOf(input ?? {}), {
			principal,
			context: constantsOf(given),
		});
	} catch (error) {
		if (!(error instanceof Exception)) throw error;
		const { reason, scopes: missing } = (error.details ?? {}) as {
			readonly reason?: string;
			readonly scopes?: readonly string[];
		};
		if (reason === "owner") refuseOwner();
		if (reason === "scope" || reason === "tenant") {
			refuseScopes(missing ?? scopes);
		}
		if (error.name === "SecondFactorRequired") {
			refuse(
				`"${id}" is for a caller who signed in with a second factor, and a message is nobody who typed a code: take access.secondFactor off it, or give messages another operation.`,
			);
		}
		if (error.name !== "EmailNotVerified") throw error;
		refuse(
			`"${id}" is for a caller whose email is verified: say "emailVerified": true in messages.principal.`,
		);
	}
}

/** What is wrong of a context, told without its values. */
export type ContextProblem = (context: unknown) => string | undefined;

/**
 * Checks who the messages run as and the context they run with, and gives the
 * check of the context of one message: as the operation gets it, with what the
 * access fills from the principal, and what its command hands the use case.
 */
export function checkCaller(
	operation: OperationDescriptor,
	principal: Principal | undefined,
	{
		input,
		context,
	}: {
		readonly input?: MessageMapping;
		readonly context?: MessageMapping;
	},
	refuse: Refuse,
): ContextProblem {
	const { id, context: blueprint } = operation;
	const access =
		operation.access === undefined || isPublicAccess(operation.access)
			? undefined
			: operation.access;
	if (access !== undefined && principal === undefined) {
		refuse(
			`"${id}" has an access, and a message has no user: say who its messages run as in messages.principal, e.g. { "subject": "orders-queue", "scopes": [] }.`,
		);
	}
	const given = context ?? {};
	if (blueprint === undefined) {
		if (context !== undefined) {
			refuse(`messages.context is not used: "${id}" declares no context.`);
		}
	} else checkConstants("context", given, blueprint, refuse);
	if (access !== undefined && principal !== undefined) {
		checkAccess(operation, access, principal, input, given, refuse);
	}
	if (blueprint === undefined) return () => undefined;

	const fills = access?.context ?? {};
	const guard =
		principal === undefined || Object.keys(fills).length === 0
			? undefined
			: accessGuardOf(
					id,
					{ context: fills },
					blueprint,
					undefined,
					operation.input,
				);
	const own = handedContext.get(operation.invoke);
	const problemOf = (
		value: unknown,
		counts: (issue: Issue) => boolean = () => true,
	): string | undefined => {
		const whole = (
			guard === undefined
				? value
				: guard.check(undefined, { principal, context: value }).options?.context
		) as Readonly<Record<string, unknown>>;
		const handed =
			own === undefined
				? undefined
				: Object.fromEntries(
						Object.entries(whole).filter(
							([key]) =>
								Object.hasOwn(blueprint.properties, key) &&
								Object.hasOwn(own.properties, key),
						),
					);
		for (const [by, one] of [
			[blueprint, whole],
			[own, handed],
		] as const) {
			const issues = by === undefined ? [] : issuesOf(by, one).filter(counts);
			if (by !== undefined && issues.length > 0) {
				return safeIssuesOf(by, issues);
			}
		}
		return undefined;
	};
	const problem = problemOf(
		constantsOf(given),
		({ path }) =>
			// The principal gives it, whatever the mapping says.
			Object.hasOwn(fills, String(path[0])) || !isTakenAt(given, path),
	);
	if (problem !== undefined) {
		refuse(
			`"${id}" runs with a context a message has no user to give: say it in messages.context, and in messages.principal what the access fills from the caller. Not valid: ${problem}.`,
		);
	}
	return problemOf;
}
