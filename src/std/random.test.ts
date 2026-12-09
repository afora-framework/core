import { afterEach, describe, expect, test } from "bun:test";
import {
	applicationOf,
	blueprintOf,
	configure,
	entityOf,
	ExceptionLayers,
	InvalidApplicationDeclaration,
	RandomSourceRequired,
	resetRuntime,
	useCaseOf,
	withRuntime,
} from "../index";
import { Exception } from "../core/exception/exception";
import { generateId, uuidv7 } from "./runtime";

const cryptoDescriptor = Object.getOwnPropertyDescriptor(globalThis, "crypto");

/** Takes `globalThis.crypto` away, as in React Native without a polyfill. */
function removeCrypto() {
	Object.defineProperty(globalThis, "crypto", {
		value: undefined,
		configurable: true,
		writable: true,
	});
}

afterEach(() => {
	if (cryptoDescriptor) {
		Object.defineProperty(globalThis, "crypto", cryptoDescriptor);
	}
	resetRuntime();
});

/** More ids than one pool of random bytes holds, so the source is read. */
const MANY = 200;
const makeMany = (make: () => string) => {
	let last = "";
	for (let i = 0; i < MANY; i++) last = make();
	return last;
};
const caught = (fn: () => unknown): unknown => {
	try {
		fn();
	} catch (error) {
		return error;
	}
	return undefined;
};

/** Every random byte is `byte`: the random part of an id is then predictable. */
const constant = (byte: number) => (bytes: Uint8Array) => {
	bytes.fill(byte);
};
/** The variant byte keeps its two high bits as `10`: 0xab & 0x3f | 0x80. */
const tailOf = (id: string) => id.slice(19);
const TAIL_AB = "abab-abababababab";
const TAIL_CD = "8dcd-cdcdcdcdcdcd";

describe("a random source for ids", () => {
	test("uuidv7 without crypto and without a source throws a named afora exception (#282)", () => {
		removeCrypto();
		const error = caught(() => makeMany(() => uuidv7()));
		expect(error).toBeInstanceOf(Exception);
		expect((error as Error).name).toBe("RandomSourceRequired");
	});

	test("creating an id through the generator without crypto throws the same exception (#282)", () => {
		removeCrypto();
		const error = caught(() => makeMany(generateId));
		expect(error).toBeInstanceOf(Exception);
		expect((error as Error).name).toBe("RandomSourceRequired");
	});

	test("the message names what is missing and the ways to provide it (#282)", () => {
		removeCrypto();
		const error = caught(() => makeMany(() => uuidv7())) as Error;
		expect(error.message).toContain("crypto.getRandomValues");
		expect(error.message).toContain("expo-crypto");
		expect(error.message).toContain("react-native-get-random-values");
		expect(error.message).toContain("configure({ random })");
	});

	test("by default the ids read crypto.getRandomValues, 64 ids per call (#282)", () => {
		const platform = globalThis.crypto;
		const sizes: number[] = [];
		Object.defineProperty(globalThis, "crypto", {
			value: {
				getRandomValues: (bytes: Uint8Array) => {
					sizes.push(bytes.length);
					return platform.getRandomValues(bytes);
				},
			},
			configurable: true,
			writable: true,
		});
		resetRuntime();
		for (let i = 0; i < 128; i++) uuidv7();
		expect(sizes).toEqual([640, 640]);
	});

	test("without crypto it never falls back to Math.random (#282)", () => {
		const random = Math.random;
		let calls = 0;
		Math.random = () => {
			calls++;
			return random();
		};
		try {
			removeCrypto();
			const error = caught(() => makeMany(() => uuidv7()));
			expect((error as Error).name).toBe("RandomSourceRequired");
			Object.defineProperty(globalThis, "crypto", {
				value: { getRandomValues: "not a function" },
				configurable: true,
				writable: true,
			});
			resetRuntime();
			expect((caught(() => uuidv7()) as Error).name).toBe(
				"RandomSourceRequired",
			);
			expect(calls).toBe(0);
		} finally {
			Math.random = random;
		}
	});

	test("RandomSourceRequired is an exception of the property layer, raised for an id (#282)", () => {
		removeCrypto();
		const error = caught(() => makeMany(() => uuidv7())) as Exception;
		expect(error).toBeInstanceOf(RandomSourceRequired);
		expect(error.layer).toBe(ExceptionLayers.Property);
		expect(error.source).toBe("id");
	});

	test("configure({ random }) makes ids without crypto, from the bytes it fills (#282)", () => {
		removeCrypto();
		configure({ random: constant(0xab) });
		const id = makeMany(() => uuidv7());
		expect(tailOf(id)).toBe(TAIL_AB);
	});

	test("configure({ random }) wins over the platform crypto (#282)", () => {
		resetRuntime();
		configure({ random: constant(0xab) });
		expect(tailOf(makeMany(() => uuidv7()))).toBe(TAIL_AB);
	});

	test("withRuntime({ random }) wins over configure, and ends with the call (#282)", () => {
		configure({ random: constant(0xab) });
		const scoped = withRuntime({ random: constant(0xcd) }, () =>
			makeMany(() => uuidv7()),
		);
		expect(tailOf(scoped)).toBe(TAIL_CD);
		expect(tailOf(makeMany(() => uuidv7()))).toBe(TAIL_AB);
	});

	test("applicationOf({ runtime: { random } }) wins over configure for the use cases it runs (#282)", async () => {
		configure({ random: constant(0xab) });
		const Note = blueprintOf((ctx) => ({ title: ctx.string }));
		class Item extends entityOf(Note) {}
		class Add extends useCaseOf({
			name: "Add",
			blueprint: Note,
			response: blueprintOf((ctx) => ({ id: ctx.string })),
		}) {
			override async execute() {
				return { id: new Item(this.input).id };
			}
		}
		const app = applicationOf({
			name: "Random",
			useCases: { Add },
			runtime: { random: constant(0xcd) },
		});
		const { id } = await app.run(Add, { title: "a" });
		expect(tailOf(id)).toBe(TAIL_CD);
		expect(tailOf(makeMany(() => uuidv7()))).toBe(TAIL_AB);
	});

	test("resetRuntime puts the platform source back and drops the configured one (#282)", () => {
		removeCrypto();
		configure({ random: constant(0xab) });
		expect(tailOf(makeMany(() => uuidv7()))).toBe(TAIL_AB);
		resetRuntime();
		const error = caught(() => makeMany(() => uuidv7()));
		expect((error as Error).name).toBe("RandomSourceRequired");
	});

	test("a random that is not a function is rejected where services are given (#282)", () => {
		expect(() => withRuntime({ random: 1 as never }, () => 0)).toThrow(
			TypeError,
		);
		expect(() =>
			applicationOf({ name: "Bad", runtime: { random: 1 as never } }),
		).toThrow(InvalidApplicationDeclaration);
		expect(() => withRuntime({ random: constant(1) }, () => 0)).not.toThrow();
		expect(() =>
			applicationOf({ name: "Good", runtime: { random: constant(1) } }),
		).not.toThrow();
	});

	test("describe shows the random service as opaque, like the other services (#282)", () => {
		const app = applicationOf({
			name: "Described",
			runtime: { random: constant(1) },
		});
		expect(app.describe().runtime).toEqual({ random: { kind: "opaque" } });
	});
});
