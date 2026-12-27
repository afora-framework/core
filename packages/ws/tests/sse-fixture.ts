import {
	applicationOf,
	blueprintOf,
	commandOf,
	type EventDefinition,
	entityOf,
	eventOf,
	inMemoryProvider,
	outputOf,
	repositoryOf,
	useCaseOf,
} from "@afora/core";
import { type HttpOptions, jwtOf, type SinkStage } from "@afora/core/adapters";
import { Delivery, deliveriesOf, outboxEvents } from "@afora/core/experimental";
import {
	type SseHooks,
	type SseOptions,
	sse,
	type WsHub,
	wsHub,
} from "../src/index";

const SECRET = "AFORA_SSE_TEST_SECRET";
process.env[SECRET] = "a-secret-of-at-least-thirty-two-characters";

/** The sink of any provider of HTTP. */
export type Sink = SinkStage<unknown, HttpOptions>;

export const AUTH = {
	auth: {
		jwt: { secret: { env: SECRET }, cookie: "session" },
		check: { repository: "Members", versionFrom: "sessionVersion" },
	},
};
const jwt = jwtOf({ secret: { env: SECRET } });

/** The body of a published event, for a hub that is given one by hand. */
export const eventOfTitle = (title: string) => ({
	name: "added",
	operation: "add",
	command: "Notes",
	entity: { title },
});

/** An application with members who sign in and notes whose events go through an outbox to a hub, under `sink`. */
export function live(
	sink: Sink,
	options: Partial<SseOptions> = {},
	{
		hooks,
		hub = wsHub(),
		provider = inMemoryProvider(),
	}: {
		hooks?: SseHooks;
		hub?: WsHub;
		provider?: ReturnType<typeof inMemoryProvider>;
	} = {},
) {
	class Member extends entityOf(
		blueprintOf((ctx) => ({ sessionVersion: ctx.integer })),
		{ change: ["sessionVersion"] },
	) {}
	class Note extends entityOf(
		blueprintOf((ctx) => ({ title: ctx.string })),
		{ onCreate: () => Added },
	) {}
	const Added: EventDefinition = eventOf("added", Note, async () => {});
	const Members = repositoryOf({
		entity: Member,
		actions: ["create", "findById", "update", "delete"],
	});
	const Notes = repositoryOf({ entity: Note, actions: ["create"] });
	const Deliveries = deliveriesOf();
	class Add extends useCaseOf({
		name: "Add",
		blueprint: blueprintOf((ctx) => ({ title: ctx.string })),
		response: blueprintOf((ctx) => ({ title: ctx.string })),
		dependencies: { notes: Notes },
		route: { method: "post", path: "/notes" },
	}) {
		override async execute({ notes = this.dependencies.notes } = {}) {
			await notes.create(new Note({ title: this.input.title }));
			return { title: this.input.title };
		}
	}
	const NotesCommand = commandOf({
		name: "Notes",
		useCases: { add: Add },
		transaction: true,
		events: outboxEvents({ publisher: "live", topic: "notes" }),
	});
	const Api = outputOf({
		name: "Api",
		commands: [NotesCommand],
		pipe: [
			sse(
				{
					path: "/events",
					topics: ["notes", "tasks/*"],
					publisher: "live",
					resume: true,
					...options,
				},
				hooks,
			),
			sink,
		],
	});
	const App = applicationOf({
		name: "live",
		entities: { Member, Note, Delivery },
		repositories: { Members, Notes, Deliveries },
		useCases: { Add },
		commands: { Notes: NotesCommand },
		outputs: { Api },
		publishers: { live: hub },
		delivery: { repository: Deliveries },
		provider,
	});
	const member = async (given: { expiresIn?: number } = {}) => {
		const created = await App.repositories.Members.create(
			new Member({ sessionVersion: 0 }),
		);
		const token = await jwt.sign(
			{ subject: created.id, scopes: [], claims: { ver: 0 } },
			given,
		);
		return {
			id: created.id,
			token,
			headers: { authorization: `Bearer ${token}` },
			/** Every token of the member stops working. */
			async signOut() {
				created.change.sessionVersion(1);
				await App.repositories.Members.update(created);
			},
		};
	};
	return {
		App,
		hub,
		provider,
		member,
		build: () => App.outputs.Api.build(),
		/** Adds notes and sends their events. */
		async add(...titles: string[]) {
			for (const title of titles) {
				await App.commands.Notes.run("add", { title });
			}
			await App.deliveries.drain();
		},
	};
}

export interface Received {
	readonly id: string;
	readonly event: string;
	readonly data: string;
}

/** A client of a stream, which reads as the standard says; `next` gives `undefined` at its end. */
export async function follow(
	url: string,
	headers: Record<string, string> = {},
) {
	const abort = new AbortController();
	const response = await fetch(url, { headers, signal: abort.signal });
	const reader = response.body?.getReader();
	const decoder = new TextDecoder();
	const events: Received[] = [];
	let text = "";
	let lastId = "";
	let comments = 0;
	const next = async (): Promise<Received | undefined> => {
		for (;;) {
			const ready = events.shift();
			if (ready) return ready;
			const at = text.indexOf("\n\n");
			if (at >= 0) {
				const block = text.slice(0, at);
				text = text.slice(at + 2);
				const data: string[] = [];
				let event = "message";
				for (const line of block.split("\n")) {
					if (line.startsWith(":")) comments += 1;
					const [, field, value = ""] = /^([a-z]+): ?(.*)$/s.exec(line) ?? [];
					if (field === "id") lastId = value;
					if (field === "event") event = value;
					if (field === "data") data.push(value);
				}
				if (data.length > 0) {
					events.push({ id: lastId, event, data: data.join("\n") });
				}
				continue;
			}
			const read = await reader?.read();
			if (!read || read.done) return undefined;
			text += decoder.decode(read.value, { stream: true });
		}
	};
	return {
		status: response.status,
		headers: response.headers,
		next,
		/** The title of the note of the next event. */
		async title() {
			const event = await next();
			return event && JSON.parse(event.data).event?.entity?.title;
		},
		problem: async () => JSON.parse(await text0()),
		get lastId() {
			return lastId;
		},
		get comments() {
			return comments;
		},
		close: () => abort.abort(),
	};
	async function text0() {
		let all = "";
		for (;;) {
			const read = await reader?.read();
			if (!read || read.done) return all;
			all += decoder.decode(read.value, { stream: true });
		}
	}
}

/** Waits until `check` holds. */
export async function until(check: () => boolean, ms = 4000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error("It did not happen in time.");
		await Bun.sleep(10);
	}
}
