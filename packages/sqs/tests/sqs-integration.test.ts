/**
 * The kit against a server that speaks the protocol of SQS (ElasticMQ in the
 * CI job `integration`). Skipped unless SQS_INTEGRATION=1. Reads
 * SQS_ENDPOINT (http://localhost:9324), AWS_ACCESS_KEY_ID and
 * AWS_SECRET_ACCESS_KEY; each case makes a queue of its own.
 */
import { describe, expect, it } from "bun:test";
import { queueContract } from "@afora/core/experimental";
import { sqsQueue } from "@afora/sqs";
import { signedHeadersOf } from "../src/sigv4";

const enabled = process.env.SQS_INTEGRATION === "1";
const endpoint = process.env.SQS_ENDPOINT ?? "http://localhost:9324";
const region = "elasticmq";
const credentials = {
	accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? "x",
	secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? "x",
};
const run = enabled ? describe : describe.skip;

/** `CreateQueue`, which the package has not. */
async function create(name: string, attributes: object): Promise<string> {
	const body = JSON.stringify({ QueueName: name, Attributes: attributes });
	const response = await fetch(`${endpoint}/`, {
		method: "POST",
		body,
		headers: await signedHeadersOf({
			host: new URL(endpoint).host,
			target: "AmazonSQS.CreateQueue",
			body,
			region,
			service: "sqs",
			credentials,
			date: new Date(),
		}),
	});
	if (!response.ok) throw new Error(`CreateQueue: ${await response.text()}`);
	const { QueueUrl } = (await response.json()) as { QueueUrl: string };
	// The server names itself by the host it was told, not the one it was reached by.
	return `${endpoint}${new URL(QueueUrl).pathname}`;
}

run("sqsQueue against an SQS-compatible server (#488)", () => {
	queueContract(
		{ describe, it: (name, body) => it(name, body as never, 60_000), expect },
		{
			backend: async () => {
				const name = `kit-${crypto.randomUUID()}`;
				await create(`${name}-dead`, {});
				const url = await create(name, {
					VisibilityTimeout: "2",
					RedrivePolicy: JSON.stringify({
						deadLetterTargetArn: `arn:aws:sqs:${region}:000000000000:${name}-dead`,
						maxReceiveCount: 10,
					}),
				});
				return sqsQueue({
					url,
					region,
					insecure: true,
					credentials: () => credentials,
				});
			},
		},
	);
});
