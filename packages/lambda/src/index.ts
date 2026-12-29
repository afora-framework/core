/**
 * `@afora/lambda`: runs an afora application on AWS Lambda.
 *
 * This entry serves HTTP requests. The queues of SQS are in
 * `@afora/lambda/queue`.
 *
 * Experimental: it becomes stable once it meets the bar of the Maturity section
 * of VERSIONING.md and the recipe (`docs/recipes/lambda.md`) has been deployed
 * by a maintainer. The README lists each condition and what meets it.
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
