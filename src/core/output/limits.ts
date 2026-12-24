import type {
	AnyBlueprint,
	BlueprintField,
} from "../blueprint/types/blueprint.interface";
import { errorMessageOf } from "../exception/exception";
import { currentCounter } from "../limits/counter";
import { countWithin, limitKeyOf, windowMsOf } from "../limits/limit";
import { type ILogger, writeLog } from "../logger/logger";
import { parseField } from "../parse/parse";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";
import { isPublicAccess } from "../use-case/access";
import { UseCaseLimitReached } from "../use-case/exceptions";
import { limitKeyIssue, limitPathsOf } from "../use-case/limits";
import type {
	AccessDeclaration,
	Principal,
} from "../use-case/types/access.interface";
import type { UseCaseLimit } from "../use-case/types/limits.interface";
import { Forbidden, InvalidOutputStage } from "./exceptions";

/** A call, after its `access` was checked. */
interface LimitedCall {
	readonly input: unknown;
	/** The context the use case runs with. */
	readonly context: unknown;
	readonly principal: Principal | null | undefined;
}

/** A value the use case refuses itself, with a 400, before it runs. */
const REFUSED = Symbol("refused by its field");

type Reader = (call: LimitedCall) => unknown;

/** Reads `key` as the use case acts on it: through each of `fields` in turn. */
function fieldReaderOf(
	fields: readonly BlueprintField[],
	key: string,
	source: string,
): (values: unknown) => unknown {
	return (values) => {
		let value: unknown =
			// A record holds its values in getters of its class.
			typeof values === "object" && values !== null
				? (values as Record<string, unknown>)[key]
				: undefined;
		for (const field of fields) {
			const parsed = parseField(field, value, [key], source);
			if (parsed.issues !== undefined) return REFUSED;
			value = parsed.value;
		}
		return value;
	};
}

/** Whether `value` tells a caller, or what they act on, from another. */
const tells = (value: unknown): value is string | number | boolean =>
	(typeof value === "string" && value.trim() !== "") ||
	(typeof value === "number" && Number.isFinite(value)) ||
	typeof value === "boolean";

/**
 * The check of the `limits` of the operation `id`, made once: it counts a
 * call under each of them, in order, and throws `UseCaseLimitReached` at the
 * first that is past its `max`, once it took back what it counted before. A call whose key has no value is never
 * counted with others: it is refused with `Forbidden`, or left to the use
 * case when the value is one its field refuses.
 *
 * Throws `InvalidOutputStage` when a limit counts per the caller of an
 * operation that asks for none, or per a key the context does not require.
 * @internal
 */
export function limitGuardOf(
	id: string,
	operation: {
		readonly limits: readonly UseCaseLimit[];
		readonly access: AccessDeclaration | undefined;
		/** The context the command declares, and that of the use case. */
		readonly contexts: readonly (AnyBlueprint | undefined)[];
		readonly input: AnyBlueprint;
		/** The runtime of the application that runs it. */
		readonly runtime: RuntimeServices | undefined;
		/** Where a counter that fails is told. */
		readonly logger: () => ILogger | undefined;
	},
): (call: LimitedCall) => Promise<void> {
	const { access, input, runtime, logger } = operation;
	const invalid = (reason: string): never => {
		throw new InvalidOutputStage({
			source: id,
			details: { reason: `The limits of ${id}: ${reason}` },
		});
	};
	const contexts = operation.contexts.filter(
		(context): context is AnyBlueprint => context !== undefined,
	);
	const readersOf = (path: string): readonly Reader[] => {
		const [side, key = ""] = path.split(".");
		if (side === "input") {
			// A record declared after the use case may have made the key sensitive.
			const issue = limitKeyIssue(input, key, "input");
			if (issue !== undefined) invalid(issue);
			const read = fieldReaderOf(
				[input.properties[key] as BlueprintField],
				key,
				id,
			);
			return [(call) => read(call.input)];
		}
		if (side === "context") {
			const holding = contexts.filter((context) =>
				Object.hasOwn(context.properties, key),
			);
			// The command parses the context first: a key it does not declare is
			// refused, and one it may lack never reaches the use case.
			const issue = limitKeyIssue(contexts[0], key, "context");
			if (issue !== undefined) invalid(issue);
			const read = fieldReaderOf(
				holding.map((context) => context.properties[key] as BlueprintField),
				key,
				id,
			);
			return [(call) => read(call.context)];
		}
		if (access === undefined || isPublicAccess(access)) {
			invalid(
				`limits count per "${path}", which needs an access that asks who calls.`,
			);
		}
		const claim =
			(name: string): Reader =>
			({ principal }) =>
				principal?.claims && Object.hasOwn(principal.claims, name)
					? principal.claims[name]
					: undefined;
		// Two issuers may name two people the same. `iss` is there only when the
		// authenticator gives it: `jwtOf` keeps it out of the claims.
		return path === "subject"
			? [
					({ principal }) => principal?.subject,
					(call) => String(claim("iss")(call) ?? "none"),
				]
			: [claim(key)];
	};
	const limits = operation.limits.map(({ max, per, window }) => {
		const paths = limitPathsOf(per);
		return {
			path: paths.join("+"),
			max,
			windowMs: windowMsOf(window) as number,
			readers: paths.flatMap(readersOf),
		};
	});

	const check = async (call: LimitedCall): Promise<void> => {
		// Read before anything is counted, so that a refused call spends nothing.
		const keys: { values: string[]; limit: (typeof limits)[number] }[] = [];
		let refused = false;
		for (const limit of limits) {
			const values = limit.readers.map((read) => read(call));
			if (values.includes(REFUSED)) refused = true;
			else if (values.every(tells))
				keys.push({ values: values.map(String), limit });
			else throw new Forbidden({ source: id, details: { reason: "limit" } });
		}
		if (refused) return;
		const counter = currentCounter();
		const counted: [key: string, resetsAt: number][] = [];
		try {
			for (const { values, limit } of keys) {
				const { path, max, windowMs } = limit;
				// The window is part of the key: ten a minute and a hundred a day are two counts.
				const key = await limitKeyOf("limits", id, path, [windowMs, ...values]);
				const resetsAt = await countWithin(
					counter,
					key,
					{ max, windowMs },
					{ source: id, code: "limit_reached" },
				);
				counted.push([key, resetsAt]);
			}
		} catch (error) {
			// The caller gets a masked 500: only the log says that the counter is down.
			if (!(error instanceof UseCaseLimitReached)) {
				writeLog(logger(), "error", "limit-not-counted", {
					operation: id,
					exception: { message: errorMessageOf(error) },
				});
			}
			// A refused call spends none of the other limits.
			for (const [key, resetsAt] of counted) {
				try {
					await counter.undo(key, resetsAt);
				} catch {
					// The call stays counted until the window ends.
				}
			}
			throw error;
		}
	};
	return (call) =>
		runtime === undefined
			? check(call)
			: withApplicationRuntime(runtime, () => check(call));
}
