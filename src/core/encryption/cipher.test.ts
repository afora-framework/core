import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	entityOf,
	repositoryOf,
} from "../../index";
import { configure, resetRuntime } from "../../std/runtime";
import { withRuntime } from "../runtime-scope";
import { aesGcmCipher, currentCipher, KEYS_VARIABLE } from "./cipher";
import { boundTo, openedOf, sealedOf } from "./envelope";
import { EncryptionKeyRequired, InvalidEncryptionKeys } from "./exceptions";
import type { Cipher } from "./types/cipher.interface";

const keyOf = (byte: number) =>
	Buffer.from(new Uint8Array(32).fill(byte)).toString("base64");
const text = (value: string) => new TextEncoder().encode(value);
const messageOf = (run: () => unknown): string => {
	try {
		run();
	} catch (error) {
		expect(error).toBeInstanceOf(InvalidEncryptionKeys);
		return (error as Error).message;
	}
	throw new Error("Expected the keys to be refused");
};

let before: string | undefined;
beforeEach(() => {
	before = process.env[KEYS_VARIABLE];
	delete process.env[KEYS_VARIABLE];
	resetRuntime();
});
afterEach(() => {
	if (before === undefined) delete process.env[KEYS_VARIABLE];
	else process.env[KEYS_VARIABLE] = before;
	resetRuntime();
});

describe("aesGcmCipher", () => {
	const cipher = aesGcmCipher({ keys: { a: keyOf(1) }, current: "a" });
	const use = { keyId: "a", aad: boundTo("a", "Patient", "document") };

	test("opens what it encrypts, with a nonce of its own for each value (#197)", async () => {
		const [one, two] = await Promise.all([
			cipher.encrypt(text("123"), use),
			cipher.encrypt(text("123"), use),
		]);
		expect(one).not.toEqual(two);
		expect(one.slice(0, 12)).not.toEqual(two.slice(0, 12));
		expect(await cipher.decrypt(one, use)).toEqual(text("123"));
	});

	test("opens nothing that was changed, or bound to something else (#197)", async () => {
		const data = await cipher.encrypt(text("123"), use);
		for (const at of [0, 12, data.length - 1]) {
			const changed = data.slice();
			changed[at] = (changed[at] as number) ^ 1;
			expect(await cipher.decrypt(changed, use)).toBeUndefined();
		}
		for (const aad of [
			boundTo("a", "Patient", "name"),
			boundTo("a", "Doctor", "document"),
			boundTo("b", "Patient", "document"),
		]) {
			expect(await cipher.decrypt(data, { keyId: "a", aad })).toBeUndefined();
		}
		expect(await cipher.decrypt(data.slice(0, 20), use)).toBeUndefined();
		expect(
			await cipher.decrypt(data, { ...use, keyId: "gone" }),
		).toBeUndefined();
	});

	test("refuses bad keys without showing them (#197)", () => {
		const short = Buffer.from("too short").toString("base64");
		expect(
			messageOf(() => aesGcmCipher({ keys: { a: short }, current: "a" })),
		).not.toContain(short);
		const id = "a key given as an id";
		expect(
			messageOf(() => aesGcmCipher({ keys: { [id]: keyOf(1) }, current: id })),
		).not.toContain(id);
		messageOf(() => aesGcmCipher({ keys: { a: keyOf(1) }, current: "b" }));
		messageOf(() => aesGcmCipher({ keys: { a: "%%" }, current: "a" }));
		messageOf(() => aesGcmCipher(undefined as never));
	});

	test("does not show a key given where its id goes (#197)", () => {
		const secret = Buffer.from(new Uint8Array(32).fill(9)).toString(
			"base64url",
		);
		const told: string[] = [];
		const tell = (run: () => unknown) => {
			try {
				run();
			} catch (error) {
				told.push(`${(error as Error).message} ${JSON.stringify(error)}`);
			}
		};
		tell(() => aesGcmCipher({ keys: { [secret]: "a" }, current: "a" }));
		for (const text of [
			`${secret}:2027a`,
			`${secret}:${secret},${secret}:2027a`,
		]) {
			process.env[KEYS_VARIABLE] = text;
			tell(() => currentCipher());
		}
		delete process.env[KEYS_VARIABLE];
		expect(told).toHaveLength(3);
		expect(told.join()).not.toContain(secret);
		expect(told[1]).toContain("key 1 must be 32 bytes");
	});

	test("takes a key in base64url, padded or not (#197)", () => {
		const bytes = Buffer.from(new Uint8Array(32).fill(0xfb));
		for (const key of [
			bytes.toString("base64"),
			bytes.toString("base64url"),
			bytes.toString("base64").replace("=", ""),
		]) {
			expect(aesGcmCipher({ keys: { a: key }, current: "a" })).toBeDefined();
		}
	});
});

describe("the cipher in use", () => {
	test("reads its keys from the environment on first use, the first one the current (#197)", async () => {
		expect(() => currentCipher()).toThrow(EncryptionKeyRequired);
		process.env[KEYS_VARIABLE] = `new:${keyOf(2)}, old:${keyOf(1)}`;
		const cipher = currentCipher();
		expect(cipher.currentKeyId()).toBe("new");
		expect(currentCipher()).toBe(cipher);
		const old = aesGcmCipher({ keys: { old: keyOf(1) }, current: "old" });
		const use = { keyId: "old", aad: text("x") };
		expect(
			await cipher.decrypt(await old.encrypt(text("1"), use), use),
		).toEqual(text("1"));
	});

	test("refuses a malformed variable without showing it (#197)", () => {
		for (const value of [
			keyOf(3),
			`a:${keyOf(3)},a:${keyOf(3)}`,
			`a:${keyOf(3)}x9`,
			`a:${keyOf(3)},`,
		]) {
			process.env[KEYS_VARIABLE] = value;
			expect(messageOf(() => currentCipher())).not.toContain(
				keyOf(3).slice(0, 12),
			);
		}
	});

	test("configure replaces it, an application and withRuntime come first (#197)", () => {
		const cipherOf = (id: string): Cipher =>
			aesGcmCipher({ keys: { [id]: keyOf(1) }, current: id });
		configure({ cipher: cipherOf("configured") });
		expect(currentCipher().currentKeyId()).toBe("configured");
		withRuntime({ cipher: cipherOf("scoped") }, () => {
			expect(currentCipher().currentKeyId()).toBe("scoped");
		});
		resetRuntime();
		expect(() => currentCipher()).toThrow(EncryptionKeyRequired);
		expect(() =>
			withRuntime({ cipher: { encrypt() {} } as never }, () => undefined),
		).toThrow("currentKeyId, encrypt and decrypt");
	});
});

describe("start", () => {
	const appWith = (cipher?: Cipher) => {
		class Patient extends entityOf(
			blueprintOf((ctx) => ({ document: ctx.string })),
			{ name: "Patient", encrypted: ["document"] },
		) {}
		return applicationOf({
			name: "clinic",
			entities: { Patient },
			repositories: {
				Patients: repositoryOf({ entity: Patient, actions: ["create"] }),
			},
			...(cipher === undefined ? {} : { runtime: { cipher } }),
		});
	};
	const good = aesGcmCipher({ keys: { a: keyOf(1) }, current: "a" });

	test("fails without a key, and with a cipher that does not open what it wrote (#197)", async () => {
		expect(appWith().start()).rejects.toThrow(EncryptionKeyRequired);
		const app = appWith(good);
		await app.start();
		await app.stop();
		const broken: Cipher = { ...good, decrypt: async () => undefined };
		expect(appWith(broken).start()).rejects.toThrow("does not open");
	});

	test("without start, the first write fails and stores nothing (#197)", async () => {
		const app = appWith();
		expect(
			app.repositories.Patients.create({ document: "123" }),
		).rejects.toThrow(EncryptionKeyRequired);
	});
});

describe("the envelope", () => {
	test("carries its version and the id of the key, and nothing else is read as one (#197)", () => {
		const sealed = sealedOf("k-1", new Uint8Array([255, 254, 253]));
		expect(sealed).toBe("afora:enc:1:k-1:__79");
		expect(openedOf(sealed)).toEqual({
			keyId: "k-1",
			data: new Uint8Array([255, 254, 253]),
		});
		for (const other of [
			"afora:enc:2:k-1:__79",
			"afora:enc:1:k-1:",
			"afora:enc:1::__79",
			"afora:enc:1:k 1:__79",
			"afora:enc:1:k-1:__79:x",
		]) {
			expect(openedOf(other)).toBeUndefined();
		}
	});

	test("holds a value of many bytes (#197)", () => {
		const data = new Uint8Array(100_000).map((_, at) => at % 251);
		expect(openedOf(sealedOf("a", data))?.data).toEqual(data);
	});
});
