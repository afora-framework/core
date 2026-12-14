/**
 * The events and results of the four HTTP sources of Lambda, as far as the
 * handler reads and writes them. Each has more fields; they are kept in the
 * event the application sees as `native`, and typed `unknown` here.
 */

/** Values by name, as API Gateway and the ALB give them (`null` when none). */
type Single = Readonly<Record<string, string | undefined>> | null;
/** Lists of values by name, as API Gateway and the ALB give them (`null` when none). */
type Multi = Readonly<Record<string, readonly string[] | undefined>> | null;

/** An event of an API Gateway REST API (the proxy integration, payload 1.0). */
export interface ApiGatewayV1Event {
	readonly httpMethod: string;
	/** The path of the resource, without the stage. */
	readonly path: string;
	readonly headers?: Single;
	readonly multiValueHeaders?: Multi;
	/** Values decoded by API Gateway. */
	readonly queryStringParameters?: Single;
	readonly multiValueQueryStringParameters?: Multi;
	readonly body?: string | null;
	readonly isBase64Encoded?: boolean;
	readonly requestContext: {
		readonly domainName?: string;
		readonly stage?: string;
		readonly requestId?: string;
		readonly [key: string]: unknown;
	};
	readonly [key: string]: unknown;
}

/** An event of an API Gateway HTTP API (payload 2.0) or of a function URL, which has the same format. */
export interface ApiGatewayV2Event {
	readonly version: "2.0";
	readonly rawPath: string;
	/** The query string as received, without `?`. */
	readonly rawQueryString?: string;
	/** The cookies of the request, one per entry; not in `headers`. */
	readonly cookies?: readonly string[];
	/** Headers in lower case; repeated ones joined with commas. */
	readonly headers?: Readonly<Record<string, string | undefined>>;
	readonly body?: string;
	readonly isBase64Encoded?: boolean;
	readonly requestContext: {
		readonly domainName: string;
		readonly http: { readonly method: string; readonly [key: string]: unknown };
		readonly [key: string]: unknown;
	};
	readonly [key: string]: unknown;
}

/** An event of an Application Load Balancer target group of type `lambda`. */
export interface AlbEvent {
	readonly httpMethod: string;
	readonly path: string;
	/** Without multi-value headers on the target group. */
	readonly headers?: Single;
	/** With multi-value headers on the target group (`lambda.multi_value_headers.enabled`). */
	readonly multiValueHeaders?: Multi;
	/** Values as received: not decoded by the load balancer. */
	readonly queryStringParameters?: Single;
	readonly multiValueQueryStringParameters?: Multi;
	readonly body?: string | null;
	readonly isBase64Encoded?: boolean;
	readonly requestContext: {
		readonly elb: { readonly targetGroupArn: string };
		readonly [key: string]: unknown;
	};
	readonly [key: string]: unknown;
}

/** An event the handler serves. */
export type LambdaEvent = ApiGatewayV1Event | ApiGatewayV2Event | AlbEvent;

/** Where an event came from, as the handler detects it. */
export type LambdaSource = "apigw-v1" | "apigw-v2" | "function-url" | "alb";

/** What the handler reads of the context of an invocation: its id. The rest is passed on as is. */
export interface LambdaContext {
	readonly awsRequestId: string;
	readonly [key: string]: unknown;
}

/** The result for API Gateway REST (payload 1.0). */
export interface ApiGatewayV1Result {
	readonly statusCode: number;
	readonly multiValueHeaders: Readonly<Record<string, readonly string[]>>;
	readonly body: string;
	readonly isBase64Encoded: boolean;
}

/** The result for an HTTP API or a function URL (payload 2.0). */
export interface ApiGatewayV2Result {
	readonly statusCode: number;
	/** Every header but `set-cookie`; repeated ones joined with commas. */
	readonly headers: Readonly<Record<string, string>>;
	/** One `Set-Cookie` value each. */
	readonly cookies: readonly string[];
	readonly body: string;
	readonly isBase64Encoded: boolean;
}

/** The result for an ALB: `multiValueHeaders` when the event had them, else `headers`. */
export interface AlbResult {
	readonly statusCode: number;
	readonly statusDescription: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly multiValueHeaders?: Readonly<Record<string, readonly string[]>>;
	readonly body: string;
	readonly isBase64Encoded: boolean;
}

/** What the handler gives back. */
export type LambdaResult = ApiGatewayV1Result | ApiGatewayV2Result | AlbResult;
