/** The contract of `sharpImageProcessor`, bundled and run on Node. */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { imageProcessorContract } from "../src/images/contract";
import { sharpImageProcessor } from "../src/images/sharp";

const expect = (actual: unknown) => ({
	toBe: (expected: unknown) => assert.equal(actual, expected),
	toEqual: (expected: unknown) => assert.deepStrictEqual(actual, expected),
});

imageProcessorContract({ describe, it, expect } as never, {
	name: "sharp on Node",
	create: () => sharpImageProcessor(),
});
