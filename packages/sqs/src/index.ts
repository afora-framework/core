/**
 * `@afora/sqs`: the jobs of an afora application on Amazon SQS, as the
 * `backend` of a queue. Experimental: see `docs/jobs.md`.
 */
export { InvalidSqsDeclaration, SqsRequestFailed } from "./exceptions";
export type { AwsCredentials } from "./sigv4";
export {
	type Fetch,
	queues,
	SqsCredentials,
	type SqsQueueOptions,
	sqsQueue,
} from "./sqs";
