import { describe, expect, test } from "bun:test";
import { applicationOf } from "@afora/core";
import { s3StorageService, services } from "../../storage/src/std";
import {
	type CodegenOptions,
	extractSpec,
	generate,
	type Spec,
	validateSpec,
} from "../src";
import { experimentalPartsOf } from "../src/experimental-parts";

const OPTIONS: CodegenOptions = { services };
const options = { bucket: "uploads", region: "us-east-1" };
const spec: Spec = {
	version: 1,
	name: "files",
	services: { storage: { use: "s3Storage", options } },
};

describe("s3Storage in an afora.json", () => {
	test("validates, generates from @afora/storage/std, round-trips and is not experimental (#485)", () => {
		expect(validateSpec(spec, {}, OPTIONS)).toEqual([]);
		const application = generate(spec, {}, OPTIONS).find(({ path }) =>
			path.endsWith("application.ts"),
		)?.contents;
		expect(application).toContain(
			'import { s3StorageService } from "@afora/storage/std";',
		);

		// What the generated application registers, described and read back.
		const App = applicationOf({
			name: "files",
			services: { storage: s3StorageService(options) },
		});
		const extracted = extractSpec(App, { services });
		expect(extracted.services).toEqual(spec.services);
		expect(validateSpec(extracted, {}, OPTIONS)).toEqual([]);

		expect(experimentalPartsOf(spec, {}, OPTIONS)).toEqual([]);
		const local: Spec = {
			...spec,
			services: {
				storage: { use: "localStorage", options: { directory: "up" } },
			},
		};
		expect(experimentalPartsOf(local, {}, OPTIONS)).toHaveLength(1);
	});
});
