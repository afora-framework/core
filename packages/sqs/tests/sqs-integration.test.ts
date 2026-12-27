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

/** Asks the server for what the package does not. */
async function ask(action: string, input: object): Promise<unknown> {
	const body = JSON.stringify(input);
	const response = await fetch(`${endpoint}/`, {
		method: "POST",
		body,
		headers: await signedHeadersOf({
			host: new URL(endpoint).host,
			target: `AmazonSQS.${action}`,
			body,
			region,
			service: "sqs",
			credentials,
			date: new Date(),
		}),
	});
	if (!response.ok) throw new Error(`${action}: ${await response.text()}`);
	return response.json();
}

async function create(name: string, attributes: object): Promise<string> {
	const { QueueUrl } = (await ask("CreateQueue", {
		QueueName: name,
		Attributes: attributes,
	})) as { QueueUrl: string };
	// The server names itself by the host it was told, not the one it was reached by.
	return `${endpoint}${new URL(QueueUrl).pathname}`;
}

/** A queue that gives up after ten times, and its dead-letter queue. */
async function queueAndDead() {
	const name = `kit-${crypto.randomUUID()}`;
	const dead = await create(`${name}-dead`, {});
	const url = await create(name, {
		VisibilityTimeout: "2",
		RedrivePolicy: JSON.stringify({
			deadLetterTargetArn: `arn:aws:sqs:${region}:000000000000:${name}-dead`,
			maxReceiveCount: 10,
		}),
	});
	const backend = sqsQueue({
		url,
		region,
		insecure: true,
		credentials: () => credentials,
	});
	return { backend, url, dead };
}

run("sqsQueue against an SQS-compatible server (#488)", () => {
	it("a rejected message keeps the attributes another system gave it (#489)", async () => {
		const { backend, url, dead } = await queueAndDead();
		const MessageAttributes = {
			kind: { DataType: "String", StringValue: "order" },
		};
		await ask("SendMessage", {
			QueueUrl: url,
			MessageBody: "body",
			MessageAttributes,
		});
		const [message] = await backend.receive({
			max: 1,
			wait: 5000,
			signal: new AbortController().signal,
		});
		expect(await backend.reject(message as never)).toBe(true);
		const { Messages } = (await ask("ReceiveMessage", {
			QueueUrl: dead,
			WaitTimeSeconds: 5,
			MessageAttributeNames: ["All"],
		})) as { Messages: object[] };
		expect(Messages).toMatchObject([{ Body: "body", MessageAttributes }]);
	}, 60_000);

	queueContract(
		{ describe, it: (name, body) => it(name, body as never, 60_000), expect },
		{
			backend: async () => (await queueAndDead()).backend,
		},
	);
});
