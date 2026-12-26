import { fieldOf } from "../blueprint/callable";
import type {
	BlueprintField,
	IBlueprintCollection,
} from "../blueprint/types/blueprint.interface";
import { currentCipher, isKeyId } from "../encryption/cipher";
import { boundTo, isSealed, openedOf, sealedOf } from "../encryption/envelope";
import {
	CipherFailed,
	EncryptedValueUnreadable,
	InvalidEncryptionKeys,
	ValueNotEncrypted,
} from "../encryption/exceptions";
import type { Cipher } from "../encryption/types/cipher.interface";
import { EntitySettings, SCHEMA_VERSION_KEY } from "../entity/abstract-entity";
import { type EntityEncryption, encryptionIn } from "../entity/encrypted";
import type { EntityStorageSettings } from "../entity/types/entity.interface";
import { Exception } from "../exception/exception";
import { isProperty } from "../property/is-property";
import { recordNameOf } from "../record/name";
import { type RuntimeServices, withApplicationRuntime } from "../runtime-scope";
import { rawTypeOf } from "../schema/schema";
import {
	InvalidRepositoryData,
	InvalidRepositoryDeclaration,
	InvalidRepositoryQuery,
} from "./exceptions";
import { findState, isBoundState, type RepositoryState } from "./state";
import { ExpectedRow, expectedRowOf } from "./stored-row";
import type { ProviderQuery, RepositoryIndex } from "./types/query.interface";
import type {
	IRepositoryProvider,
	RepositoryData,
} from "./types/repository.interface";
import { plain } from "./values";

/** What is needed to seal and open the rows of an entity with encrypted keys. */
interface Sealing extends EntityEncryption {
	/** The names its values may be bound to: its own, then its previous ones. */
	readonly names: readonly [string, ...string[]];
	/** The previous key (`renamedFrom`) of each encrypted key that has one. */
	readonly renamedFrom: ReadonlyMap<string, string>;
	/** The previous keys, which a row not migrated yet holds. */
	readonly previousKeys: ReadonlyMap<string, string>;
	/** The previous key of each key that is not encrypted, by which one it became. */
	readonly inClear: ReadonlyMap<string, string>;
	readonly entity: object;
	/** Whether `key` is one of the entity. */
	declares(key: string): boolean;
	/** The field of `key`, one of the entity. */
	fieldOf(key: string): BlueprintField;
	/**
	 * Keys the entity no longer has that held an encrypted value of its own, in
	 * any row: what to seal of data that is not known to come from one row.
	 */
	readonly dropped: Set<string>;
}

/** The key `field` was stored under before (`renamedFrom`), if any. */
function olderKeyOf(field: BlueprintField): string | undefined {
	const property = fieldOf(field);
	return isProperty(property) ? property.type.renamedFrom : undefined;
}

const sealings = new WeakMap<object, Sealing>();

function sealingOf(entity: object): Sealing | undefined {
	const encryption = encryptionIn(entity);
	if (encryption === undefined) return undefined;
	const known = sealings.get(entity);
	if (known !== undefined) return known;
	const { properties } = (
		entity as { readonly blueprint: { readonly properties: object } }
	).blueprint as { readonly properties: IBlueprintCollection };
	const renamedFrom = new Map<string, string>();
	const previousKeys = new Map<string, string>();
	const inClear = new Map<string, string>();
	for (const [key, field] of Object.entries(properties)) {
		const older = olderKeyOf(field as BlueprintField);
		if (older === undefined) continue;
		const isEncrypted = encryption.keys.has(key);
		if (isEncrypted) renamedFrom.set(key, older);
		if (Object.hasOwn(properties, older)) continue;
		(isEncrypted ? previousKeys : inClear).set(older, key);
	}
	const settings = (
		entity as { readonly [EntitySettings]?: EntityStorageSettings }
	)[EntitySettings];
	const sealing: Sealing = {
		...encryption,
		names: [recordNameOf(entity), ...(settings?.previousNames ?? [])],
		renamedFrom,
		previousKeys,
		inClear,
		entity,
		declares: (key) => Object.hasOwn(properties, key),
		fieldOf: (key) => properties[key] as BlueprintField,
		dropped: new Set(),
	};
	sealings.set(entity, sealing);
	return sealing;
}

/** Whether JSON gives `value` back as it is. */
function isJson(value: unknown): boolean {
	if (value === null || value === undefined) return true;
	if (typeof value === "string" || typeof value === "boolean") return true;
	if (typeof value === "number") return Number.isFinite(value);
	if (Array.isArray(value))
		return value.every((item) => item !== undefined && isJson(item));
	return plain(value) && Object.values(value).every(isJson);
}

const isMissing = (value: unknown): boolean =>
	value === undefined || value === null;

/** Runs `call` of the cipher; what it throws is told without its message, which may hold what it was given. */
async function asked<Result>(
	source: string,
	operation: "encrypt" | "decrypt",
	call: () => Promise<Result>,
): Promise<Result> {
	try {
		return await call();
	} catch (error) {
		if (error instanceof Exception && error.is(InvalidEncryptionKeys)) {
			throw error;
		}
		throw new CipherFailed({
			source,
			details: {
				operation,
				error: error instanceof Error ? error.constructor.name : typeof error,
			},
		});
	}
}

/** The text to store for `value`, given to `key` of the entity `name`. */
async function sealedValue(
	cipher: Cipher,
	name: string,
	key: string,
	value: unknown,
): Promise<unknown> {
	if (isMissing(value)) return value;
	const refuse = (reason: string): never => {
		throw new ValueNotEncrypted({ source: name, details: { key, reason } });
	};
	if (!isJson(value)) return refuse("its value is not JSON.");
	const keyId = cipher.currentKeyId();
	if (!isKeyId(keyId)) {
		return refuse(
			"the id of the current key is not 1 to 64 letters, digits, _ or -.",
		);
	}
	const data = await asked(name, "encrypt", () =>
		cipher.encrypt(new TextEncoder().encode(JSON.stringify(value)), {
			keyId,
			aad: boundTo(keyId, name, key),
		}),
	);
	if (!(data instanceof Uint8Array) || data.length === 0) {
		return refuse("the cipher gave no bytes.");
	}
	return sealedOf(keyId, data);
}

/** A value as it was before it was stored, and whether it is to be written again. */
interface Opened {
	readonly value: unknown;
	readonly stale: boolean;
}

/** Why a value did not open. */
type Closed = string;

const NOT_OPENED =
	"the cipher does not have the key it was encrypted with, or it was changed, or it was written for another key or entity.";

/** What `stored` holds, bound to one of `names` and of `keys`, or why it does not open. */
async function openedValue(
	cipher: Cipher,
	names: readonly string[],
	keys: readonly string[],
	stored: string,
): Promise<Opened | Closed> {
	const envelope = openedOf(stored);
	if (envelope === undefined) return NOT_OPENED;
	const { keyId, data } = envelope;
	for (const [n, name] of names.entries()) {
		for (const [k, key] of keys.entries()) {
			const bytes = await asked(names[0] as string, "decrypt", () =>
				cipher.decrypt(data, { keyId, aad: boundTo(keyId, name, key) }),
			);
			if (bytes === undefined) continue;
			let value: unknown;
			try {
				value = JSON.parse(new TextDecoder().decode(bytes));
			} catch {
				// Without what was thrown: it quotes the value.
				return "what it holds is not JSON, so it was not encrypted by afora, or the cipher gave back other bytes.";
			}
			return {
				value,
				stale: n > 0 || k > 0 || keyId !== cipher.currentKeyId(),
			};
		}
	}
	return NOT_OPENED;
}

/** Whether a value of `field` may be a text. */
function takesText(field: BlueprintField): boolean {
	const property = fieldOf(field);
	if (!isProperty(property)) return false;
	const visit = (schema: unknown): boolean => {
		const { type, anyOf, ...rest } = schema as {
			readonly type?: unknown;
			readonly const?: unknown;
			readonly enum?: readonly unknown[];
			readonly anyOf?: readonly unknown[];
		};
		if (anyOf !== undefined) return anyOf.some(visit);
		const values = rest.enum ?? (rest.const === undefined ? [] : [rest.const]);
		return values.length > 0
			? values.some((value) => typeof value === "string")
			: type === undefined || type === "string";
	};
	return visit(rawTypeOf(property.type.schema));
}

/**
 * `stored`, a value in clear of `field`: a store keeps an encrypted key in a
 * text, so what is not one is there as JSON. It stays as it is otherwise, for
 * the entity to refuse.
 */
function plainValue(field: BlueprintField, stored: unknown): unknown {
	if (typeof stored !== "string" || takesText(field)) return stored;
	try {
		return JSON.parse(stored);
	} catch {
		return stored;
	}
}

/** What `app.migrate` has to know of the rows it is given, which a call does not. */
interface MigratedRows {
	/** Each row given, as it is stored. */
	readonly stored: WeakMap<object, RepositoryData>;
	/** Those with a value to write again: an older key or name, or in clear. */
	readonly stale: WeakSet<object>;
	/** Those with a value that does not open, and why. */
	readonly unreadable: WeakMap<object, Exception>;
}

const migrated: MigratedRows = {
	stored: new WeakMap(),
	stale: new WeakSet(),
	unreadable: new WeakMap(),
};

/** Whether `row`, given by `migratingProviderOf`, holds a value to encrypt again. */
export const isStaleRow = (row: RepositoryData): boolean =>
	migrated.stale.has(row);

/** Why `row`, given by `migratingProviderOf`, cannot be read, if it cannot. */
export const unreadableRow = (row: RepositoryData): Exception | undefined =>
	migrated.unreadable.get(row);

/** The keys of an opened row that the entity no longer has and that were encrypted in it. */
const carried = new WeakMap<object, ReadonlySet<string>>();

/**
 * Says that `data` is `row`, given by a repository, in another shape: what was
 * encrypted in that row under a key the entity no longer has is encrypted
 * again as `data` is written, and what was in clear there stays so. Gives `data`.
 */
export function carriedFrom(
	row: RepositoryData,
	data: RepositoryData,
): RepositoryData {
	const keys = carried.get(row);
	if (keys !== undefined) carried.set(data, keys);
	return data;
}

/** Whether `row` is still to go through a step of `upgrade` of `entity`, which reads what it holds. */
function awaitsStep(entity: object, row: RepositoryData): boolean {
	const settings = (
		entity as { readonly [EntitySettings]?: EntityStorageSettings }
	)[EntitySettings];
	const stored = row[SCHEMA_VERSION_KEY] ?? 1;
	return Object.keys(settings?.upgrade ?? {}).some(
		(version) => Number(version) > Number(stored),
	);
}

/** `row`, as the store of the repository `source` gave it, with its encrypted values opened. */
async function openedRow(
	source: string,
	sealing: Sealing,
	cipher: Cipher,
	row: RepositoryData,
	rows: MigratedRows | undefined,
): Promise<RepositoryData> {
	const { names, keys, acceptPlain, renamedFrom, previousKeys } = sealing;
	const opened: Record<string, unknown> = { ...row };
	const others = new Set<string>();
	carried.set(opened, others);
	let stale = false;
	const open = async (key: string, stored: unknown): Promise<void> => {
		if (isMissing(stored)) return;
		const current = keys.has(key) ? key : previousKeys.get(key);
		const unreadable = (reason: string): never => {
			throw new EncryptedValueUnreadable({
				source: names[0],
				details: { key, reason },
			});
		};
		if (current === undefined) {
			// Of a key the entity had: an `upgrade` step may read it.
			if (sealing.declares(key) || !isSealed(stored)) return;
			const renamed = sealing.inClear.get(key);
			if (renamed !== undefined) {
				unreadable(
					`it is "${renamed}" now, which is not in encrypted and would hold it in clear: list "${renamed}" there.`,
				);
			}
			const found = await openedValue(cipher, names, [key], stored);
			if (typeof found === "string") {
				// Nothing reads it but a step: the row keeps it as it is.
				if (awaitsStep(sealing.entity, row)) unreadable(found);
				return;
			}
			sealing.dropped.add(key);
			others.add(key);
			opened[key] = found.value;
			stale ||= found.stale;
			return;
		}
		if (!isSealed(stored)) {
			if (!acceptPlain.has(current)) {
				unreadable(
					'it is stored in clear. To encrypt the rows of a table that has it so, list it in "acceptPlain" and run app.migrate({ mode: "apply" }).',
				);
			}
			opened[key] = plainValue(sealing.fieldOf(current), stored);
			stale = true;
			return;
		}
		const older = renamedFrom.get(key);
		const found = await openedValue(
			cipher,
			names,
			older === undefined ? [key] : [key, older],
			stored,
		);
		if (typeof found === "string") return unreadable(found);
		opened[key] = found.value;
		stale ||= found.stale;
	};
	try {
		await Promise.all(
			Object.entries(row).map(([key, value]) => open(key, value)),
		);
	} catch (error) {
		if (!(error instanceof Exception) || !error.is(EncryptedValueUnreadable)) {
			throw error;
		}
		if (rows === undefined) {
			throw new InvalidRepositoryData({ source, cause: error });
		}
		rows.unreadable.set(opened, error);
	}
	if (rows !== undefined) {
		rows.stored.set(opened, row);
		if (stale) rows.stale.add(opened);
	}
	return opened;
}

/** The services of an application that gives none. */
const NO_SERVICES: RuntimeServices = Object.freeze({});

/**
 * The cipher the calls of `state` use now. For the repository of an
 * application, never that of another application whose use case calls it: the
 * rows would not open for their own.
 */
const cipherOf = (state: RepositoryState): Cipher =>
	isBoundState(state)
		? withApplicationRuntime(state.runtime ?? NO_SERVICES, currentCipher)
		: currentCipher();

type Operations = Partial<Record<keyof IRepositoryProvider, unknown>>;

/** The operations of `provider` that read or write values, over the rows as the entity has them. */
function sealedOperations(
	state: RepositoryState,
	sealing: Sealing,
	provider: IRepositoryProvider,
	rows: MigratedRows | undefined,
): Operations {
	const source = state.name;
	const [entity] = sealing.names;
	// Looked up as a call starts, while its runtime services are in force.
	const cipherNow = (): Cipher => cipherOf(state);
	/**
	 * Whether `value`, of `key` of `data`, is to be sealed: a key the entity
	 * encrypts, by its name or its previous one, and any other that was opened.
	 */
	const isSealing = (data: object, key: string, value: unknown): boolean => {
		if (sealing.keys.has(key) || sealing.previousKeys.has(key)) return true;
		const others = carried.get(data);
		return others === undefined
			? sealing.dropped.has(key) && !isSealed(value)
			: others.has(key);
	};
	async function sealed<Data extends RepositoryData | undefined>(
		cipher: Cipher,
		data: Data,
	): Promise<Data> {
		if (data === undefined) return data;
		const entries = await Promise.all(
			Object.entries(data)
				.filter(([key, value]) => isSealing(data, key, value))
				.map(
					async ([key, value]) =>
						[key, await sealedValue(cipher, entity, key, value)] as const,
				),
		);
		return { ...data, ...Object.fromEntries(entries) };
	}
	const opened = (cipher: Cipher, row: RepositoryData) =>
		openedRow(source, sealing, cipher, row, rows);
	/** Refuses what the store would compare, order or add up. */
	const refuse = (keys: Iterable<string>, use: string): void => {
		for (const key of keys) {
			if (!sealing.keys.has(key)) continue;
			throw new InvalidRepositoryQuery({
				source,
				details: { reason: `"${key}" is encrypted and cannot be ${use}.` },
			});
		}
	};
	const readable = ({ where, orderBy, group }: ProviderQuery = {}): void => {
		if (group !== undefined) refuse([group.key], "grouped by");
		const branches = (where as { readonly or?: unknown } | undefined)?.or;
		refuse(Object.keys(where ?? {}), "in where");
		if (Array.isArray(branches)) {
			for (const branch of branches) {
				if (plain(branch)) refuse(Object.keys(branch), "in where");
			}
		}
		refuse(
			(orderBy ?? []).map(({ key }) => key),
			"ordered by",
		);
	};
	const { aggregate, increment, patch, transaction, writeMany } = provider;
	return {
		async findOne(context, query) {
			readable(query);
			const cipher = cipherNow();
			const row = await provider.findOne(context, query);
			return row === undefined ? undefined : opened(cipher, row);
		},
		async findMany(context, query) {
			readable(query);
			const cipher = cipherNow();
			const found = await provider.findMany(context, query);
			// A number for each group, and not rows.
			if (query?.group?.count === true) return found;
			return Promise.all(found.map((row) => opened(cipher, row)));
		},
		async count(context, query) {
			readable(query);
			return provider.count(context, query);
		},
		async insert(context, data) {
			return provider.insert(context, await sealed(cipherNow(), data));
		},
		async update(context, data, options) {
			const row = await sealed(cipherNow(), data);
			// What `app.migrate` compares is the row as it is stored.
			const expected = options && expectedRowOf(options);
			const stored = expected && rows?.stored.get(expected);
			return provider.update(
				context,
				row,
				stored === undefined
					? options
					: ({ ...options, [ExpectedRow]: stored } as typeof options),
			);
		},
		...(typeof aggregate === "function"
			? {
					async aggregate(context, query, aggregation) {
						readable(query);
						refuse(
							[...aggregation.by, ...aggregation.give].flatMap(
								({ key }) => key ?? [],
							),
							"aggregated",
						);
						return aggregate.call(provider, context, query, aggregation);
					},
				}
			: {}),
		...(typeof increment === "function"
			? {
					async increment(context, id, deltas, options) {
						refuse(Object.keys(deltas), "incremented");
						const cipher = cipherNow();
						const [create, set] = await Promise.all([
							sealed(cipher, options?.create),
							sealed(cipher, options?.set),
						]);
						const row = await increment.call(provider, context, id, deltas, {
							...options,
							...(create === undefined ? {} : { create }),
							...(set === undefined ? {} : { set }),
						});
						return opened(cipher, row);
					},
				}
			: {}),
		...(typeof patch === "function"
			? {
					async patch(context, id, set, options) {
						readable(options?.where && { where: options.where });
						refuse(options?.absent ?? [], "in where");
						const cipher = cipherNow();
						const row = await patch.call(
							provider,
							context,
							id,
							await sealed(cipher, set),
							options,
						);
						return row === undefined ? undefined : opened(cipher, row);
					},
				}
			: {}),
		...(typeof writeMany === "function"
			? {
					async writeMany(context, query, write) {
						readable(query);
						refuse(Object.keys(write.deltas ?? {}), "incremented");
						const { set } = write;
						return writeMany.call(
							provider,
							context,
							query,
							set === undefined
								? write
								: { ...write, set: await sealed(cipherNow(), set) },
						);
					},
				}
			: {}),
		...(typeof transaction === "function"
			? {
					// What comes after `run` is of afora's own, and passes as it is.
					transaction: ((
						run: (child: IRepositoryProvider) => Promise<unknown>,
						...rest: unknown[]
					) =>
						(transaction as (...args: unknown[]) => Promise<unknown>).call(
							provider,
							(child: IRepositoryProvider) =>
								run(wrapped(state, sealing, child, rows)),
							...rest,
						)) as never,
				}
			: {}),
	} satisfies Partial<IRepositoryProvider> as Operations;
}

/**
 * `provider` with the encrypted values of `state` sealed as they are written
 * and opened as they are read. Its other members are its own, read live: what
 * a provider made on start can do is known only then.
 */
function wrapped(
	state: RepositoryState,
	sealing: Sealing,
	provider: IRepositoryProvider,
	rows: MigratedRows | undefined,
): IRepositoryProvider {
	const inner = provider as unknown as Record<PropertyKey, unknown>;
	const operations = sealedOperations(state, sealing, provider, rows);
	const bound = new Map<PropertyKey, unknown>();
	return new Proxy(
		{},
		{
			get(_target, member) {
				if (Object.hasOwn(operations, member)) {
					return operations[member as keyof Operations];
				}
				const value = inner[member];
				if (typeof value !== "function" || member === "constructor") {
					return value;
				}
				if (!bound.has(member)) bound.set(member, value.bind(provider));
				return bound.get(member);
			},
			has: (_target, member) => member in provider,
			getPrototypeOf: () => provider,
			set: () => false,
			defineProperty: () => false,
		},
	) as unknown as IRepositoryProvider;
}

/** Whether the entity of `state` has a key to encrypt. */
export function encrypts(state: RepositoryState): boolean {
	return sealingOf(state.entity) !== undefined;
}

const wrappers = new WeakMap<
	RepositoryState,
	WeakMap<IRepositoryProvider, IRepositoryProvider>
>();

/**
 * `provider`, one the repository of `state` reads and writes through, with
 * the values of the `encrypted` keys of its entity sealed in the store and in
 * clear for the caller; `provider` itself when there are none.
 */
export function encryptedProviderOf(
	state: RepositoryState,
	provider: IRepositoryProvider,
): IRepositoryProvider {
	const sealing = sealingOf(state.entity);
	if (sealing === undefined) return provider;
	const known = wrappers.get(state) ?? new WeakMap();
	let wrapper = known.get(provider);
	if (wrapper === undefined) {
		wrapper = wrapped(state, sealing, provider, undefined);
		wrappers.set(state, known.set(provider, wrapper));
	}
	return wrapper;
}

/**
 * The provider `app.migrate` walks the rows of `state` through: as
 * `encryptedProviderOf`, but a row with a value that does not open is given
 * as it is stored (`unreadableRow`), and one to encrypt again is told
 * (`isStaleRow`).
 */
export function migratingProviderOf(
	state: RepositoryState,
): IRepositoryProvider {
	const sealing = sealingOf(state.entity);
	return sealing === undefined
		? state.provider
		: wrapped(state, sealing, state.provider, migrated);
}

/**
 * Throws `InvalidRepositoryDeclaration` when the repository `name` names an
 * encrypted key of `entity` where the store would have to read it.
 */
export function assertNotEncrypted(
	name: string,
	entity: object,
	{
		actions,
		indexes,
		text,
		parents,
		scope,
	}: {
		readonly actions: readonly unknown[];
		readonly indexes: Readonly<Record<string, RepositoryIndex>>;
		readonly text: readonly string[];
		readonly parents: Readonly<Record<string, unknown>>;
		readonly scope: string | undefined;
	},
): void {
	const encryption = encryptionIn(entity);
	if (encryption === undefined) return;
	const refuse = (reason: string): never => {
		throw new InvalidRepositoryDeclaration({
			source: name,
			details: {
				reason: `${reason}, which is encrypted: the store cannot read it.`,
			},
		});
	};
	for (const key of encryption.keys) {
		for (const [index, { where, orderBy, startsWith }] of Object.entries(
			indexes,
		)) {
			if (where.includes(key) || orderBy === key || startsWith === key) {
				refuse(`The index "${index}" names "${key}"`);
			}
		}
		if (text.includes(key)) refuse(`text names "${key}"`);
		if (Object.hasOwn(parents, key)) refuse(`The parent is held by "${key}"`);
		if (scope === key) refuse(`The scope is held by "${key}"`);
		const finder = `findManyBy${key.charAt(0).toUpperCase()}${key.slice(1)}`;
		if (actions.includes(finder)) refuse(`"${finder}" matches "${key}"`);
	}
}

/**
 * Seals and opens a value as the entity of each of `repositories` would, so
 * that an application with no cipher, no key or a wrong one does not start.
 * Nothing for those that encrypt nothing.
 */
export async function checkCiphers(
	repositories: Iterable<unknown>,
): Promise<void> {
	for (const repository of repositories) {
		const state = findState(repository);
		const sealing = state && sealingOf(state.entity);
		if (sealing === undefined) continue;
		const cipher = cipherOf(state as RepositoryState);
		const [name] = sealing.names;
		const [key] = [...sealing.keys] as [string];
		const sealed = await sealedValue(cipher, name, key, name);
		const opened = await openedValue(cipher, [name], [key], sealed as string);
		if (typeof opened !== "string" && opened.value === name) continue;
		throw new InvalidEncryptionKeys({
			source: name,
			details: { reason: "the cipher does not open what it encrypts." },
		});
	}
}
