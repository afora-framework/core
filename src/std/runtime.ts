import { currentTime, setClock } from "../core/clock";
import { setCipher } from "../core/encryption/cipher";
import { ExceptionLayers } from "../core/exception/enums/exception-layers";
import { exceptionOf } from "../core/exception/exception";
import { markExported } from "../core/exception/exported-mark";
import { setCounter } from "../core/limits/counter";
import {
	activeRuntime,
	type IdGenerator,
	type PasswordHasher,
	type RandomSource,
	type RuntimeServices,
} from "../core/runtime-scope";

export type {
	IdGenerator,
	PasswordHasher,
	RandomSource,
	RuntimeServices,
} from "../core/runtime-scope";

/** No password hasher can run here; call `configure({ hasher })`. */
export const PasswordHasherRequired = exceptionOf({
	layer: ExceptionLayers.Property,
	name: "PasswordHasherRequired",
	message:
		"No password hasher is available: this runtime has neither Bun.password nor native argon2 (node:crypto, Node >= 24.7). Call configure({ hasher }) with your own PasswordHasher.",
});

/** No source of random bytes is available: the runtime has no `crypto.getRandomValues`. */
export const RandomSourceRequired = exceptionOf({
	layer: ExceptionLayers.Property,
	name: "RandomSourceRequired",
	message:
		"No source of random bytes is available: this runtime has no crypto.getRandomValues (React Native with Hermes has none). Install expo-crypto or react-native-get-random-values and load it before afora, or call configure({ random }) with a function that fills a Uint8Array with random bytes.",
});

/** The hasher in use cannot verify without waiting; use `verify` instead. */
export const SyncVerifyUnsupported = exceptionOf({
	layer: ExceptionLayers.Property,
	name: "SyncVerifyUnsupported",
	message:
		"The configured password hasher has no verifySync. Use verify, or configure a hasher that provides verifySync.",
});

// The three the package exports count as core exceptions for `useCaseOf({ errors })`.
markExported(
	PasswordHasherRequired,
	RandomSourceRequired,
	SyncVerifyUnsupported,
);

/** The only argon2 version `node:crypto` derives. */
const ARGON2_VERSION = 19;

/** Argon2id settings; the same as Bun's default (m=64 MiB, t=2, p=1). */
const ARGON2_PARAMS = {
	memory: 65536,
	passes: 2,
	parallelism: 1,
	tagLength: 32,
	saltLength: 32,
	version: ARGON2_VERSION,
} as const;

interface Argon2Parameters {
	message: string;
	nonce: Uint8Array;
	parallelism: number;
	tagLength: number;
	memory: number;
	passes: number;
}

/** The parts of `node:crypto` the argon2 hasher needs. */
interface Argon2Crypto {
	argon2: (
		algorithm: string,
		parameters: Argon2Parameters,
		callback: (error: Error | null, key: Uint8Array) => void,
	) => void;
	argon2Sync: (algorithm: string, parameters: Argon2Parameters) => Uint8Array;
	randomBytes(size: number): Uint8Array;
	timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

/** What `defaultHasherOf` inspects; pass your own to test other runtimes. */
export interface HasherEnvironment {
	bun?: { password?: unknown };
	crypto?: Partial<Argon2Crypto>;
}

/** `bytes` as unpadded standard base64. */
export const toBase64 = (bytes: Uint8Array): string =>
	btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")).replace(
		/=+$/,
		"",
	);

/** The bytes of standard base64 `text`, padded or not. */
export const fromBase64 = (text: string): Uint8Array =>
	Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

/** Writes an argon2id hash as a PHC string. */
export function encodePhc(salt: Uint8Array, tag: Uint8Array): string {
	const { memory, passes, parallelism, version } = ARGON2_PARAMS;
	return `$argon2id$v=${version}$m=${memory},t=${passes},p=${parallelism}$${toBase64(salt)}$${toBase64(tag)}`;
}

const PHC =
	/^\$argon2id\$v=(\d+)\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** An argon2id hash read from a PHC string. */
export interface DecodedPhc {
	readonly version: number;
	readonly memory: number;
	readonly passes: number;
	readonly parallelism: number;
	readonly salt: Uint8Array;
	readonly tag: Uint8Array;
}

/** The settings, salt and tag inside an argon2id PHC string; `undefined` if it is not one. */
export function decodePhc(phc: string): DecodedPhc | undefined {
	const match = PHC.exec(phc);
	if (!match) return undefined;
	return {
		version: Number(match[1]),
		memory: Number(match[2]),
		passes: Number(match[3]),
		parallelism: Number(match[4]),
		salt: fromBase64(match[5] as string),
		tag: fromBase64(match[6] as string),
	};
}

/**
 * A hash with the default settings, verified in place of a hash the hasher
 * cannot read, so that such a hash takes as long as a wrong password.
 */
const UNREADABLE_STAND_IN = encodePhc(new Uint8Array(32), new Uint8Array(32));

/** An argon2id hasher on top of native `node:crypto`, or `undefined` if it lacks argon2. */
export function nodeHasherOf(
	crypto: Partial<Argon2Crypto>,
): PasswordHasher | undefined {
	const { argon2, argon2Sync, randomBytes, timingSafeEqual } = crypto;
	if (!argon2 || !argon2Sync || !randomBytes || !timingSafeEqual) {
		return undefined;
	}

	const derive = (parameters: Argon2Parameters) =>
		new Promise<Uint8Array>((resolve, reject) => {
			argon2("argon2id", parameters, (error, key) =>
				error ? reject(error) : resolve(key),
			);
		});
	const parametersOf = (
		plain: string,
		parsed: DecodedPhc,
	): Argon2Parameters => ({
		message: plain,
		nonce: parsed.salt,
		parallelism: parsed.parallelism,
		tagLength: parsed.tag.length,
		memory: parsed.memory,
		passes: parsed.passes,
	});
	const standIn = decodePhc(UNREADABLE_STAND_IN) as DecodedPhc;
	// A hash node:crypto cannot derive (not argon2id, another version) is read as the stand-in.
	const decode = (hash: string) => {
		const parsed = decodePhc(hash);
		return parsed && parsed.version === ARGON2_VERSION ? parsed : undefined;
	};
	const matches = (tag: Uint8Array, expected: Uint8Array) =>
		tag.length === expected.length && timingSafeEqual(tag, expected);

	return {
		async hash(plain) {
			const salt = randomBytes(ARGON2_PARAMS.saltLength);
			const tag = await derive({
				message: plain,
				nonce: salt,
				parallelism: ARGON2_PARAMS.parallelism,
				tagLength: ARGON2_PARAMS.tagLength,
				memory: ARGON2_PARAMS.memory,
				passes: ARGON2_PARAMS.passes,
			});
			return encodePhc(salt, tag);
		},
		// A hash it cannot read verifies as false, after the work of a wrong password.
		async verify(plain, hash) {
			const parsed = decode(hash);
			if (parsed) {
				try {
					return matches(await derive(parametersOf(plain, parsed)), parsed.tag);
				} catch {}
			}
			await derive(parametersOf(plain, standIn));
			return false;
		},
		verifySync(plain, hash) {
			const parsed = decode(hash);
			if (parsed) {
				try {
					const tag = argon2Sync("argon2id", parametersOf(plain, parsed));
					return matches(tag, parsed.tag);
				} catch {}
			}
			argon2Sync("argon2id", parametersOf(plain, standIn));
			return false;
		},
	};
}

/** The slice of `Bun.password` afora uses. */
interface BunPassword {
	hash(plain: string, options: { algorithm: "argon2id" }): Promise<string>;
	verify(plain: string, hash: string): Promise<boolean>;
	verifySync(plain: string, hash: string): boolean;
}

/**
 * Wraps `Bun.password` as an argon2id hasher. A hash it cannot read verifies
 * as false, after the work of a wrong password.
 */
function bunHasherOf(password: BunPassword): PasswordHasher {
	return {
		hash: (plain) => password.hash(plain, { algorithm: "argon2id" }),
		async verify(plain, hash) {
			try {
				return await password.verify(plain, hash);
			} catch {
				await password.verify(plain, UNREADABLE_STAND_IN);
				return false;
			}
		},
		verifySync(plain, hash) {
			try {
				return password.verifySync(plain, hash);
			} catch {
				password.verifySync(plain, UNREADABLE_STAND_IN);
				return false;
			}
		},
	};
}

/** A hasher that only throws `PasswordHasherRequired`. */
function missingHasher(): PasswordHasher {
	return {
		hash: () =>
			Promise.reject(new PasswordHasherRequired({ source: "password" })),
		verify: () =>
			Promise.reject(new PasswordHasherRequired({ source: "password" })),
		verifySync: () => {
			throw new PasswordHasherRequired({ source: "password" });
		},
	};
}

/**
 * The hasher a runtime gets by default: `Bun.password` on Bun, native
 * argon2 on a Node that has it, otherwise one that throws
 * `PasswordHasherRequired`.
 */
export function defaultHasherOf(
	environment: HasherEnvironment,
): PasswordHasher {
	if (environment.bun?.password) {
		return bunHasherOf(environment.bun.password as BunPassword);
	}
	const node = environment.crypto && nodeHasherOf(environment.crypto);
	return node ?? missingHasher();
}

let lastTimestamp = 0;
let sequence = 0;

/** The two hexadecimal digits of each byte. */
const HEX: readonly string[] = Array.from({ length: 256 }, (_, byte) =>
	byte.toString(16).padStart(2, "0"),
);

/** Random bytes each id takes: two for the start of its sequence, eight for its tail. */
const RANDOM_PER_ID = 10;
/**
 * Random bytes for the next ids, filled by one call of `getRandomValues`
 * every 64 ids instead of one call per id; `randomAt` is where the next id
 * starts, the end of the pool when it has to be filled.
 */
const randomPool = new Uint8Array(RANDOM_PER_ID * 64);
let randomAt = randomPool.length;
/** The ten random bytes of one id made with the random source of a scope or an application. */
const scopedBytes = new Uint8Array(RANDOM_PER_ID);
/** The source `configure({ random })` gave; the platform's `crypto.getRandomValues` when none. */
let configuredRandom: RandomSource | undefined;

/** Fills `bytes` from `source`, or from the platform; throws `RandomSourceRequired` without either. */
function fillRandom(bytes: Uint8Array, source: RandomSource | undefined): void {
	if (source) {
		source(bytes);
		return;
	}
	const crypto = (globalThis as { crypto?: { getRandomValues?: RandomSource } })
		.crypto;
	if (typeof crypto?.getRandomValues !== "function") {
		throw new RandomSourceRequired({ source: "id" });
	}
	crypto.getRandomValues(bytes);
}

/**
 * A UUID v7 (RFC 9562): 48-bit unix milliseconds, version 7, variant 10.
 * Ids made in the same millisecond count up in the 12-bit `rand_a` field,
 * so they sort in creation order.
 */
export function uuidv7(now: number = currentTime()): string {
	const scoped = activeRuntime()?.random;
	let random = randomPool;
	let at = 0;
	if (scoped) {
		// A source of a scope or an application never goes through the shared pool.
		random = scopedBytes;
		fillRandom(scopedBytes, scoped);
	} else {
		if (randomAt === randomPool.length) {
			fillRandom(randomPool, configuredRandom);
			randomAt = 0;
		}
		at = randomAt;
		randomAt += RANDOM_PER_ID;
	}
	const start = ((random[at + 8] as number) << 8) | (random[at + 9] as number);

	if (now > lastTimestamp) {
		lastTimestamp = now;
		sequence = start & 0x7ff;
	} else if (sequence < 0xfff) {
		sequence++;
	} else {
		lastTimestamp++;
		sequence = start & 0x7ff;
	}

	// The timestamp is over 32 bits, so its two halves are taken apart by division.
	const high = Math.floor(lastTimestamp / 2 ** 32);
	const low = lastTimestamp % 2 ** 32;
	const hex = (byte: number) => HEX[byte & 0xff] as string;
	return (
		hex(high >>> 8) +
		hex(high) +
		hex(low >>> 24) +
		hex(low >>> 16) +
		"-" +
		hex(low >>> 8) +
		hex(low) +
		"-" +
		hex(0x70 | (sequence >>> 8)) +
		hex(sequence) +
		"-" +
		hex(((random[at] as number) & 0x3f) | 0x80) +
		hex(random[at + 1] as number) +
		"-" +
		hex(random[at + 2] as number) +
		hex(random[at + 3] as number) +
		hex(random[at + 4] as number) +
		hex(random[at + 5] as number) +
		hex(random[at + 6] as number) +
		hex(random[at + 7] as number)
	);
}

let hasher: PasswordHasher | undefined;
const defaultIdGenerator: IdGenerator = () => uuidv7();
let idGenerator: IdGenerator = defaultIdGenerator;

/**
 * Replaces the password hasher, the id generator, the random source, the clock,
 * the counter of the limits and/or the cipher of the process; `withRuntime`
 * and the `runtime` of an application come first.
 */
export function configure(services: RuntimeServices): void {
	if (services.hasher) hasher = services.hasher;
	if (services.idGenerator) idGenerator = services.idGenerator;
	if (services.random) {
		configuredRandom = services.random;
		randomAt = randomPool.length;
	}
	if (services.clock) setClock(services.clock);
	if (services.counter) setCounter(services.counter);
	if (services.cipher) setCipher(services.cipher);
}

/** Puts the services back to their defaults and restarts the id clock. */
export function resetRuntime(): void {
	hasher = undefined;
	idGenerator = defaultIdGenerator;
	configuredRandom = undefined;
	randomAt = randomPool.length;
	setClock(undefined);
	setCounter(undefined);
	setCipher(undefined);
	lastTimestamp = 0;
	sequence = 0;
}

/**
 * `node:crypto`, loaded now and not at import, so that afora loads where
 * there is none; `undefined` when the runtime cannot give it synchronously.
 */
function nodeCryptoOf(): Partial<Argon2Crypto> | undefined {
	const process = (
		globalThis as {
			process?: {
				getBuiltinModule?: (id: string) => unknown;
			};
		}
	).process;
	return process?.getBuiltinModule?.("node:crypto") as
		| Partial<Argon2Crypto>
		| undefined;
}

/**
 * The hasher in use: that of the `withRuntime` or the application running
 * the call, else the configured one; the default is chosen on first call, not
 * at import.
 */
export function currentHasher(): PasswordHasher {
	const scoped = activeRuntime()?.hasher;
	if (scoped !== undefined) return scoped;
	hasher ??= defaultHasherOf({
		bun: (globalThis as { Bun?: HasherEnvironment["bun"] }).Bun,
		crypto: nodeCryptoOf(),
	});
	return hasher;
}

/**
 * Whether the generator in use is the default one, whose ids `Id` accepts as
 * they are; one that `configure` put in its place is checked as any value.
 * @internal
 */
export function makesDefaultIds(): boolean {
	return (activeRuntime()?.idGenerator ?? idGenerator) === defaultIdGenerator;
}

/**
 * Makes an id with the generator in use: that of the `withRuntime` or the
 * application running the call, else the configured one.
 */
export function generateId(): string {
	return (activeRuntime()?.idGenerator ?? idGenerator)();
}

/** `verifySync` of the hasher in use, or throws `SyncVerifyUnsupported`. */
export function verifySyncWithCurrent(plain: string, hash: string): boolean {
	const current = currentHasher();
	if (!current.verifySync)
		throw new SyncVerifyUnsupported({ source: "password" });
	return current.verifySync(plain, hash);
}
