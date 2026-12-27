import type { BlueprintField } from "../../core/blueprint/types/blueprint.interface";
import { idKeyOf } from "../../core/entity/id";
import { currentCounter } from "../../core/limits/counter";
import {
	countWithin,
	isLimitMax,
	limitKeyOf,
	windowMsOf,
} from "../../core/limits/limit";
import type { LimitCounter } from "../../core/limits/types/counter.interface";
import { type ILogger, Logger } from "../../core/logger/logger";
import { UseCaseLimitReached } from "../../core/use-case/exceptions";
import { isPlain } from "../../core/use-case/steps/references";
import type { UseCaseTargetInfo } from "../../core/use-case/types/plugin.interface";
import type {
	AnyExceptionClass,
	UseCaseDependency,
} from "../../core/use-case/use-case";
import { Text } from "../properties/primitives";
import { fields, type Options, type Step } from "./shared";

/** `context.<key>`, naming the context key that holds who calls. */
const CONTEXT = /^context\.([A-Za-z_][A-Za-z0-9_]*)$/;

/** What was counted for a call, to take back when it signs in. */
interface Taken {
	readonly counter: LimitCounter;
	readonly email: string | undefined;
	/** Each key, and when the window that counted it ends. */
	readonly others: readonly (readonly [key: string, resetsAt: number])[];
}

/** What the option `attempts` adds to a use case that signs in. */
export interface Attempts {
	/** The context keys it counts by, each a text that is not blank. */
	readonly context: Readonly<Record<string, BlueprintField>>;
	readonly errors: readonly AnyExceptionClass[];
	/** Counts the attempt, before anything is read of the account; refuses the one past `max`. */
	readonly take: readonly Step[];
	/** Once the attempt signed in: the email starts again, and nothing is counted for the others. */
	readonly settle: readonly Step[];
	/** What `settle` needs: the logger of the application. */
	readonly dependencies: Readonly<Record<string, UseCaseDependency>>;
}

const NONE: Attempts = {
	context: {},
	errors: [],
	take: [],
	settle: [],
	dependencies: {},
};

/** The `max` and the `window` of the option `attempts`, checked. */
function limitOf(
	target: UseCaseTargetInfo,
	{ max, window }: Readonly<Record<string, unknown>>,
): { readonly max: number; readonly windowMs: number } {
	if (!isLimitMax(max)) {
		return target.unavailable(
			"the option attempts.max must be a whole number above 0",
		);
	}
	const windowMs = windowMsOf(window);
	return windowMs === undefined
		? target.unavailable(
				"the option attempts.window must be a duration from 1 second to 366 days, as { minutes: 15 }",
			)
		: { max, windowMs };
}

/** Tells that a count was not taken back: it stays until its window ends. */
const notSettled = (
	dependencies: Readonly<Record<string, unknown>>,
	useCase: string,
	error: unknown,
): void =>
	(dependencies.logger as ILogger).warn("attempts-not-settled", {
		useCase,
		error: (error as Error)?.name ?? "Error",
	});

/** What the steps of a use case get of the application. */
interface Run {
	readonly dependencies: Readonly<Record<string, unknown>>;
}

/**
 * Counts tries for one account, `max` in `window`, under the name `counted`:
 * `take` counts one before it is checked, so that several at once do not pass
 * the limit, and `settle` takes back the one that was right.
 */
export function accountTriesOf(
	target: UseCaseTargetInfo,
	attempts: Readonly<Record<string, unknown>>,
	name: string,
	counted = `${target.entityName}.${name}`,
) {
	const limit = limitOf(target, attempts);
	const take = async (id: string | number) => {
		const counter = currentCounter();
		const key = await limitKeyOf("attempts", counted, "account", [idKeyOf(id)]);
		const resetsAt = await countWithin(counter, key, limit, {
			source: name,
			code: "too_many_attempts",
		});
		return { counter, key, resetsAt };
	};
	const settle = async (
		{ counter, key, resetsAt }: Awaited<ReturnType<typeof take>>,
		{ dependencies }: Run,
	): Promise<void> => {
		try {
			await counter.undo(key, resetsAt);
		} catch (error) {
			notSettled(dependencies, name, error);
		}
	};
	return { take, settle };
}

/**
 * Counts the wrong passwords given for one account, `max` in `window`, whoever
 * gives them: for the use cases that ask for the current password of an account
 * found by id. An attempt is counted before the password is checked, so that
 * several at once do not pass the limit, and taken back when it is right.
 */
export function passwordAttemptsOf(
	target: UseCaseTargetInfo,
	attempts: unknown,
	name: string,
): Pick<Attempts, "errors" | "take" | "settle" | "dependencies"> {
	if (attempts === undefined) return NONE;
	if (
		!isPlain(attempts) ||
		Object.keys(attempts).some((key) => key !== "max" && key !== "window")
	) {
		return target.unavailable(
			"the option attempts must be { max, window }: it counts the wrong passwords of the account",
		);
	}
	const { take, settle } = accountTriesOf(target, attempts, name);
	return {
		errors: [UseCaseLimitReached],
		take: [{ run: "countPassword", fn: take, args: ["$item.id"], as: "tried" }],
		settle: [{ run: "settlePassword", fn: settle, args: ["$tried"] }],
		dependencies: { logger: Logger },
	};
}

/**
 * The option `attempts: { max, window, by }`, checked, for the use case named
 * `name`. An attempt is counted before the account is read, so that a blocked
 * email is answered alike, and as fast, whether it has an account or not.
 */
export function attemptsOf(
	target: UseCaseTargetInfo,
	options: Options,
	name: string,
): Attempts {
	const { attempts } = options;
	if (attempts === undefined) return NONE;
	if (
		!isPlain(attempts) ||
		Object.keys(attempts).some((key) => !["max", "window", "by"].includes(key))
	) {
		return target.unavailable(
			"the option attempts must be { max, window, by }",
		);
	}
	const limit = limitOf(target, attempts);
	const paths: readonly unknown[] = Array.isArray(attempts.by)
		? attempts.by
		: [attempts.by];
	const keys = paths.flatMap((path) => {
		const key = CONTEXT.exec(String(path))?.[1];
		return key === undefined ? [] : [key];
	});
	const byEmail = paths.includes("email");
	if (
		paths.length === 0 ||
		new Set(paths).size !== paths.length ||
		keys.length + (byEmail ? 1 : 0) !== paths.length
	) {
		return target.unavailable(
			'the option attempts.by must be "email", "context.<key>" (the context key that holds the address of the caller), or a list of them, each once',
		);
	}
	const tenant = target.scope?.context;
	if (tenant !== undefined && keys.includes(tenant)) {
		return target.unavailable(
			`the option attempts.by names "context.${tenant}", the tenant of the repository, which everyone in it shares`,
		);
	}

	// Two entities may each have a sign-in of the same name.
	const counted = `${target.entityName}.${name}`;

	const take = async (
		email: unknown,
		{ context }: { readonly context: unknown },
	): Promise<Taken> => {
		const counter = currentCounter();
		const given = (context ?? {}) as Readonly<Record<string, unknown>>;
		const count = async (path: string, values: readonly unknown[]) => {
			const key = await limitKeyOf("attempts", counted, path, values);
			const resetsAt = await countWithin(counter, key, limit, {
				source: name,
				code: "too_many_attempts",
			});
			return [key, resetsAt] as const;
		};
		// Who calls first: a blocked address spends no attempt of an email.
		const others: (readonly [string, number])[] = [];
		for (const key of keys) {
			others.push(await count(`context.${key}`, [given[key]]));
		}
		return {
			counter,
			others,
			// The same email in two tenants is two accounts.
			email: byEmail
				? (
						await count("email", [
							String(email).trim().toLowerCase(),
							...(tenant === undefined ? [] : [given[tenant]]),
						])
					)[0]
				: undefined,
		};
	};
	const settle = async (
		{ counter, email, others }: Taken,
		{ dependencies }: Run,
	): Promise<void> => {
		try {
			// Not a reset of the others: whoever has an account would sign in to
			// it between two guesses, and never be limited.
			for (const [key, resetsAt] of others) {
				await counter.undo(key, resetsAt);
			}
			if (email !== undefined) await counter.reset(email);
		} catch (error) {
			notSettled(dependencies, name, error);
		}
	};

	return {
		context: Object.fromEntries(keys.map((key) => [key, Text])),
		errors: [UseCaseLimitReached],
		take: [
			{ run: "countAttempt", fn: take, args: ["$input.email"], as: "attempt" },
		],
		settle: [{ run: "settleAttempt", fn: settle, args: ["$attempt"] }],
		dependencies: { logger: Logger },
	};
}

/** The context blueprint of `attempts`, when it counts by a key of it. */
export const attemptsContextOf = ({ context }: Pick<Attempts, "context">) =>
	Object.keys(context).length === 0 ? {} : { context: fields(() => context) };
