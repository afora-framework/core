import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	commandOf,
	inMemoryProvider,
	outputOf,
	useCaseOf,
} from "@afora/core";
import { CurrentDelivery, messages } from "@afora/core/experimental";
import { sqsQueue } from "@afora/sqs";
import { lambdaQueueHandler, type SqsEvent } from "../src/index";

const URL_ = "https://sqs.us-east-1.amazonaws.com/123456789012/orders";
const ARN = "arn:aws:sqs:us-east-1:123456789012:orders";

let stop = async (): Promise<void> => {};
afterEach(() => stop());

/** An application that reads the queue of another system, and what it was asked of SQS. */
function shop(
	handler: (id: string) => unknown = () => {},
	concurrency: number | undefined = 1,
) {
	const ran: { orderId: string; id?: string; attempt?: number }[] = [];
	const asked: string[] = [];
	class Receive extends useCaseOf({
		name: "Receive",
		blueprint: blueprintOf((ctx) => ({ orderId: ctx.string })),
		response: blueprintOf(() => ({})),
		dependencies: { delivery: CurrentDelivery },
	}) {
		async execute({ delivery } = this.dependencies) {
			ran.push({ orderId: this.input.orderId, ...delivery });
			await handler(this.input.orderId);
			return {};
		}
	}
	const Orders = commandOf({ name: "Orders", useCases: { receive: Receive } });
	let starts = 0;
	const App = applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		useCases: { Receive },
		commands: { Orders },
		queues: {
			orders: {
				concurrency,
				backend: sqsQueue({
					url: URL_,
					region: "us-east-1",
					credentials: () => ({ accessKeyId: "x", secretAccessKey: "x" }),
					fetch: (async (_url: unknown, init: RequestInit) => {
						const target = new Headers(init.headers).get("x-amz-target");
						asked.push(String(target).split(".")[1] as string);
						return Response.json({
							Attributes: {
								VisibilityTimeout: "30",
								RedrivePolicy: JSON.stringify({
									deadLetterTargetArn: `${ARN}-dead`,
									maxReceiveCount: 5,
								}),
							},
						});
					}) as never,
				}),
			},
		},
		outputs: {
			Incoming: outputOf({
				name: "Incoming",
				commands: [Orders],
				pipe: [
					messages({
						queue: "orders",
						operation: "Orders.receive",
						input: { orderId: "$message.id" },
					}),
				],
			}),
		},
	});
	stop = () => App.stop();
	const handler_ = lambdaQueueHandler({
		start: () => {
			starts++;
			return App.start();
		},
		queues: App.queues,
	});
	return { handler: handler_, ran, asked, starts: () => starts };
}

const eventOf = (bodies: Record<string, unknown>, arn = ARN): SqsEvent => ({
	Records: Object.entries(bodies).map(([messageId, body]) => ({
		messageId,
		receiptHandle: `receipt-${messageId}`,
		body: JSON.stringify(body),
		attributes: { ApproximateReceiveCount: "2" },
		eventSource: "aws:sqs",
		eventSourceARN: arn,
		awsRegion: "us-east-1",
	})),
});
const contextOf = (left: () => number = () => 30_000) => ({
	awsRequestId: "r1",
	getRemainingTimeInMillis: left,
});

describe("lambdaQueueHandler", () => {
	test("answers with the messages that failed, and only those (#489)", async () => {
		const { handler, ran, asked, starts } = shop((id) => {
			if (id === "b") throw new Error("down");
		});
		const event = eventOf({
			m1: { id: "a" },
			m2: { id: "b" },
			m3: { id: "c" },
		});
		expect(await handler(event, contextOf())).toEqual({
			batchItemFailures: [{ itemIdentifier: "m2" }],
		});
		expect(ran.map(({ id, attempt }) => [id, attempt])).toEqual([
			["m1", 2],
			["m2", 2],
			["m3", 2],
		]);
		// Lambda deletes and holds them itself.
		expect(asked).toEqual([]);
		await handler(eventOf({ m4: { id: "d" } }), contextOf());
		expect(starts()).toBe(1);
	});

	test("an invalid message goes to the dead ones, and is not delivered again (#489)", async () => {
		const { handler, ran, asked } = shop();
		const event = eventOf({ m1: { id: 7 }, m2: { id: "a" } });
		expect(await handler(event, contextOf())).toEqual({
			batchItemFailures: [],
		});
		expect(asked).toEqual([
			"GetQueueAttributes",
			"SendMessage",
			"DeleteMessage",
		]);
		expect(ran.length).toBe(1);
	});

	test("near the end of the invocation it starts none, and gives them back (#489)", async () => {
		let left = 10_000;
		const { handler, ran } = shop(() => {
			left = 1500;
		});
		const event = eventOf({
			m1: { id: "a" },
			m2: { id: "b" },
			m3: { id: "c" },
		});
		expect(
			await handler(
				event,
				contextOf(() => left),
			),
		).toEqual({
			batchItemFailures: [{ itemIdentifier: "m2" }, { itemIdentifier: "m3" }],
		});
		expect(ran.length).toBe(1);
	});

	test("answers before the end with what still runs among the failed, also when it is used again (#489)", async () => {
		const ends = Date.now() + 1000;
		let end = () => {};
		const slow = new Promise<void>((resolve) => {
			end = resolve;
		});
		const { handler, ran } = shop(
			(id) => (id === "slow" ? slow : undefined),
			5,
		);
		const event = eventOf({
			m1: { id: "a" },
			m2: { id: "slow" },
			m3: { id: 7 },
			m4: { id: "b" },
		});
		expect(
			await handler(
				event,
				contextOf(() => ends - Date.now()),
			),
		).toEqual({ batchItemFailures: [{ itemIdentifier: "m2" }] });
		expect(Date.now()).toBeLessThan(ends);
		expect(
			await handler(
				eventOf({ m2: { id: "slow" }, m5: { id: "c" } }),
				contextOf(),
			),
		).toEqual({ batchItemFailures: [{ itemIdentifier: "m2" }] });
		expect(ran.map(({ orderId }) => orderId)).toEqual(["a", "slow", "b", "c"]);
		end();
	});

	test("an event of another queue fails the invocation (#489)", async () => {
		const { handler } = shop();
		await expect(
			handler(eventOf({ m1: {} }, `${ARN}-other`), contextOf()),
		).rejects.toThrow("not of a queue");
	});
});
