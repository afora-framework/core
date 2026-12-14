import {
	type LambdaContext,
	type LambdaEvent,
	lambdaHandler,
} from "@afora/lambda";
import { App } from "./app";

// Built once per execution environment; start() runs on the first request.
const handle = lambdaHandler(App.outputs.Http.build(), { start: App });

export const handler = (event: LambdaEvent, context: LambdaContext) => {
	// RECORD_EVENTS=1 writes each event to CloudWatch, to record real events as fixtures.
	if (process.env.RECORD_EVENTS === "1") console.log(JSON.stringify(event));
	return handle(event, context);
};
