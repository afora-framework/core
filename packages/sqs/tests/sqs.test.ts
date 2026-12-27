import { describe, expect, test } from "bun:test";
import { authorizationOf } from "../../storage/src/std/sigv4";
import { type Fetch, type SqsQueueOptions, sqsQueue } from "../src/index";
import { signedHeadersOf } from "../src/sigv4";

const URL_OF = "https://sqs.sa-east-1.amazonaws.com/123456789012/emails";
const SECRET = "a-secret-that-is-nowhere";
const TOKEN = "a-token-that-is-nowhere";
const credentials = () => ({
	accessKeyId: "AKIDEXAMPLE",
	secretAccessKey: SECRET,
	sessionToken: TOKEN,
});

interface Call {
	readonly url: string;
	readonly action: string;
	readonly input: Record<string, unknown>;
	readonly init: RequestInit;
}

/** A queue over a `fetch` that answers what `answers` has for the action. */
function queueOver(
	answers: Record<string, unknown | (() => Response)>,
	options: Partial<SqsQueueOptions> = {},
) {
	const calls: Call[] = [];
	const fetch: Fetch = async (url, init = {}) => {
		const target = (init.headers as Record<string, string>)["x-amz-target"];
		const action = String(target).replace("AmazonSQS.", "");
		calls.push({ url, action, input: JSON.parse(String(init.body)), init });
		const answer = answers[action];
		return typeof answer === "function"
			? (answer() as Response)
			: Response.json(answer ?? {});
	};
	return {
		queue: sqsQueue({ url: URL_OF, credentials, fetch, ...options }),
		calls,
	};
}

const message = {
	id: "m",
	body: "body",
	attempt: 1,
	receipt: "r",
	heldFor: 30_000,
};
const ATTRIBUTES = {
	Attributes: {
		VisibilityTimeout: "45",
		RedrivePolicy: JSON.stringify({
			deadLetterTargetArn: "arn:aws:sqs:sa-east-1:123456789012:emails-dead",
			maxReceiveCount: 5,
		}),
	},
};
const signal = new AbortController().signal;

describe("sqsQueue", () => {
	test("an empty session token is none (#488)", async () => {
		const { queue, calls } = queueOver(
			{},
			{ credentials: () => ({ ...credentials(), sessionToken: "" }) },
		);
		await queue.send({ id: "a", body: "x" });
		const headers = calls[0]?.init.headers as Record<string, string>;
		expect(Object.keys(headers)).not.toContain("x-amz-security-token");
		expect(headers.authorization).not.toContain("x-amz-security-token");
	});

	test("its address is the queue, however its url names it (#488)", () => {
		const at = (url: string) =>
			sqsQueue({ url, region: "us-east-1", credentials }).address;
		const modern = at("https://sqs.us-east-1.amazonaws.com/123456789012/a");
		expect(modern).toBe(
			at("https://us-east-1.queue.amazonaws.com/123456789012/a") as string,
		);
		expect(modern).not.toBe(
			at("https://sqs.us-east-1.amazonaws.com/123456789012/b") as string,
		);
		expect(at("http://localhost:9324/000/a")).not.toBe(
			at("http://localhost:9325/000/a") as string,
		);
	});

	test("signs as @afora/storage signs the same request (#488)", async () => {
		const date = new Date("2026-12-26T10:20:30.456Z");
		const body = '{"QueueUrl":"é"}';
		const { authorization, ...headers } = await signedHeadersOf({
			host: "sqs.sa-east-1.amazonaws.com",
			target: "AmazonSQS.SendMessage",
			body,
			region: "sa-east-1",
			service: "sqs",
			credentials: credentials(),
			date,
		});
		expect(authorization).toBe(
			await authorizationOf({
				method: "POST",
				url: new URL("https://sqs.sa-east-1.amazonaws.com/"),
				headers,
				payloadHash: new Bun.CryptoHasher("sha256").update(body).digest("hex"),
				region: "sa-east-1",
				service: "sqs",
				credentials: credentials(),
				date,
			}),
		);
		expect(headers["x-amz-security-token"]).toBe(TOKEN);
		expect(headers["x-amz-date"]).toBe("20261226T102030Z");
	});

	test("sends to the root of the service, in whole seconds, following no redirect (#488)", async () => {
		const { queue, calls } = queueOver({});
		await queue.send({ id: "a", body: "b", delay: 1200 });
		expect(calls[0]?.url).toBe("https://sqs.sa-east-1.amazonaws.com/");
		expect(calls[0]?.init.redirect).toBe("manual");
		expect(calls[0]?.input).toEqual({
			QueueUrl: URL_OF,
			MessageBody: "b",
			DelaySeconds: 2,
		});
	});

	test("receives for the visibility timeout of the queue, and extends, releases and removes by receipt (#488)", async () => {
		const { queue, calls } = queueOver({
			GetQueueAttributes: ATTRIBUTES,
			ReceiveMessage: {
				Messages: [
					{
						MessageId: "m",
						Body: "body",
						ReceiptHandle: "r",
						Attributes: { ApproximateReceiveCount: "3" },
					},
				],
			},
		});
		const [got] = await queue.receive({ max: 25, wait: 60_000, signal });
		expect(got).toEqual({ ...message, attempt: 3, heldFor: 45_000 });
		expect(calls[1]?.input).toMatchObject({
			MaxNumberOfMessages: 10,
			WaitTimeSeconds: 20,
			VisibilityTimeout: 45,
		});
		await queue.extend(got as never);
		await queue.release(got as never);
		await queue.done(got as never);
		expect(
			calls
				.slice(2)
				.map(({ action, input }) => [action, input.VisibilityTimeout]),
		).toEqual([
			["ChangeMessageVisibility", 45],
			["ChangeMessageVisibility", 0],
			["DeleteMessage", undefined],
		]);
		// An empty queue has no Messages.
		expect(
			await queueOver({}).queue.receive({ max: 1, wait: 0, signal }),
		).toEqual([]);
	});

	test("a rejected message is removed only once the dead-letter queue has it (#488)", async () => {
		const kept = queueOver({ GetQueueAttributes: ATTRIBUTES });
		expect(await kept.queue.reject(message)).toBe(true);
		expect(
			kept.calls.slice(1).map(({ action, input }) => [action, input.QueueUrl]),
		).toEqual([
			["SendMessage", `${URL_OF}-dead`],
			["DeleteMessage", URL_OF],
		]);

		const none = queueOver({});
		expect(await none.queue.reject(message)).toBe(false);
		expect(none.calls.map(({ action }) => action)).toEqual([
			"GetQueueAttributes",
		]);

		const refused = queueOver({
			GetQueueAttributes: ATTRIBUTES,
			SendMessage: () => new Response("", { status: 403 }),
		});
		await expect(refused.queue.reject(message)).rejects.toThrow("SendMessage");
		expect(refused.calls.map(({ action }) => action)).not.toContain(
			"DeleteMessage",
		);
	});

	test("a rejected message keeps its attributes, as SQS and as Lambda give them (#489)", async () => {
		const MessageAttributes = {
			kind: { DataType: "String", StringValue: "order" },
			raw: { DataType: "Binary", BinaryValue: "aGk=" },
		};
		const { queue, calls } = queueOver({
			GetQueueAttributes: ATTRIBUTES,
			ReceiveMessage: {
				Messages: [
					{
						MessageId: "m",
						Body: "body",
						ReceiptHandle: "r",
						MessageAttributes,
					},
				],
			},
		});
		const [received] = await queue.receive({ max: 1, wait: 0, signal });
		expect(
			calls.find(({ action }) => action === "ReceiveMessage")?.input,
		).toMatchObject({ MessageAttributeNames: ["All"] });
		const [delivered] =
			queue.messagesOf?.({
				Records: [
					{
						messageId: "m",
						receiptHandle: "r",
						body: "body",
						attributes: {},
						messageAttributes: {
							kind: {
								dataType: "String",
								stringValue: "order",
								stringListValues: [],
								binaryListValues: [],
							},
							raw: { dataType: "Binary", binaryValue: "aGk=" },
						},
						eventSource: "aws:sqs",
						eventSourceARN: "arn:aws:sqs:sa-east-1:123456789012:emails",
					},
				],
			}) ?? [];
		for (const one of [received, delivered]) {
			calls.length = 0;
			await queue.reject(one as never);
			const sent = calls.find(({ action }) => action === "SendMessage");
			expect(sent?.input).toEqual({
				QueueUrl: `${URL_OF}-dead`,
				MessageBody: "body",
				MessageAttributes,
			});
		}
	});

	test("an error has the code of SQS, and no credential, body or message of the server (#488)", async () => {
		const { queue } = queueOver({
			SendMessage: () =>
				Response.json(
					{
						__type: "com.amazonaws.sqs#QueueDoesNotExist",
						message: `no queue for ${SECRET}`,
					},
					{ status: 400 },
				),
		});
		const unreachable = queueOver({
			SendMessage: () => {
				throw new TypeError(`cannot reach with ${TOKEN}`);
			},
		}).queue;
		for (const [one, text] of [
			[queue, "QueueDoesNotExist (400)"],
			[unreachable, "TypeError"],
		] as const) {
			const error = (await one
				.send({ id: "a", body: "private" })
				.catch((cause: unknown) => cause)) as Error;
			expect(error.message).toContain(text);
			const all = `${error.stack}${JSON.stringify(error)}${Bun.inspect(error)}`;
			for (const secret of [SECRET, TOKEN, "private"]) {
				expect(all).not.toContain(secret);
			}
		}
	});

	test("a declaration holds no credential, and says what it cannot use (#488)", () => {
		const refused: [object, string][] = [
			[{ url: "emails" }, "URL of a queue"],
			[{ url: `${URL_OF}.fifo` }, "standard queue"],
			[{ url: "http://queues.example/1/emails", region: "x" }, "https"],
			[{ url: "https://queues.example/1/emails" }, "region"],
			[{ url: "https://a:b@sqs.sa-east-1.amazonaws.com/1/q" }, "credentials"],
			[{ url: URL_OF, credentials: { accessKeyId: "a" } }, "a function"],
			[{ url: URL_OF, accessKeyId: "a" }, 'no "accessKeyId"'],
			[{ url: URL_OF, maxBytes: 10 }, "maxBytes"],
		];
		for (const [options, reason] of refused) {
			expect(() => sqsQueue(options as never)).toThrow(reason);
		}
		const queue = sqsQueue({ url: URL_OF });
		expect(queue.options).toEqual({ url: URL_OF });
		expect(queue.opaque).toBe(false);
		expect(sqsQueue({ url: URL_OF, credentials }).opaque).toBe(true);
		expect(queue.capabilities).toEqual({
			maxDelay: 900_000,
			uniqueKeys: false,
			ordering: false,
			maxBytes: 262_144,
		});
	});

	test("reads the messages of a Lambda event of its own queue only (#488)", () => {
		const { queue } = queueOver({});
		const record = (arn: string) => ({
			messageId: "m",
			receiptHandle: "r",
			body: "body",
			attributes: { ApproximateReceiveCount: "2" },
			eventSource: "aws:sqs",
			eventSourceARN: arn,
		});
		const own = "arn:aws:sqs:sa-east-1:123456789012:emails";
		expect(queue.messagesOf?.({ Records: [record(own)] })).toEqual([
			{ ...message, attempt: 2, heldFor: 0 },
		]);
		for (const event of [
			undefined,
			{},
			{ Records: [] },
			{ Records: [record(`${own}-2`)] },
			{ Records: [null] },
			{ Records: [{ ...record(own), eventSource: "aws:sns" }] },
		]) {
			expect(queue.messagesOf?.(event)).toBeUndefined();
		}
	});
});
