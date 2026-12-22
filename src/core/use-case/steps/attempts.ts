import { ExceptionLayers } from "../../exception/enums/exception-layers";
import {
	type DeclaredExceptionClass,
	Exception,
	UNEXPECTED_ERROR,
} from "../../exception/exception";
import { invalidStepOf, runStep, type Step, type StepFrame } from "./actions";
import type { StepOutput, StepPosition } from "./list";
import type { StepRetry } from "./types/steps.interface";

/** The most times a step runs again. */
export const MAX_RETRIES = 10;
/** The longest wait between two attempts, in milliseconds. */
export const MAX_RETRY_DELAY = 10_000;

/**
 * The names `catch` and `retry.when` know an error by, the most precise
 * first: that of the exception; for what is not one, its own `name`, then
 * `UnexpectedError`, before a layer wrapped it and after.
 */
export function namesOf(error: unknown): readonly string[] {
	if (error instanceof Exception) {
		return error.name === UNEXPECTED_ERROR && error.cause !== undefined
			? namesOf(error.cause)
			: [error.name];
	}
	// Code may give an error a name that is not a text.
	return error instanceof Error && typeof error.name === "string"
		? [error.name, UNEXPECTED_ERROR]
		: [UNEXPECTED_ERROR];
}

const wait = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Runs the step, and again while it fails with what `retry.when` names. */
async function retried(
	{ times, delay = 0, when }: StepRetry,
	run: () => Promise<StepOutput>,
	attempt: StepFrame["attempt"],
): Promise<StepOutput> {
	for (let left = times; ; left--) {
		try {
			return await (attempt === undefined ? run() : attempt(run));
		} catch (error) {
			if (left === 0 || !namesOf(error).some((name) => when.includes(name))) {
				throw error;
			}
		}
		if (delay > 0) await wait(delay);
	}
}

/**
 * `runStep`, again as the `retry` of the step says, and with an error its
 * `catch` names given as the exception it maps to, the original as `cause`.
 * The step binds nothing until it succeeds.
 */
export async function attemptStep(
	step: Step,
	position: StepPosition,
	frame: StepFrame,
): Promise<StepOutput> {
	const run = () => runStep(step, position, frame);
	const retry = step.retry as StepRetry | undefined;
	const targets = step.catch as
		| Readonly<Record<string, DeclaredExceptionClass>>
		| undefined;
	if (retry === undefined && targets === undefined) return run();
	const { useCaseName } = frame;
	if (retry !== undefined) {
		const refused = frame.retryRefusal?.();
		if (refused !== undefined) {
			invalidStepOf(useCaseName, position)(refused, "retry_unavailable");
		}
	}
	try {
		return await (retry === undefined
			? run()
			: retried(retry, run, frame.attempt));
	} catch (error) {
		const name = namesOf(error).find(
			(known) => targets !== undefined && Object.hasOwn(targets, known),
		);
		const Target = name === undefined ? undefined : targets?.[name];
		if (Target === undefined) throw error;
		throw new Target({
			source: useCaseName,
			cause: Exception.from(error, {
				layer: ExceptionLayers.UseCase,
				source: `${useCaseName} (step ${position.join("/")})`,
			}),
		});
	}
}
