import {
	type IBlueprint,
	InvalidOutputStage,
	type Issue,
	type Principal,
	toOpenAPI,
} from "@afora/core";
import {
	coerceTextValues,
	type OperationDescriptor,
	outputValueOf,
} from "@afora/core/adapters";
import { sensitivePathOf } from "@afora/core/experimental";
import { InvalidRoomState, InvalidRooms } from "./exceptions";
import type { WsHub } from "./hub";
import { openRoom, type Room, type RoomPresence } from "./room";
import type { WsValues } from "./sink";
import { ROOM_TOPIC } from "./topics";

// biome-ignore lint/suspicious/noExplicitAny: a blueprint of any properties
type AnyBlueprint = IBlueprint<any, any>;

/** Who joins a room, as its `member` is given them. */
export interface RoomCaller {
	/** `null` when nobody is known to call. */
	readonly principal: Principal | null;
	/** The values the session was opened with. */
	readonly values: WsValues;
}

/** One kind of room. Experimental. */
export interface RoomDeclaration {
	/**
	 * Who may join, and read who is there: the id of an operation of the output
	 * that reads what the room names (`"Docs.get"`), called as the caller with
	 * the parameters of the name as its input. Whoever it answers may join, and
	 * one it no longer answers leaves. `{ public: true }` lets anyone in.
	 */
	readonly access: string | { readonly public: true };
	/**
	 * The key of the context of that operation that holds the tenant, so that
	 * rooms of one name in two tenants are two rooms. That of `access.tenant` of
	 * the operation by default. An operation with a context and no such key says
	 * it here, or `false` when a name is never of two tenants.
	 */
	readonly tenant?: string | false;
	/** What each member says of itself, such as a cursor. A room without it takes no state. */
	readonly state?: AnyBlueprint;
	/**
	 * What the others see of a member: what `of` gives of the caller, which
	 * `view` must allow. Without it a member is an id and nothing else.
	 */
	readonly member?: {
		readonly view: AnyBlueprint;
		readonly of: (caller: RoomCaller) => unknown;
	};
	/**
	 * A member whose client, or whose process, says nothing is out within this
	 * time. It is put out a little before, so a client says something at least
	 * every half of it. @default 30
	 */
	readonly leaveAfterSeconds?: number;
	/** The most members, in every process. @default 100 */
	readonly maxMembers?: number;
	/** The most joins, updates and reads (`presence`, `count`) a session sends to the rooms of this kind, each second. @default 20 */
	readonly updatesPerSecond?: number;
	/** The largest state, in bytes of JSON. @default 4096 */
	readonly maxStateBytes?: number;
}

/** What {@link roomsOf} takes. */
export interface RoomsSettings {
	/**
	 * Which rooms these are, the same in every process of the application. Two
	 * declarations over one hub have two names, and no member in common, even in
	 * rooms of the same name.
	 */
	readonly name: string;
	/** The hub of the application: with `redisHub`, the rooms are of every process. */
	readonly hub: WsHub;
	/** By name: `"lobby"`, or a pattern whose parameters are whole segments, `"docs/{id}"`. */
	readonly rooms: Readonly<Record<string, RoomDeclaration>>;
	/** The most rooms one session is in. @default 20 */
	readonly maxRooms?: number;
	/** How often the access of each member is asked again. @default 60 */
	readonly checkSeconds?: number;
}

/** Which room, for a kind whose names are of a tenant. */
export interface RoomQuery {
	/** The tenant, as the context of the operation of `access` holds it. */
	readonly tenant?: string | number;
}

/**
 * The rooms of an application: a hook of the sink `websocket`, and what a use
 * case reads them with. They ask nothing of who reads: that is the `access` of
 * the use case. Experimental.
 */
export interface Rooms {
	/** Who is in `room`, in every process. */
	presence(room: string, query?: RoomQuery): Promise<RoomPresence>;
	/** How many are in `room`, in every process. */
	count(room: string, query?: RoomQuery): Promise<number>;
}

const NUMBERS = {
	leaveAfterSeconds: [30, 3600],
	maxMembers: [100, 10_000],
	updatesPerSecond: [20, 1000],
	maxStateBytes: [4096, 65_536],
	maxRooms: [20, 1000],
	checkSeconds: [60, 86_400],
} as const;
const OF_KIND = [
	"access",
	"tenant",
	"state",
	"member",
	"leaveAfterSeconds",
	"maxMembers",
	"updatesPerSecond",
	"maxStateBytes",
];
const OF_ALL = ["name", "hub", "rooms", "maxRooms", "checkSeconds"];
const PARAMETER = /^\{([A-Za-z_$][\w$]*)\}$/;
const encoder = new TextEncoder();

const refuse = (reason: string): never => {
	throw new InvalidRooms({ source: "roomsOf", details: { reason } });
};

function numberOf(given: object, key: keyof typeof NUMBERS, where: string) {
	const [usual, max] = NUMBERS[key];
	const value: unknown = (given as Record<string, unknown>)[key] ?? usual;
	return typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= 1 &&
		value <= max
		? value
		: refuse(`Expected ${where}.${key} to be a whole number from 1 to ${max}.`);
}

function checkBlueprint(value: unknown, where: string): void {
	if (typeof (value as AnyBlueprint | undefined)?.safeParse !== "function") {
		refuse(`Expected ${where} to be a blueprint.`);
	}
	checkSecrets(value as AnyBlueprint, where);
}

/** Refuses a blueprint that holds what a response of it would mask. */
function checkSecrets(value: AnyBlueprint, where: string): void {
	const secret = sensitivePathOf(value);
	if (secret !== undefined) {
		refuse(
			`${where} holds the sensitive key "${secret}", and every member is sent it.`,
		);
	}
}

/** A kind of room, ready to serve. */
export interface RoomKind {
	readonly pattern: string;
	readonly declaration: RoomDeclaration;
	/** Tells it from a kind of another declaration, in any process. */
	readonly mark: string;
	readonly segments: readonly string[];
	readonly parameters: readonly string[];
	readonly leaveAfterMs: number;
	readonly maxMembers: number;
	readonly updatesPerSecond: number;
	readonly maxStateBytes: number;
}

/** 64 bits of `text`, as text: the same in every process. Two declarations are not chosen to collide. */
function digestOf(text: string): string {
	let one = 0x811c9dc5;
	let two = 0x9e3779b9;
	for (const byte of encoder.encode(text)) {
		one = Math.imul(one ^ byte, 0x01000193);
		two = Math.imul(two ^ byte, 0x5bd1e995);
		two ^= two >>> 15;
	}
	return [one, two]
		.map((half) => (half >>> 0).toString(16).padStart(8, "0"))
		.join("");
}

/**
 * What a declaration says of who is let in and what is shown, in short:
 * processes that say another thing, such as those of the version before, do
 * not share members.
 */
const markOf = (
	pattern: string,
	{ access, tenant, state, member }: RoomDeclaration,
): string =>
	digestOf(
		JSON.stringify([
			pattern,
			access,
			tenant ?? null,
			...[state, member?.view].map((blueprint) =>
				blueprint ? toOpenAPI(blueprint) : null,
			),
		]),
	);

function kindOf(pattern: string, declaration: RoomDeclaration): RoomKind {
	const where = `rooms["${pattern}"]`;
	if (typeof declaration !== "object" || declaration === null) {
		refuse(`Expected ${where} to be { access, state?, member?, ... }.`);
	}
	const unknown = Object.keys(declaration).find(
		(key) => !OF_KIND.includes(key),
	);
	if (unknown !== undefined) refuse(`${where} has no key "${unknown}".`);
	const segments = pattern.split("/");
	const parameters = segments.flatMap(
		(part) => PARAMETER.exec(part)?.[1] ?? [],
	);
	if (
		segments.some(
			(part) => part === "" || (/[{}*]/.test(part) && !PARAMETER.test(part)),
		) ||
		new Set(parameters).size !== parameters.length
	) {
		refuse(
			`Expected the name "${pattern}" to be segments between "/", each a text or a {parameter} of its own.`,
		);
	}
	const { access, tenant, state, member } = declaration;
	const isPublic = typeof access === "object" && access?.public === true;
	if (!isPublic && (typeof access !== "string" || access === "")) {
		refuse(
			`Expected ${where}.access to be the id of an operation, or { public: true }.`,
		);
	}
	if (
		tenant !== undefined &&
		tenant !== false &&
		(typeof tenant !== "string" || tenant === "" || isPublic)
	) {
		refuse(
			`Expected ${where}.tenant to be a key of the context of its operation, or false.`,
		);
	}
	if (state !== undefined) checkBlueprint(state, `${where}.state`);
	if (member !== undefined) {
		if (typeof member?.of !== "function") {
			refuse(`Expected ${where}.member to be { view, of }.`);
		}
		checkBlueprint(member.view, `${where}.member.view`);
	}
	return {
		pattern,
		declaration,
		mark: markOf(pattern, declaration),
		segments,
		parameters,
		leaveAfterMs: numberOf(declaration, "leaveAfterSeconds", where) * 1000,
		maxMembers: numberOf(declaration, "maxMembers", where),
		updatesPerSecond: numberOf(declaration, "updatesPerSecond", where),
		maxStateBytes: numberOf(declaration, "maxStateBytes", where),
	};
}

/** The operation of the `access` of a kind of room, and the key its tenant is in. */
export interface RoomAccess {
	readonly operation: OperationDescriptor;
	readonly tenant: string | undefined;
}

/** What the sink asks of the rooms. */
export interface RoomsHost {
	readonly maxRooms: number;
	readonly checkMs: number;
	/** The operation each kind asks, by the kind; refuses what cannot be one. */
	bind(
		operations: readonly OperationDescriptor[],
	): ReadonlyMap<RoomKind, RoomAccess>;
	/** The kind of the room `name`, and the parameters in it. */
	find(name: string):
		| {
				readonly kind: RoomKind;
				readonly input: Readonly<Record<string, string>>;
		  }
		| undefined;
	/** What the messages of a room go through. */
	topicOf(kind: RoomKind, name: string, tenant: string | null): string;
	/** The room, opened when it is not: `hold` it before anything is awaited. */
	open(kind: RoomKind, name: string, tenant: string | null): Room;
}

const hosts = new WeakMap<object, RoomsHost>();
/** The names of the declarations over each hub. */
const namesOf = new WeakMap<object, Set<string>>();

/** What is behind `rooms`, or `undefined` when `roomsOf` did not make it. */
export const roomsHostOf = (rooms: unknown): RoomsHost | undefined =>
	typeof rooms === "object" && rooms !== null ? hosts.get(rooms) : undefined;

function accessOf(
	{ pattern, parameters, declaration }: RoomKind,
	operations: readonly OperationDescriptor[],
): RoomAccess | undefined {
	const { access, tenant } = declaration;
	if (typeof access !== "string") return undefined;
	const invalid = (why: string): never => {
		throw new InvalidOutputStage({
			source: "websocket",
			details: { reason: `The room "${pattern}" ${why}` },
		});
	};
	const operation = operations.find(({ id }) => id === access);
	if (!operation) return invalid(`asks "${access}", which is no operation.`);
	const method = operation.route?.method;
	if (operation.idempotent || (method !== undefined && method !== "get")) {
		invalid(`asks "${access}", which does not only read.`);
	}
	const { required = [] } = toOpenAPI(operation.input, { input: true }) as {
		readonly required?: readonly string[];
	};
	const missing = required.find((key) => !parameters.includes(key));
	if (missing !== undefined) {
		invalid(`gives "${access}" no "${missing}": name it, {${missing}}.`);
	}
	const extra = parameters.find(
		(key) => !Object.hasOwn(operation.input.properties, key),
	);
	if (extra !== undefined) {
		invalid(`has {${extra}}, which "${access}" does not take.`);
	}
	const own = (
		operation.access as
			| { readonly tenant?: { readonly context: string } }
			| undefined
	)?.tenant?.context;
	const key = tenant ?? own;
	if (key === undefined && operation.context !== undefined) {
		invalid(
			`asks "${access}", which has a context: say in "tenant" which key of it holds the tenant, or false.`,
		);
	}
	if (typeof key !== "string") return { operation, tenant: undefined };
	if (!Object.hasOwn(operation.context?.properties ?? {}, key)) {
		invalid(
			`has the tenant "${key}", which the context of "${access}" does not hold.`,
		);
	}
	return { operation, tenant: key };
}

/** The input of the operation of a room, from the parameters of its name. */
export const roomInputOf = (
	{ operation }: RoomAccess,
	input: Readonly<Record<string, string>>,
) => coerceTextValues(operation.input, input);

/** `state` as the members are sent it, or a refusal. */
export function roomStateOf(
	{ declaration, maxStateBytes }: RoomKind,
	state: unknown,
): unknown {
	const invalid = (reason: string, issues?: readonly Issue[]): never => {
		throw new InvalidRoomState({
			source: "websocket",
			details: { reason, ...(issues ? { issues } : {}) },
		});
	};
	if (declaration.state === undefined) {
		return state === undefined ? state : invalid("This room takes no state.");
	}
	const text = JSON.stringify(state) ?? "";
	if (encoder.encode(text).byteLength > maxStateBytes) {
		invalid(`The state is larger than ${maxStateBytes} bytes.`);
	}
	const { issues, value } = declaration.state.safeParse(state) as {
		readonly issues?: readonly Issue[];
		readonly value?: unknown;
	};
	return issues === undefined
		? outputValueOf(value)
		: invalid("The state does not fit the room.", issues);
}

/** What the others see of `caller`. What the view does not allow is a fault of the server. */
export async function roomMemberOf(
	{ declaration, pattern }: RoomKind,
	caller: RoomCaller,
): Promise<unknown> {
	if (declaration.member === undefined) return undefined;
	const { view, of } = declaration.member;
	const { issues, value } = view.safeParse(await of(caller)) as {
		readonly issues?: readonly Issue[];
		readonly value?: unknown;
	};
	if (issues === undefined) return outputValueOf(value);
	throw new InvalidRooms({
		source: "websocket",
		details: {
			reason: `What "of" gives for a member of "${pattern}" does not fit its view.`,
		},
	});
}

/**
 * Rooms with members, over the hub of the application: who is there, what
 * each one says of itself, and who may know. Give what it returns to the sink,
 * `websocket(options, { rooms })`, and to the use cases that read it, as a
 * service. Experimental.
 *
 * - Rooms are told apart by the `name` of their declaration, their tenant and
 *   their own name.
 * - A client joins with `{ id, join: "docs/42", state }` over its WebSocket
 *   when the operation of `access` answers it and the `authorize` of the
 *   session, if any, allows it. It is sent who is there, and from then on who
 *   joined, changed or left.
 * - The others see of a member what `member` declares, never the principal.
 * - A client says something at least every half of `leaveAfterSeconds`, or it is out:
 *   a socket closed without a goodbye leaves no ghost, nor does a process
 *   that dies.
 *
 * @experimental
 */
export function roomsOf(settings: RoomsSettings): Rooms {
	const { name: own, hub, rooms: declared } = settings ?? {};
	if (typeof own !== "string" || own === "" || own.length > 64) {
		refuse("Expected roomsOf.name to be a text of 1 to 64 characters.");
	}
	if (typeof hub?.subscribe !== "function") {
		refuse("Expected roomsOf.hub to be the hub of the application.");
	}
	const unknown = Object.keys(settings).find((key) => !OF_ALL.includes(key));
	if (unknown !== undefined) refuse(`roomsOf has no setting "${unknown}".`);
	const kinds = Object.entries(declared ?? {}).map(([pattern, declaration]) =>
		kindOf(pattern, declaration),
	);
	if (kinds.length === 0)
		refuse("Expected roomsOf.rooms to have at least one.");
	const shapes = new Set<string>();
	for (const { pattern, segments } of kinds) {
		const shape = segments
			.map((part) => (PARAMETER.test(part) ? "{}" : part))
			.join("/");
		if (shapes.has(shape)) {
			refuse(`"${pattern}" and another name are the same rooms.`);
		}
		shapes.add(shape);
	}
	// "docs/new" before "docs/{id}".
	const ordered = [...kinds].sort(
		(one, other) => one.parameters.length - other.parameters.length,
	);

	const maxRooms = numberOf(settings, "maxRooms", "roomsOf");
	const checkMs = numberOf(settings, "checkSeconds", "roomsOf") * 1000;
	const names = namesOf.get(hub) ?? new Set();
	if (names.has(own)) {
		refuse(
			`Another roomsOf over this hub is named "${own}": give what the first returns to both outputs, or this one another name.`,
		);
	}
	namesOf.set(hub, names.add(own));

	/** Made on first use: Workers give no random values while a module loads. */
	let self: string | undefined;
	const open = new Map<string, Room>();
	/** What the `access` of each kind asks, once an output was built with it. */
	const asked = new Map<RoomKind, RoomAccess | undefined>();
	const host: RoomsHost = {
		maxRooms,
		checkMs,
		bind(operations) {
			const found = new Map<RoomKind, RoomAccess>();
			for (const kind of kinds) {
				// A record declared after the rooms may have made a key sensitive.
				const { state, member } = kind.declaration;
				const where = `rooms["${kind.pattern}"]`;
				if (state) checkSecrets(state, `${where}.state`);
				if (member) checkSecrets(member.view, `${where}.member.view`);
				const access = accessOf(kind, operations);
				const before = asked.get(kind);
				if (
					before &&
					(before.operation.useCase !== access?.operation.useCase ||
						before.tenant !== access.tenant)
				) {
					throw new InvalidOutputStage({
						source: "websocket",
						details: {
							reason: `The room "${kind.pattern}" asks another operation "${access?.operation.id}" in another output: declare rooms of their own for this one.`,
						},
					});
				}
				asked.set(kind, access);
				if (access) found.set(kind, access);
			}
			return found;
		},
		find(name) {
			const parts = name.split("/");
			for (const kind of ordered) {
				if (kind.segments.length !== parts.length) continue;
				const input: Record<string, string> = {};
				const fits = kind.segments.every((segment, at) => {
					const part = parts[at] as string;
					const parameter = PARAMETER.exec(segment)?.[1];
					if (parameter === undefined) return segment === part;
					input[parameter] = part;
					return part !== "";
				});
				if (fits) return { kind, input };
			}
			return undefined;
		},
		topicOf: (kind, name, tenant) =>
			`${ROOM_TOPIC}${JSON.stringify([own, kind.mark, tenant, name])}`,
		open(kind, name, tenant) {
			const key = host.topicOf(kind, name, tenant);
			const found = open.get(key);
			if (found) return found;
			self ??= crypto.randomUUID();
			const room = openRoom({
				hub,
				self,
				topic: key,
				name,
				leaveAfterMs: kind.leaveAfterMs,
				maxMembers: kind.maxMembers,
				closed: () => open.delete(key),
			});
			open.set(key, room);
			return room;
		},
	};

	const read = async <T>(
		name: string,
		{ tenant }: RoomQuery,
		take: (room: Room) => T,
	): Promise<T> => {
		const kind = host.find(name)?.kind ?? refuse(`There is no room "${name}".`);
		if (!asked.has(kind)) {
			refuse("Build the output whose websocket has these rooms first.");
		}
		const tenanted = asked.get(kind)?.tenant !== undefined;
		if (tenanted !== (tenant !== undefined)) {
			refuse(
				tenanted
					? `Say the tenant of the room "${name}": { tenant }.`
					: `The room "${name}" is of no tenant.`,
			);
		}
		const of = tenant === undefined ? null : String(tenant);
		const room = host.open(kind, name, of);
		const release = room.hold();
		try {
			await room.ready;
			return take(room);
		} finally {
			release();
		}
	};
	const rooms: Rooms = Object.freeze({
		presence: (room: string, query: RoomQuery = {}) =>
			read(room, query, ({ presence }) => presence()),
		count: (room: string, query: RoomQuery = {}) =>
			read(room, query, ({ count }) => count()),
	});
	hosts.set(rooms, host);
	return rooms;
}
