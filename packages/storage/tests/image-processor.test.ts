import { describe, expect, it, test } from "bun:test";
import { imageInfoOf } from "@afora/storage/images";
import {
	imageProcessorContract,
	memoryImageProcessor,
} from "@afora/storage/testing";

imageProcessorContract(
	{ describe, it, expect },
	{
		name: "memoryImageProcessor",
		create: memoryImageProcessor,
		// It writes PNG whatever the format asked.
		formats: ["png"],
	},
);

const source = async () => {
	const made = await memoryImageProcessor().process(
		(await import("./fixtures/images")).png(40, 20),
		{ width: 40, fit: "inside", format: "png", maxPixels: 800 },
	);
	return made.bytes;
};

/** The IDAT of a PNG, inflated. */
async function pixelsOf(bytes: Uint8Array): Promise<Uint8Array> {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let at = 8; at < bytes.length; at += view.getUint32(at) + 12) {
		if (String.fromCharCode(...bytes.subarray(at + 4, at + 8)) !== "IDAT") {
			continue;
		}
		const data = bytes.slice(at + 8, at + 8 + view.getUint32(at));
		const stream = new Blob([data])
			.stream()
			.pipeThrough(new DecompressionStream("deflate"));
		return new Uint8Array(await new Response(stream).arrayBuffer());
	}
	throw new Error("no IDAT");
}

describe("memoryImageProcessor", () => {
	test("makes a real PNG of the size asked, the same for the same call (#678)", async () => {
		const bytes = await source();
		const options = {
			width: 16,
			fit: "inside",
			format: "webp",
			maxPixels: 800,
		} as const;
		const first = await memoryImageProcessor().process(bytes, options);
		const second = await memoryImageProcessor().process(bytes, options);
		expect(first).toEqual(second);
		expect(first).toMatchObject({ width: 16, height: 8, type: "image/png" });
		// 8 rows of a filter byte and 16 pixels of 1 bit.
		expect((await pixelsOf(first.bytes)).length).toBe(8 * 3);
		const crc = new DataView(first.bytes.buffer).getUint32(29);
		expect(crc).toBe(Bun.hash.crc32(first.bytes.subarray(12, 29)));
	});

	test("stays tiny at the largest size (#678)", async () => {
		const { png } = await import("./fixtures/images");
		const made = await memoryImageProcessor().process(png(4096, 4096), {
			width: 4096,
			fit: "inside",
			format: "png",
			maxPixels: 40_000_000,
		});
		expect(imageInfoOf(made.bytes)).toMatchObject({
			width: 4096,
			height: 4096,
		});
		expect(made.bytes.length).toBeLessThan(10_000);
	});
});
