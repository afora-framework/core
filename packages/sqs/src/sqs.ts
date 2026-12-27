import { blueprintOf, environmentOf } from "@afora/core";
import {
	type QueueBackend,
	type QueueMessage,
	queueBackendOf,
} from "@afora/core/experimental";
import { InvalidSqsDeclaration, SqsRequestFailed } from "./exceptions";
import { type AwsCredentials, signedHeadersOf } from "./sigv4";

/** The `fetch` the backend calls: the global one, or one the application passes. */
export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** What {@link sqsQueue} takes. All but `credentials` and `fetch` are JSON. */
export interface SqsQueueOptions {
	/**
	 * The URL of the queue, as SQS gives it:
	 * `https://sqs.us-east-1.amazonaws.com/123456789012/emails`. A standard
	 * queue, not a FIFO one. Over http only on loopback.
	 */
	readonly url: string;
	/** The region the requests are signed for; read from `url` when it is one of AWS. */
	readonly region?: string;
	/**
	 * The most bytes of a message, from 1024 to 1048576: at most the
	 * `MaximumMessageSize` of the queue.
	 *
	 * @default 262144
	 */
	readonly maxBytes?: number;
	/**
	 * Dangerous. Accepts an `http:` URL on a host other than loopback, where the
	 * messages and the session token travel in the clear. Only for a server on
	 * a network you control, such as a test container.
	 */
	readonly insecure?: boolean;
	/**
	 * Gives the credentials of each request, for those that rotate, such as the
	 * ones of a role. `SqsCredentials`, from the environment, without it. An
	 * `afora.json` imports a queue that has it.
	 */
	readonly credentials?: () => AwsCredentials | Promise<AwsCredentials>;
	/** The `fetch` to call; the global one by default. */
	readonly fetch?: Fetch;
}

/**
 * The credentials of `sqsQueue`, read from the process variables every AWS
 * client reads: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, for
 * temporary credentials, `AWS_SESSION_TOKEN`. Loaded on first use.
 */
export const SqsCredentials = environmentOf(
	blueprintOf((ctx) => ({
		AWS_ACCESS_KEY_ID: ctx.string,
		AWS_SECRET_ACCESS_KEY: ctx.string,
		AWS_SESSION_TOKEN: ctx.optional.string,
	})),
);

const KEYS = ["url", "region", "maxBytes", "insecure", "credentials", "fetch"];
const REGION = /^[a-z0-9-]{1,32}$/;
/** The hosts of SQS, old and new ones, with the region of each. */
const AWS_HOST =
	/^(?:(?:sqs|sqs-fips)\.([a-z0-9-]+)|([a-z0-9-]+)\.queue)\.(?:amazonaws\.com(?:\.cn)?|api\.aws)$/;
/** The longest delay of SQS. */
const MAX_DELAY = 900;
/** The most messages one receive gives, and the longest it waits, in seconds. */
const MAX_RECEIVE = 10;
const MAX_WAIT = 20;
/** For how long a message is held when the queue says 0, in seconds. */
const VISIBILITY = 30;
/** The milliseconds a request may take, besides what SQS was told to wait. */
const TIMEOUT = 10_000;

const declare = (reason: string): never => {
	throw new InvalidSqsDeclaration({ source: "sqsQueue", details: { reason } });
};

const isLoopback = (hostname: string): boolean =>
	hostname === "localhost" ||
	hostname === "[::1]" ||
	/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The URL of a queue, checked. */
function queueUrlOf(value: unknown, insecure: boolean): URL {
	if (typeof value !== "string" || !URL.canParse(value)) {
		return declare("The url of sqsQueue is the URL of a queue.");
	}
	const url = new URL(value);
	if (
		(url.protocol !== "https:" && url.protocol !== "http:") ||
		url.username !== "" ||
		url.password !== "" ||
		url.search !== "" ||
		url.hash !== "" ||
		!/\/[^/]+\/[^/]+$/.test(url.pathname)
	) {
		declare(
			"The url of sqsQueue is https://<host>/<account>/<queue>, with no query or credentials.",
		);
	}
	if (url.protocol === "http:" && !insecure && !isLoopback(url.hostname)) {
		declare(
			"The url of sqsQueue is https, or http on loopback (localhost, 127.0.0.0/8, ::1); insecure: true accepts http elsewhere, in the clear.",
		);
	}
	if (url.pathname.endsWith(".fifo")) {
		declare("sqsQueue takes a standard queue, not a FIFO one.");
	}
	return url;
}

/** How SQS says that a queue has dead messages. */
function deadQueueOf(url: URL, policy: unknown): string | undefined {
	if (typeof policy !== "string") return undefined;
	let arn: unknown;
	try {
		arn = JSON.parse(policy)?.deadLetterTargetArn;
	} catch {
		return undefined;
	}
	const [, , , , account, name] = typeof arn === "string" ? arn.split(":") : [];
	if (!account || !name) return undefined;
	// Of the account and the region of the queue: SQS takes no other.
	const at = url.pathname.split("/").slice(0, -2).join("/");
	return `${url.origin}${at}/${account}/${name}`;
}

/**
 * The jobs of a queue on Amazon SQS: the `backend` of one of the `queues` of
 * `applicationOf`. It speaks the JSON protocol of SQS over `fetch`, signed by
 * AWS Signature Version 4 through Web Crypto: no SDK, so it loads on Bun,
 * Node >= 22 and Workers.
 *
 * SQS owns the attempts: a job that fails is received again after the
 * visibility timeout of the queue, and goes to its dead-letter queue after the
 * `maxReceiveCount` of its redrive policy. The credentials may
 * `sqs:SendMessage`, and to work the queue `sqs:ReceiveMessage`,
 * `sqs:DeleteMessage`, `sqs:ChangeMessageVisibility` and
 * `sqs:GetQueueAttributes`, with `sqs:SendMessage` on the dead-letter queue.
 *
 * @throws {@link InvalidSqsDeclaration} for an option it cannot use.
 */
export function sqsQueue(options: SqsQueueOptions): QueueBackend {
	if (!isObject(options)) declare("Expected the options of sqsQueue.");
	const unknown = Object.keys(options).find((key) => !KEYS.includes(key));
	if (unknown !== undefined) declare(`sqsQueue takes no "${unknown}".`);
	const { insecure, maxBytes = 262_144, credentials } = options;
	if (insecure !== undefined && typeof insecure !== "boolean") {
		declare("The insecure of sqsQueue is true or false.");
	}
	if (
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 1024 ||
		maxBytes > 1_048_576
	) {
		declare("The maxBytes of sqsQueue is a whole number, 1024 to 1048576.");
	}
	if (credentials !== undefined && typeof credentials !== "function") {
		declare(
			"The credentials of sqsQueue are a function that gives them: a declaration holds none.",
		);
	}
	const url = queueUrlOf(options.url, insecure === true);
	const [, modern, legacy] = AWS_HOST.exec(url.hostname) ?? [];
	const region = options.region ?? modern ?? legacy;
	if (typeof region !== "string" || !REGION.test(region)) {
		return declare(
			"Give the region of sqsQueue (us-east-1): its url does not say it.",
		);
	}
	const [account, name] = url.pathname.split("/").slice(-2) as [string, string];

	const credentialsOf = async (): Promise<AwsCredentials> => {
		if (credentials === undefined) {
			const env = SqsCredentials.load();
			return {
				accessKeyId: env.AWS_ACCESS_KEY_ID,
				secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
				...(env.AWS_SESSION_TOKEN === undefined
					? {}
					: { sessionToken: env.AWS_SESSION_TOKEN }),
			};
		}
		const given = await credentials();
		if (
			typeof given?.accessKeyId !== "string" ||
			given.accessKeyId === "" ||
			typeof given.secretAccessKey !== "string" ||
			given.secretAccessKey === ""
		) {
			throw new SqsRequestFailed({
				source: "sqsQueue",
				details: { action: "signing", detail: "MissingCredentials" },
			});
		}
		return given;
	};

	const call = async (
		action: string,
		input: object,
		{ wait = 0, signal }: { wait?: number; signal?: AbortSignal } = {},
	): Promise<Record<string, unknown>> => {
		const failed = (detail?: string, status?: number): never => {
			throw new SqsRequestFailed({
				source: "sqsQueue",
				details: {
					action,
					...(status === undefined ? {} : { status }),
					...(detail === undefined ? {} : { detail }),
				},
			});
		};
		const body = JSON.stringify(input);
		const headers = await signedHeadersOf({
			host: url.host,
			target: `AmazonSQS.${action}`,
			body,
			region,
			service: "sqs",
			credentials: await credentialsOf(),
			date: new Date(),
		});
		const timeout = AbortSignal.timeout(TIMEOUT + wait);
		let status: number;
		let answer: unknown;
		try {
			const response = await (options.fetch ?? globalThis.fetch)(
				`${url.origin}/`,
				{
					method: "POST",
					headers,
					body,
					// A redirect would take the signature and the message elsewhere.
					redirect: "manual",
					signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
				},
			);
			status = response.status;
			const text = await response.text();
			try {
				answer = text === "" ? {} : JSON.parse(text);
			} catch {
				answer = undefined;
			}
		} catch (error) {
			return failed(error instanceof Error ? error.name : "FetchFailed");
		}
		if (status !== 200) {
			const type = isObject(answer) ? answer.__type : undefined;
			const code =
				typeof type === "string"
					? /(?:^|#)([A-Za-z0-9.]{1,64})$/.exec(type)?.[1]
					: undefined;
			return failed(code, status);
		}
		return isObject(answer) ? answer : failed("InvalidAnswer", status);
	};

	/** What the queue says of itself, asked once. */
	let settings:
		| Promise<{ readonly visibility: number; readonly dead?: string }>
		| undefined;
	const settingsOf = () => {
		settings ??= (async () => {
			const { Attributes } = await call("GetQueueAttributes", {
				QueueUrl: options.url,
				AttributeNames: ["All"],
			});
			const given = isObject(Attributes) ? Attributes : {};
			const visibility = Number(given.VisibilityTimeout);
			const dead = deadQueueOf(url, given.RedrivePolicy);
			return {
				visibility: visibility > 0 ? visibility : VISIBILITY,
				...(dead === undefined ? {} : { dead }),
			};
		})();
		// Asked again after a failure.
		settings.catch(() => {
			settings = undefined;
		});
		return settings;
	};
	const hold = (message: QueueMessage, seconds: number) =>
		call("ChangeMessageVisibility", {
			QueueUrl: options.url,
			ReceiptHandle: message.receipt,
			VisibilityTimeout: seconds,
		});
	/**
	 * What another system wrote beside the body, for the dead-letter queue: as
	 * SQS keeps it on a message it moves itself.
	 */
	const attributesOf = new WeakMap<QueueMessage, object>();
	const withAttributes = (message: QueueMessage, given: unknown) => {
		const attributes = sentAttributesOf(given);
		if (attributes !== undefined) attributesOf.set(message, attributes);
		return message;
	};
	const remove = (message: QueueMessage) =>
		call("DeleteMessage", {
			QueueUrl: options.url,
			ReceiptHandle: message.receipt,
		});

	return queueBackendOf({
		name: "sqs",
		options: {
			url: options.url,
			region: options.region,
			maxBytes: options.maxBytes,
			insecure,
		},
		// AWS names one queue by more than one host.
		address: `${AWS_HOST.test(url.hostname) ? region : url.host}${url.pathname}`,
		opaque: credentials !== undefined || options.fetch !== undefined,
		capabilities: {
			maxDelay: MAX_DELAY * 1000,
			uniqueKeys: false,
			ordering: false,
			maxBytes,
		},
		async send({ body, delay = 0 }) {
			await call("SendMessage", {
				QueueUrl: options.url,
				MessageBody: body,
				// Always given: the default of the queue is not for a job sent now.
				DelaySeconds: Math.min(Math.ceil(delay / 1000), MAX_DELAY),
			});
			return undefined;
		},
		async receive({ max, wait, signal }) {
			const { visibility } = await settingsOf();
			// A second at least: with none, SQS asks some of its servers only, and
			// may answer that there is nothing while there is.
			const seconds = Math.min(Math.max(1, Math.floor(wait / 1000)), MAX_WAIT);
			const { Messages } = await call(
				"ReceiveMessage",
				{
					QueueUrl: options.url,
					MaxNumberOfMessages: Math.min(max, MAX_RECEIVE),
					WaitTimeSeconds: seconds,
					VisibilityTimeout: visibility,
					AttributeNames: ["ApproximateReceiveCount"],
					MessageAttributeNames: ["All"],
				},
				{ wait: seconds * 1000, signal },
			);
			return (Array.isArray(Messages) ? Messages : []).map((message) =>
				withAttributes(
					{
						id: String(message.MessageId),
						body: String(message.Body),
						attempt: attemptOf(message.Attributes),
						receipt: String(message.ReceiptHandle),
						heldFor: visibility * 1000,
					},
					message.MessageAttributes,
				),
			);
		},
		async extend(message) {
			await hold(message, Math.ceil(message.heldFor / 1000));
		},
		async done(message) {
			await remove(message);
		},
		async release(message) {
			await hold(message, 0);
		},
		async reject(message) {
			const { dead } = await settingsOf();
			if (dead === undefined) return false;
			const attributes = attributesOf.get(message);
			await call("SendMessage", {
				QueueUrl: dead,
				MessageBody: message.body,
				...(attributes === undefined ? {} : { MessageAttributes: attributes }),
			});
			await remove(message);
			return true;
		},
		messagesOf(event) {
			const records = isObject(event) ? event.Records : undefined;
			if (!Array.isArray(records) || records.length === 0) return undefined;
			const ours = records.every((record) => {
				if (!isObject(record) || record.eventSource !== "aws:sqs") return false;
				const [, , , at, owner, queue] = String(record.eventSourceARN).split(
					":",
				);
				return at === region && owner === account && queue === name;
			});
			if (!ours) return undefined;
			return records.map((record) =>
				withAttributes(
					{
						id: String(record.messageId),
						body: String(record.body),
						attempt: attemptOf(record.attributes),
						receipt: String(record.receiptHandle),
						// The platform holds it, for as long as the queue says.
						heldFor: 0,
					},
					record.messageAttributes,
				),
			);
		},
	});
}

/**
 * The attributes of a message as `SendMessage` takes them: SQS gives them by
 * the same names, and Lambda by names in lower case.
 */
function sentAttributesOf(given: unknown): object | undefined {
	if (!isObject(given)) return undefined;
	const found = Object.entries(given).flatMap(
		([name, one]): [string, object][] => {
			if (!isObject(one)) return [];
			const DataType = one.DataType ?? one.dataType;
			const StringValue = one.StringValue ?? one.stringValue;
			const BinaryValue = one.BinaryValue ?? one.binaryValue;
			if (typeof DataType !== "string") return [];
			if (typeof StringValue === "string") {
				return [[name, { DataType, StringValue }]];
			}
			return typeof BinaryValue === "string"
				? [[name, { DataType, BinaryValue }]]
				: [];
		},
	);
	return found.length === 0 ? undefined : Object.fromEntries(found);
}

/** How many times a message was received, as its attributes say. */
function attemptOf(attributes: unknown): number {
	const count = Number(
		isObject(attributes) ? attributes.ApproximateReceiveCount : undefined,
	);
	return Number.isSafeInteger(count) && count > 0 ? count : 1;
}

/**
 * The queue catalog of the package, the `"afora".queues` field of its
 * package.json: what an `afora.json` names as
 * `{ "use": "sqs", "options": { "url": "https://..." } }`.
 */
export const queues = [
	{
		name: "sqs",
		module: "@afora/sqs",
		export: "sqsQueue",
		description:
			"The jobs of a queue on Amazon SQS (experimental), a standard queue, over fetch signed with SigV4. The credentials are read from AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_SESSION_TOKEN.",
		capabilities: {
			maxDelay: MAX_DELAY * 1000,
			uniqueKeys: false,
			ordering: false,
		},
		options: {
			type: "object",
			additionalProperties: false,
			required: ["url"],
			properties: {
				url: { type: "string", minLength: 1 },
				region: { type: "string" },
				maxBytes: { type: "integer", minimum: 1024, maximum: 1_048_576 },
				insecure: { type: "boolean" },
			},
		},
	},
] as const;
