import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../../..");

type Manifest = {
	name: string;
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
};

const read = (path: string) => Bun.file(`${ROOT}/${path}`).text();

/** The directories of a list of the release, in its order. */
const lists = async () => ({
	workflow: (await read(".github/workflows/release.yml"))
		.match(/for dir in (.+); do/)?.[1]
		?.split(" "),
	setup: (await read("scripts/release-setup.sh"))
		.match(/^DIRS=\((.+)\)$/m)?.[1]
		?.split(" "),
});

describe("the order of the release", () => {
	test("publishes every package after those of this repository it asks for (#399)", async () => {
		const { workflow, setup } = await lists();
		expect(workflow).toEqual(setup as string[]);
		const manifests = await Promise.all(
			(workflow as string[]).map(
				async (dir) =>
					JSON.parse(await read(`${dir}/package.json`)) as Manifest,
			),
		);
		const published = new Set<string>();
		const early: string[] = [];
		for (const manifest of manifests) {
			const asked = Object.keys({
				...manifest.dependencies,
				...manifest.peerDependencies,
			}).filter((name) => name.startsWith("@afora/"));
			early.push(
				...asked
					.filter((name) => !published.has(name))
					.map((name) => `${manifest.name} before ${name}`),
			);
			published.add(manifest.name);
		}
		expect(early).toEqual([]);
	});
});
