/**
 * `@afora/lambda/queue`: runs a batch of Amazon SQS on AWS Lambda.
 *
 * Experimental: it becomes stable once it meets the bar of the Maturity section
 * of VERSIONING.md, CI replays events recorded from a real SQS mapping and the
 * queue section of the recipe (`docs/recipes/lambda.md`) has been deployed by a
 * maintainer. Neither of the last two has happened.
 *
 * @packageDocumentation
 */
import type { LambdaContext } from "./events";
import { startOnce } from "./start";

/** An event of an SQS event source mapping, as far as it is read here. */
export interface SqsEvent {
	readonly Records: readonly {
		readonly messageId: string;
		readonly body: string;
		readonly eventSourceARN: string;
		readonly [key: string]: unknown;
	}[];
}

/** The messages of the batch that Lambda gives again: it deletes the others. */
export interface SqsBatchResponse {
	readonly batchItemFailures: readonly { readonly itemIdentifier: string }[];
}

/** What `lambdaQueueHandler` runs: an application, from `applicationOf`. */
export interface QueueApp {
	start(): unknown;
	readonly queues: {
		deliver(
			event: unknown,
			options?: { readonly until?: () => boolean },
		): Promise<{ readonly failed: readonly string[] }>;
	};
}

/** What Lambda calls with a batch of messages. */
export type LambdaQueueHandler = (
	event: SqsEvent,
	context: LambdaContext,
) => Promise<SqsBatchResponse>;

/** The time kept to answer in, at most; a fifth of what the invocation has when that is less. */
const MARGIN = 5000;

/**
 * A Lambda handler for the queues of `app` that have a backend: the jobs that
 * wait in them, and the messages of another system an output reads.
 *
 * - The queue is found by the ARN of the event. An event of no queue of the
 *   application fails the invocation.
 * - It answers with the messages that failed, and only those are delivered
 *   again. **The event source mapping needs `ReportBatchItemFailures`**:
 *   without it Lambda takes the answer for a success, and deletes them.
 * - It answers before the invocation ends: near it no message is started, and
 *   those not started or still running are among the failed. One that was
 *   running may have ended all the same, and is delivered again.
 * - `app.start()` runs before the first batch, once; when it fails, the
 *   invocation fails and the next one tries again.
 *
 *
 * @experimental See the conditions at the top of this module.
 */
export function lambdaQueueHandler(app: QueueApp): LambdaQueueHandler {
	const started = startOnce(app);
	return async (event, context) => {
		await started();
		const { failed } = await app.queues.deliver(event, untilOf(context));
		return {
			batchItemFailures: failed.map((itemIdentifier) => ({ itemIdentifier })),
		};
	};
}

/** When to answer, by the time `context` says is left. */
function untilOf(context: LambdaContext): { until?: () => boolean } {
	const left = (): number =>
		(
			context as { getRemainingTimeInMillis?: () => number }
		).getRemainingTimeInMillis?.() ?? Number.POSITIVE_INFINITY;
	const margin = Math.min(MARGIN, left() / 5);
	return { until: () => left() <= margin };
}
