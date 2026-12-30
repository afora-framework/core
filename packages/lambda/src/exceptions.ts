import { ExceptionLayers, exceptionOf } from "@afora/core";

/**
 * The handler was invoked with an event that is not an HTTP request of API
 * Gateway (REST or HTTP API), a function URL or an Application Load Balancer:
 * an SQS batch, an S3 notification, a direct invocation with a payload of
 * its own. There is no response to give, so the invocation fails. The
 * messages of a queue go to `lambdaQueueHandler` of `@afora/lambda/queue`.
 */
export const UnsupportedLambdaEvent = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "UnsupportedLambdaEvent",
	message: ({ reason }: { readonly reason: string }) =>
		`lambdaHandler serves HTTP requests of API Gateway (REST or HTTP API), a function URL or an Application Load Balancer, and lambdaQueueHandler of @afora/lambda/queue the messages of a queue; ${reason}`,
});

/** The options of `lambdaHandler` are not valid (a `maxBodyBytes` that is not an integer greater than 0). */
export const InvalidLambdaHandlerOptions = exceptionOf({
	layer: ExceptionLayers.Output,
	name: "InvalidLambdaHandlerOptions",
	message: ({ reason }: { readonly reason: string }) =>
		`lambdaHandler: ${reason}`,
});
