/**
 * `@afora/lambda`: runs an afora application on AWS Lambda.
 *
 * Experimental: stable once CI checks the handler against events recorded
 * from each of the four sources (API Gateway REST, HTTP API, function URL,
 * ALB) and the recipe (`docs/recipes/lambda.md`) has been deployed by a
 * maintainer.
 */
export type {
	AlbEvent,
	AlbResult,
	ApiGatewayV1Event,
	ApiGatewayV1Result,
	ApiGatewayV2Event,
	ApiGatewayV2Result,
	LambdaContext,
	LambdaEvent,
	LambdaResult,
	LambdaSource,
} from "./events";
export {
	InvalidLambdaHandlerOptions,
	UnsupportedLambdaEvent,
} from "./exceptions";
export {
	type FetchApp,
	type LambdaBindings,
	type LambdaHandler,
	type LambdaHandlerOptions,
	lambdaHandler,
	lambdaOf,
} from "./handler";
export {
	type LambdaQueueHandler,
	lambdaQueueHandler,
	type QueueApp,
	type SqsBatchResponse,
	type SqsEvent,
} from "./queue";
