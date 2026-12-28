import { afterEach, describe, expect, test } from "bun:test";
import { compileRoutes, type HttpRequest, sinkOf } from "../../adapters";
import {
	applicationOf,
	blueprintOf,
	CallAborted,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	memoryLogProvider,
	outputOf,
	repositoryOf,
	resetApplication,
	useCaseOf,
} from "../../index";
import { Delivery, deliveriesOf } from "../../std/delivery";

// #675: an aborted call keeps its writes, and so their events.

afterEach(() => resetApplication());

class Charge extends entityOf(
	blueprintOf((ctx) => ({ step: ctx.string })),
	{
		onCreate: () => Charged,
	},
) {
	whisper() {
		this.emit(Whispered);
	}
}
const Charged: EventDefinition = eventOf("charged", Charge, async () => {});
// Not declared by the entity, so a command without a transaction may raise it.
const Whispered: EventDefinition = eventOf("whispered", Charge, async () => {});

/** Holds the generator until the test lets it go on. */
let release = Promise.withResolvers<void>();

function shop({ events }: { events?: () => void } = {}) {
	release = Promise.withResolvers<void>();
	const heard: string[] = [];
	const issued: string[] = [];
	const log = memoryLogProvider();
	const Charges = repositoryOf({ entity: Charge, actions: ["create"] });
	const Deliveries = deliveriesOf({});
	class Generate extends useCaseOf({
		name: "Generate",
		blueprint: blueprintOf((ctx) => ({ mode: ctx.optional.string })),
		parts: blueprintOf((ctx) => ({ text: ctx.string })),
		response: blueprintOf((ctx) => ({ ok: ctx.boolean })),
		dependencies: { charges: Charges },
		route: { method: "post", path: "/generate" },
	}) {
		override async *execute({ charges = this.dependencies.charges } = {}) {
			const { mode } = this.input;
			const before = new Charge({ step: "before" });
			before.whisper();
			await charges.create(before);
			try {
				if (mode === "throws") throw new Error("broke");
				yield { text: "first" };
				if (mode === "held") {
					await release.promise;
					await charges.create(new Charge({ step: "while aborted" }));
				}
				yield { text: "second" };
				return { ok: true };
			} finally {
				await charges.create(new Charge({ step: "finally" }));
			}
		}
	}
	class Issue extends useCaseOf({
		name: "Issue",
		blueprint: blueprintOf((ctx) => ({ step: ctx.string })),
		response: blueprintOf(() => ({})),
	}) {
		override async execute() {
			issued.push(this.input.step);
			return {};
		}
	}
	const Chat = commandOf({
		name: "Chat",
		useCases: { generate: Generate },
		events: (raised) => {
			events?.();
			for (const { name, entity } of raised) {
				if (name === "charged") heard.push((entity as Charge).step);
			}
		},
	});
	const Desk = commandOf({ name: "Desk", useCases: { issue: Issue } });
	const Api = outputOf({
		name: "Api",
		commands: [Chat],
		pipe: [
			sinkOf({
				name: "test",
				build: (operations, _, context) =>
					compileRoutes(operations, {}, context, { source: "test" }),
			})(),
		],
	});
	const App = applicationOf({
		name: "shop",
		provider: inMemoryProvider(),
		entities: { Charge, Delivery },
		repositories: { Charges, Deliveries },
		useCases: { Generate, Issue },
		commands: { Chat, Desk },
		outputs: { Api },
		delivery: { repository: Deliveries },
		log: { providers: [log], level: "debug" },
		subscriptions: {
			issueOnWhisper: {
				on: "Charge.whispered",
				run: "Desk.issue",
				input: { step: "$event.step" },
			},
		},
	});
	App.start({ replace: true });
	/** Resolves once `count` events reached the policy. */
	const settled = async (count: number) => {
		for (let i = 0; i < 200 && heard.length < count; i++) await Bun.sleep(1);
	};
	return { App, heard, issued, log, settled };
}

/** Runs until the first part, then aborts. */
async function aborted(
	App: ReturnType<typeof shop>["App"],
	mode?: string,
): Promise<unknown> {
	const controller = new AbortController();
	return App.commands.Chat.run(
		"generate",
		{ mode },
		{ signal: controller.signal, onPart: () => controller.abort() },
	).then(
		() => undefined,
		(error: unknown) => error,
	);
}

describe("the events of an aborted call", () => {
	test("reach the policy, those of the finally included (#675)", async () => {
		const { App, heard, settled } = shop();
		expect(await aborted(App)).toBeInstanceOf(CallAborted);
		await settled(2);
		expect(heard).toEqual(["before", "finally"]);
	});

	test("follow once the generator settles, after the rejection (#675)", async () => {
		const { App, heard, settled } = shop();
		const controller = new AbortController();
		const call = App.commands.Chat.run(
			"generate",
			{ mode: "held" },
			{
				signal: controller.signal,
				// Aborted while the generator awaits, not while a part is taken.
				onPart: () => void setTimeout(() => controller.abort(), 5),
			},
		);
		await expect(call).rejects.toBeInstanceOf(CallAborted);
		expect(heard).toEqual([]);
		release.resolve();
		await settled(3);
		expect(heard).toEqual(["before", "while aborted", "finally"]);
	});

	test("run their subscriptions through deliveries (#675)", async () => {
		const { App, issued, settled } = shop();
		await aborted(App);
		await settled(2);
		expect((await App.deliveries.drain()).done).toBe(1);
		expect(issued).toEqual(["before"]);
	});

	test("are delivered when an HTTP client leaves the stream (#675)", async () => {
		const { App, heard, settled } = shop();
		const request: HttpRequest = {
			param: () => undefined,
			query: () => ({}),
			header: (name) =>
				name === "accept"
					? "text/event-stream"
					: name === "content-type"
						? "application/json"
						: undefined,
			text: () => "{}",
			takesStream: true,
		};
		const [route] = App.outputs.Api.build().routes;
		if (!route) throw new Error("no route");
		const { stream } = await route.handle(request);
		if (!stream) throw new Error("no stream");
		const reader = stream.getReader();
		await reader.read();
		await reader.cancel();
		await settled(2);
		expect(heard).toEqual(["before", "finally"]);
	});

	test("stop waits for them (#675)", async () => {
		const { App, heard } = shop();
		const controller = new AbortController();
		const call = App.commands.Chat.run(
			"generate",
			{ mode: "held" },
			{
				signal: controller.signal,
				onPart: () => void setTimeout(() => controller.abort(), 5),
			},
		);
		await call.catch(() => {});
		setTimeout(() => release.resolve(), 10);
		await App.stop();
		expect(heard).toEqual(["before", "while aborted", "finally"]);
	});

	test("that fail in the policy are logged, not left unhandled (#675)", async () => {
		const { App, log } = shop({
			events: () => {
				throw new Error("the handler broke");
			},
		});
		await aborted(App);
		await App.stop();
		expect(
			log.entries.filter(
				({ event, level }) => event === "command-failed" && level === "warn",
			),
		).toHaveLength(1);
	});

	test("an ordinary error leaves them where they were (#675)", async () => {
		const { App, heard } = shop();
		await expect(
			App.commands.Chat.run("generate", { mode: "throws" }),
		).rejects.toThrow();
		await App.stop();
		expect(heard).toEqual([]);
	});
});
