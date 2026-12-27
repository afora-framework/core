import type { PublishedEvent } from "@afora/core";
import { hears, type WsHub, type WsSocket } from "./hub";
import { after } from "./timer";
import { ROOM_TOPIC } from "./topics";

/** Who is in a room: an id of its own, what the view of the room gives, and its state. */
export interface RoomMember {
	/** Of this member in this room: another tab of the same person has another. */
	readonly id: string;
	/** What `member` of the room gives of the caller; absent without it. */
	readonly member?: unknown;
	/** The last state it sent; absent in a room without `state`. */
	readonly state?: unknown;
}

/** The members of a room, in every process, as this one knows them. */
export interface RoomPresence {
	readonly count: number;
	readonly members: readonly RoomMember[];
}

/** What the members of a room are sent; the changes of a moment are one push. */
export interface RoomPush {
	readonly room: string;
	readonly joined?: readonly RoomMember[];
	/** The state of those who sent another one. */
	readonly changed?: readonly Pick<RoomMember, "id" | "state">[];
	/** The ids of those who left. */
	readonly left?: readonly string[];
	readonly count: number;
}

/** A member of this process, as the session that holds it. */
export interface Seat {
	send(push: string): void;
	/** When the client last said something, by `performance.now()`. */
	seen(): number;
	/** It said nothing for too long, and is out. */
	silent(): void;
}

/** A member, and the version of what is known of it. */
interface Known extends RoomMember {
	readonly v: number;
}

/** What the processes with a room tell each other. A `beat` lists every member of its process. */
interface RoomMessage {
	readonly from: string;
	readonly ask?: true;
	readonly beat?: readonly (readonly [id: string, v: number])[];
	readonly set?: readonly Known[];
	readonly left?: readonly string[];
}

/** The least time between two pushes of a room, and between two messages of it to the other processes. */
const FLUSH_MS = 50;
/** How long a process that opens a room waits for the others to say who is there. */
const ANSWER_MS = 200;
/** A process says who it has every 3 of the 10 parts of `leaveAfterSeconds`. */
const PARTS = 10;
const BEAT = 3;
/** The most processes a room keeps members of. */
const MAX_PEERS = 1000;
/** About the most characters of members in one message between processes. */
const MAX_BATCH = 200_000;

const isName = (value: unknown): value is string =>
	typeof value === "string" && value !== "" && value.length <= 64;
const isListOf = (value: unknown, is: (item: unknown) => boolean) =>
	value === undefined || (Array.isArray(value) && value.every(is));
const isPair = (value: unknown) =>
	Array.isArray(value) && isName(value[0]) && Number.isSafeInteger(value[1]);
const isKnown = (value: unknown) => {
	const { id, v } = (value ?? {}) as Partial<Known>;
	return isName(id) && Number.isSafeInteger(v);
};

/** The message in what a hub sent, or `undefined`: another process may be of any version. */
function messageIn(text: string): RoomMessage | undefined {
	let given: Partial<Record<keyof RoomMessage, unknown>> | undefined;
	try {
		given = JSON.parse(text)?.event?.entity ?? undefined;
	} catch {
		return undefined;
	}
	return given !== undefined &&
		isName(given.from) &&
		isListOf(given.beat, isPair) &&
		isListOf(given.set, isKnown) &&
		isListOf(given.left, isName)
		? (given as RoomMessage)
		: undefined;
}

const shown = ({ id, member, state }: RoomMember): RoomMember => ({
	id,
	...(member === undefined ? {} : { member }),
	...(state === undefined ? {} : { state }),
});

/** One room, as a process that has members in it, or reads it, holds it. */
export interface Room {
	/** Settles once the other processes had the time to say who is there. */
	readonly ready: Promise<void>;
	count(): number;
	presence(): RoomPresence;
	/** The id of the new member, or `undefined` when the room is full. */
	join(seat: Seat, given: Omit<RoomMember, "id">): string | undefined;
	update(id: string, state: unknown): void;
	leave(id: string): void;
	/** Keeps the room open until what it gives is called; one that was `read` may stay for the next read. */
	hold(read: boolean): () => void;
}

/** Opens a room: `closed` is called when nobody of this process needs it. */
export function openRoom({
	hub,
	self,
	tenant,
	name,
	leaveAfterMs,
	maxMembers,
	mayLinger,
	closed,
}: {
	readonly hub: WsHub;
	/** What tells this process from the others. */
	readonly self: string;
	readonly tenant: string | null;
	readonly name: string;
	readonly leaveAfterMs: number;
	readonly maxMembers: number;
	/** Whether a room that was read may stay open for the next read. */
	readonly mayLinger: () => boolean;
	readonly closed: () => void;
}): Room {
	const topic = `${ROOM_TOPIC}${JSON.stringify([tenant, name])}`;
	const partMs = leaveAfterMs / PARTS;
	const locals = new Map<string, Known & { readonly seat: Seat }>();
	const peers = new Map<string, { at: number; members: Map<string, Known> }>();
	/** Those the members of this process know of. */
	const told = new Set<string>();
	/** Those they are to be told of. */
	const touched = new Set<string>();
	/** What the other processes are to be told. */
	const set = new Set<string>();
	const left = new Set<string>();
	let asks = false;
	let answers = false;
	let version = 0;
	let held = 0;
	let readAt = Number.NEGATIVE_INFINITY;
	let parts = 0;
	let over = false;
	let next = 0;
	let waits = false;
	let stopTimer = () => {};
	let stopParts = () => {};

	const known = (id: string): Known | undefined => {
		const local = locals.get(id);
		if (local) return local;
		for (const { members } of peers.values()) {
			const member = members.get(id);
			if (member) return member;
		}
		return undefined;
	};
	const count = () => {
		let total = locals.size;
		for (const { members } of peers.values()) total += members.size;
		return total;
	};
	const presence = (): RoomPresence => {
		const members = [
			...locals.values(),
			...[...peers.values()].flatMap((peer) => [...peer.members.values()]),
		].map(shown);
		return { count: members.length, members };
	};

	const say = (message: Omit<RoomMessage, "from">) => {
		const event = {
			name: "room",
			command: "",
			operation: "",
			entity: { from: self, ...message },
		} as unknown as PublishedEvent;
		// What does not arrive is made good by a beat.
		try {
			Promise.resolve(hub.publish(topic, event)).catch(() => {});
		} catch {}
	};
	const sayMembers = (ids: Iterable<string>) => {
		let batch: Known[] = [];
		let size = 0;
		for (const id of ids) {
			const local = locals.get(id);
			if (!local) continue;
			const member: Known = { ...shown(local), v: local.v };
			const length = JSON.stringify(member).length;
			if (batch.length > 0 && size + length > MAX_BATCH) {
				say({ set: batch });
				batch = [];
				size = 0;
			}
			batch.push(member);
			size += length;
		}
		if (batch.length > 0) say({ set: batch });
	};
	const tellMembers = () => {
		const joined: RoomMember[] = [];
		const changed: Pick<RoomMember, "id" | "state">[] = [];
		const gone: string[] = [];
		for (const id of touched) {
			const member = known(id);
			if (!member) {
				if (told.delete(id)) gone.push(id);
			} else if (told.has(id)) changed.push({ id, state: member.state });
			else {
				told.add(id);
				joined.push(shown(member));
			}
		}
		touched.clear();
		if (joined.length + changed.length + gone.length === 0) return;
		const push: RoomPush = {
			room: name,
			...(joined.length > 0 ? { joined } : {}),
			...(changed.length > 0 ? { changed } : {}),
			...(gone.length > 0 ? { left: gone } : {}),
			count: count(),
		};
		const text = JSON.stringify(push);
		for (const { seat } of [...locals.values()]) seat.send(text);
	};
	const flush = () => {
		waits = false;
		stopTimer();
		next = performance.now() + FLUSH_MS;
		if (left.size > 0) say({ left: [...left] });
		sayMembers(answers ? locals.keys() : set);
		if (asks) say({ ask: true });
		left.clear();
		set.clear();
		answers = false;
		asks = false;
		tellMembers();
	};
	const flushSoon = () => {
		if (waits || over) return;
		waits = true;
		stopTimer = after(Math.max(0, next - performance.now()), flush);
	};

	/** What another process says of its members. */
	const hear = ({ from, beat, set: given, left: gone }: RoomMessage) => {
		let peer = peers.get(from);
		if (!peer) {
			if ((!beat && !given) || peers.size >= MAX_PEERS) return;
			peer = { at: 0, members: new Map() };
			peers.set(from, peer);
		}
		const { members } = peer;
		peer.at = performance.now();
		const drop = (id: string) => {
			if (members.delete(id)) touched.add(id);
		};
		for (const id of gone ?? []) drop(id);
		for (const member of given ?? []) {
			const before = members.get(member.id);
			const refused = before
				? before.v >= member.v
				: members.size >= maxMembers || known(member.id) !== undefined;
			if (refused) continue;
			members.set(member.id, { ...shown(member), v: member.v });
			touched.add(member.id);
		}
		if (beat) {
			const listed = new Map(beat);
			for (const id of [...members.keys()]) if (!listed.has(id)) drop(id);
			// What was missed is asked for; past the limit, it is left out.
			for (const [id, v] of listed) {
				const member = members.get(id);
				if (member ? member.v < v : members.size < maxMembers) asks = true;
			}
		}
		if (members.size === 0) peers.delete(from);
	};
	const socket: WsSocket = {
		send(text) {
			if (over) return;
			const message = messageIn(text);
			if (!message || message.from === self) return;
			if (message.ask) answers = locals.size > 0;
			hear(message);
			if (answers || asks || touched.size > 0) flushSoon();
		},
	};

	/** Closes the room when nobody here is in it, nor read it of late. */
	const settle = () => {
		if (over || locals.size > 0 || held > 0) return;
		if (mayLinger() && performance.now() - readAt < leaveAfterMs) return;
		if (left.size > 0) flush();
		over = true;
		stopTimer();
		stopParts();
		hub.unsubscribe(topic, socket);
		closed();
	};
	const drop = (id: string) => {
		if (!locals.delete(id)) return;
		set.delete(id);
		left.add(id);
		touched.add(id);
		flushSoon();
	};
	const part = () => {
		stopParts = after(partMs, part);
		const now = performance.now();
		// A part before the time is over: the next look would come after it.
		for (const [id, { seat }] of [...locals]) {
			if (now - seat.seen() < (PARTS - 2) * partMs) continue;
			drop(id);
			seat.silent();
		}
		for (const [from, { at, members }] of [...peers]) {
			if (now - at < (PARTS - 1) * partMs) continue;
			for (const id of members.keys()) touched.add(id);
			peers.delete(from);
			flushSoon();
		}
		parts += 1;
		if (parts % BEAT === 0 && locals.size > 0) {
			say({ beat: [...locals.values()].map(({ id, v }) => [id, v]) });
		}
		settle();
	};

	hub.subscribe(topic, socket);
	stopParts = after(partMs, part);
	const ready = (async () => {
		// A hub of one process has nobody to wait for.
		const others = "ready" in hub;
		if (others) await hears(hub);
		say({ ask: true });
		if (!others) return;
		await new Promise<void>((resolve) => {
			after(ANSWER_MS, resolve);
		});
	})();

	return {
		ready,
		count,
		presence,
		join(seat, given) {
			if (count() >= maxMembers) return undefined;
			const id = crypto.randomUUID();
			version += 1;
			// The first one here learns of everyone in the answer to its join.
			const first = locals.size === 0;
			locals.set(id, { ...given, id, v: version, seat });
			set.add(id);
			if (first) {
				told.clear();
				touched.clear();
				for (const member of presence().members) told.add(member.id);
			} else touched.add(id);
			flushSoon();
			return id;
		},
		update(id, state) {
			const local = locals.get(id);
			if (!local) return;
			version += 1;
			locals.set(id, { ...local, state, v: version });
			set.add(id);
			touched.add(id);
			flushSoon();
		},
		leave(id) {
			drop(id);
			settle();
		},
		hold(read) {
			held += 1;
			return () => {
				held -= 1;
				if (read) readAt = performance.now();
				settle();
			};
		},
	};
}
