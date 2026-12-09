import { mkdir, mkdtemp, realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { makeProject } from "./project";

const json = (value: unknown) => JSON.stringify(value, null, 2);

export const libSpec = {
	version: 1,
	name: "lib",
	output: { dir: "src/domain" },
	blueprints: { Address: { fields: { street: "string", zip: "string" } } },
};

export const appSpec = {
	version: 1,
	name: "shop",
	output: { dir: "src/domain" },
	extends: ["@acme/lib"],
	blueprints: { Order: { fields: { address: "Address", note: "string" } } },
};

/** A workspace member `name` at `dir` (relative to the project) with its spec. */
export const memberFiles = (
	dir: string,
	name: string,
	spec: unknown,
): Record<string, string> => ({
	[`${dir}/package.json`]: json({
		name,
		version: "1.0.0",
		exports: { ".": "./src/domain/index.ts", "./afora.json": "./afora.json" },
	}),
	[`${dir}/afora.json`]: json(spec),
});

/** The link `<project>/node_modules/<name>` to `target`. */
export async function link(project: string, name: string, target: string) {
	const at = join(project, "node_modules", name);
	await mkdir(dirname(at), { recursive: true });
	await symlink(target, at);
}

/**
 * A Bun/npm/pnpm workspace: a root with `workspaces`, an application spec
 * that extends `@acme/lib`, `packages/lib` and `node_modules/@acme/lib`
 * linking to it. `outside` is a directory beside the project.
 */
export async function workspace(
	options: {
		app?: unknown;
		lib?: unknown;
		files?: Record<string, string>;
		/** More links in node_modules: `[name, target]`. */
		links?: readonly (readonly [string, string])[];
	} = {},
): Promise<{ dir: string; outside: string }> {
	const dir = await makeProject({
		"package.json": json({
			name: "acme",
			private: true,
			workspaces: ["packages/*"],
			dependencies: { "@acme/lib": "workspace:*" },
		}),
		"afora.json": json(options.app ?? appSpec),
		...memberFiles("packages/lib", "@acme/lib", options.lib ?? libSpec),
		...options.files,
	});
	await link(dir, "@acme/lib", "../../packages/lib");
	for (const [name, target] of options.links ?? [])
		await link(dir, name, target);
	const outside = await realpath(await mkdtemp(join(tmpdir(), "afora-out-")));
	return { dir, outside };
}
