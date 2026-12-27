import type { Principal } from "@afora/core";
import {
	type OperationDescriptor,
	type Problem,
	statusOf,
} from "@afora/core/adapters";
import { NotInRoom, RoomForbidden, RoomLimitReached } from "./exceptions";
import { gateOf, within } from "./live";
import type { WsReply, WsRequest, WsRequestId, WsRoomEnd } from "./protocol";
import type { Room, Seat } from "./room";
import {
	type RoomAccess,
	type RoomKind,
	type RoomsHost,
	roomInputOf,
	roomMemberOf,
	roomStateOf,
} from "./rooms";
import type { WsValues } from "./sink";
import { after } from "./timer";
import type { TopicAuthorizer } from "./topics";

const ANSWER_MS = 30_000;
/** The checks of access that read at once, in each process. */
const MAX_CHECKS = 10;
/** The failed checks in a row that put a member out. */
const MAX_FAILURES = 5;

type RoomVerb = "join" | "update" | "leave" | "stay" | "presence" | "count";
/** A request about a room. */
export type RoomRequest = Extract<
	WsRequest,
	{ readonly [Verb in RoomVerb]: { readonly [Key in Verb]: string } }[RoomVerb]
>;

/** How the sink calls and answers. */
export interface RoomCalls {
	/** Who calls `operation`; without one, who the session is known to be of. */
	readonly principalOf: (
		operation: OperationDescriptor | undefined,
		values: WsValues,
		known: Principal | null | undefined,
	) => Promise<Principal | null>;
	/** Calls `operation` as `principal`, or rejects. */
	readonly run: (
		operation: OperationDescriptor,
		input: unknown,
		values: WsValues,
		principal: Principal | null,
		again: boolean,
	) => Promise<unknown>;
	/** The value the options give the key `key` of a context. */
	readonly mapped: (key: string, values: WsValues) => string | undefined;
	/** The problem of an error; `operation` when a call of it raised it. */
	readonly problem: (
		error: unknown,
		operation?: OperationDescriptor,
	) => Problem;
	readonly statuses: Parameters<typeof statusOf>[2];
	/** What the application takes longer to answer has failed. @default 30,000 */
	readonly answerMs?: number;
}

/** The rooms of one session. */
export interface RoomSession {
	/** Answers `request` and never rejects. */
	handle(request: RoomRequest, id: WsRequestId | null): Promise<void>;
	/** The client gave a sign of life. */
	alive(): void;
	close(): void;
}

/** A room the session is in, or is joining. */
interface Place {
	readonly kind: RoomKind;
	/** The client left before its join was answered. */
	left: boolean;
	/** Settles once the join was answered. */
	opened: Promise<void>;
	in?: { readonly room: Room; readonly id: string; readonly stop: () => void };
}

/** An error of the call of an operation, as its own problem. */
class CallFailed {
	constructor(
		readonly error: unknown,
		readonly operation: OperationDescriptor,
	) {}
}

/** The value at `subject`, `scopes` or `claims.<name>`, the paths of `access.context`. */
const claimOf = (principal: Principal | null, path: string): unknown =>
	path === "subject"
		? principal?.subject
		: path.startsWith("claims.")
			? principal?.claims?.[path.slice("claims.".length)]
			: undefined;

/** The rooms of the sessions of one sink. */
export function roomSessionsOf(
	host: RoomsHost,
	accesses: ReadonlyMap<RoomKind, RoomAccess>,
	calls: RoomCalls,
) {
	const answerMs = calls.answerMs ?? ANSWER_MS;
	// A check that gets no turn has failed too: whatever hangs, a member whose
	// access cannot be asked is out after a bounded time.
	const gate = gateOf(MAX_CHECKS, answerMs, answerMs);

	return ({
		values,
		known,
		authorize,
		signal,
		send,
	}: {
		readonly values: WsValues;
		readonly known: Principal | null | undefined;
		readonly authorize: TopicAuthorizer | undefined;
		/** Aborted when the session is gone. */
		readonly signal: AbortSignal;
		readonly send: (reply: WsReply | WsRoomEnd | string) => void;
	}): RoomSession => {
		const places = new Map<string, Place>();
		const buckets = new Map<RoomKind, { left: number; at: number }>();
		let seen = performance.now();

		const forbidden = (room: string) =>
			new RoomForbidden({ source: "websocket", details: { room } });
		const limited = (reason: string) =>
			new RoomLimitReached({ source: "websocket", details: { reason } });
		const answer = (error: unknown) =>
			error instanceof CallFailed
				? calls.problem(error.error, error.operation)
				: calls.problem(error);

		/** Counts a join, an update or a read, or refuses it. */
		const spend = (kind: RoomKind) => {
			const most = kind.updatesPerSecond;
			const now = performance.now();
			const bucket = buckets.get(kind) ?? { left: most, at: now };
			const left = Math.min(
				most,
				bucket.left + ((now - bucket.at) / 1000) * most,
			);
			const fits = left >= 1;
			buckets.set(kind, { left: fits ? left - 1 : left, at: now });
			if (!fits) {
				throw limited(
					`A session sends at most ${most} joins, updates and reads a second to these rooms.`,
				);
			}
		};

		/** Whether the caller may be in the room `name`: who it is and the tenant of the room, or a rejection. */
		const enter = async (
			kind: RoomKind,
			name: string,
			input: Readonly<Record<string, string>>,
			again: boolean,
		) => {
			const access = accesses.get(kind);
			const operation = access?.operation;
			let principal: Principal | null;
			try {
				principal = await calls.principalOf(operation, values, known);
				if (access) {
					await calls.run(
						access.operation,
						roomInputOf(access, input),
						values,
						principal,
						again,
					);
				}
			} catch (error) {
				throw operation ? new CallFailed(error, operation) : error;
			}
			if (authorize && (await authorize(name, values, principal)) !== true) {
				throw forbidden(name);
			}
			let tenant: string | null = null;
			const key = access?.tenant;
			if (key !== undefined) {
				const paths = (
					operation?.access as
						| { readonly context?: Readonly<Record<string, string>> }
						| undefined
				)?.context;
				const path = paths?.[key];
				const value =
					path === undefined
						? calls.mapped(key, values)
						: claimOf(principal, path);
				if (typeof value !== "string" && typeof value !== "number") {
					throw forbidden(name);
				}
				tenant = String(value);
			}
			return { principal, tenant };
		};

		/** Whether `error` says that the caller may no longer be there. */
		const isLost = (error: unknown): boolean => {
			if (error instanceof RoomForbidden) return true;
			if (!(error instanceof CallFailed)) return false;
			const own = statusOf(error.error, error.operation);
			const given = statusOf(error.error, error.operation, calls.statuses);
			return (
				![408, 429].includes(own) &&
				[own, given].some(
					(status) =>
						status >= 400 && status < 500 && ![408, 429].includes(status),
				)
			);
		};

		const end = (name: string, place: Place, reason: WsRoomEnd["end"]) => {
			if (places.get(name) !== place) return;
			places.delete(name);
			place.in?.stop();
			place.in?.room.leave(place.in.id);
			send({ room: name, end: reason });
		};

		/** Asks the access of a member again, until it leaves. */
		const recheck = (
			name: string,
			place: Place,
			input: Readonly<Record<string, string>>,
			first: {
				readonly principal: Principal | null;
				readonly tenant: string | null;
			},
		) => {
			let failures = 0;
			let stopTimer = () => {};
			let stopped = false;
			const check = async () => {
				try {
					const now = await gate(signal, async () =>
						stopped ? undefined : enter(place.kind, name, input, true),
					);
					// The others were told of whoever joined, not of another person.
					if (
						now &&
						(now.tenant !== first.tenant ||
							now.principal?.subject !== first.principal?.subject)
					) {
						return end(name, place, "forbidden");
					}
					failures = 0;
				} catch (error) {
					if (stopped) return;
					if (isLost(error)) return end(name, place, "forbidden");
					failures += 1;
					if (failures >= MAX_FAILURES) return end(name, place, "failed");
				}
				later();
			};
			const later = () => {
				if (stopped) return;
				stopTimer = after(host.checkMs, () => void check());
			};
			later();
			return () => {
				stopped = true;
				stopTimer();
			};
		};

		const joined = (
			name: string,
			{ room, id: you }: NonNullable<Place["in"]>,
			id: WsRequestId | null,
		) => send({ id, joined: name, you, ...room.presence() });

		const open = async (
			name: string,
			place: Place,
			input: Readonly<Record<string, string>>,
			given: unknown,
			id: WsRequestId | null,
		) => {
			const { kind } = place;
			const { principal, tenant } = await within(
				answerMs,
				enter(kind, name, input, false),
			);
			const state = roomStateOf(kind, given);
			const member = await within(
				answerMs,
				roomMemberOf(kind, { principal, values }),
			);
			const stays = () => {
				if (!place.left) return;
				throw new NotInRoom({ source: "websocket", details: { room: name } });
			};
			stays();
			const room = host.open(kind, name, tenant);
			const release = room.hold();
			try {
				await room.ready;
				stays();
				const seat: Seat = {
					send,
					seen: () => seen,
					silent: () => end(name, place, "silent"),
				};
				const you = room.join(seat, {
					...(member === undefined ? {} : { member }),
					...(state === undefined ? {} : { state }),
				});
				if (you === undefined) {
					throw limited(
						`The room "${name}" has its ${kind.maxMembers} members.`,
					);
				}
				place.in = {
					room,
					id: you,
					stop: recheck(name, place, input, { principal, tenant }),
				};
				// In the turn of the join: no push of the room comes before it.
				joined(name, place.in, id);
			} finally {
				release();
			}
		};

		const join = async (
			name: string,
			given: unknown,
			id: WsRequestId | null,
		) => {
			const found = host.find(name);
			if (!found) throw forbidden(name);
			const { kind, input } = found;
			spend(kind);
			for (;;) {
				const before = places.get(name);
				if (!before) break;
				if (before.in) {
					// The same member, with another state.
					const state = roomStateOf(kind, given);
					if (state !== undefined) before.in.room.update(before.in.id, state);
					return joined(name, before.in, id);
				}
				await before.opened;
				if (signal.aborted) return;
			}
			if (places.size >= host.maxRooms) {
				throw limited(`A session is in at most ${host.maxRooms} rooms.`);
			}
			const place: Place = { kind, left: false, opened: Promise.resolve() };
			places.set(name, place);
			place.opened = open(name, place, input, given, id).catch((error) => {
				if (places.get(name) === place) places.delete(name);
				send({ id, problem: answer(error) });
			});
			await place.opened;
		};

		/** The place in `name`, once a join before this request was answered. */
		const placeIn = async (name: string) => {
			await places.get(name)?.opened;
			const place = places.get(name);
			if (place?.in) return { kind: place.kind, ...place.in };
			throw new NotInRoom({ source: "websocket", details: { room: name } });
		};

		/** Reads a room as one who may join it, without a place in it. */
		const read = async <T>(name: string, take: (room: Room) => T) => {
			const found = host.find(name);
			if (!found) throw forbidden(name);
			spend(found.kind);
			const { tenant } = await within(
				answerMs,
				enter(found.kind, name, found.input, false),
			);
			const room = host.open(found.kind, name, tenant);
			const release = room.hold();
			try {
				await room.ready;
				return take(room);
			} finally {
				release();
			}
		};

		const handle = async (request: RoomRequest, id: WsRequestId | null) => {
			if ("join" in request) return join(request.join, request.state, id);
			if ("update" in request) {
				const { update: name, state: given } = request;
				const place = await placeIn(name);
				spend(place.kind);
				place.room.update(place.id, roomStateOf(place.kind, given));
				return send({ id, updated: name });
			}
			if ("leave" in request) {
				const name = request.leave;
				const place = places.get(name);
				if (place) {
					place.left = true;
					places.delete(name);
					place.in?.stop();
					place.in?.room.leave(place.in.id);
					// The replies keep the order of the requests.
					await place.opened;
				}
				return send({ id, left: name });
			}
			if ("stay" in request) {
				await placeIn(request.stay);
				return send({ id, stayed: request.stay });
			}
			if ("presence" in request) {
				const name = request.presence;
				const found = await read(name, (room) => room.presence());
				return send({ id, presence: name, ...found });
			}
			const name = request.count;
			const count = await read(name, (room) => room.count());
			return send({ id, counted: name, count });
		};

		return {
			async handle(request, id) {
				try {
					await handle(request, id);
				} catch (error) {
					send({ id, problem: answer(error) });
				}
			},
			alive() {
				seen = performance.now();
			},
			close() {
				for (const place of places.values()) {
					place.left = true;
					place.in?.stop();
					place.in?.room.leave(place.in.id);
				}
				places.clear();
			},
		};
	};
}
