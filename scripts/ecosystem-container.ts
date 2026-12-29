/**
 * The install of one package, run inside the container of
 * scripts/ecosystem.ts and never on the host: it copies the package to a work
 * folder, installs it, and installs again with its `@afora/*` replaced. An
 * install may run code of the package (a `bunfig.toml` scanner runs even with
 * `--ignore-scripts`), which is why it happens here. Built-ins only: this file
 * is mounted alone.
 *
 *   bun prepare.ts '{"directory":".","uses":[],"version":"27.1.0"}'
 *   bun prepare.ts '{"directory":".","uses":[]}'   # the tarballs of /packages
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const SOURCE = "/src";
const WORK = "/work/package";
const TARBALLS = "/packages";
/** Told apart from a failed install by scripts/ecosystem.ts. */
const NO_TARBALL = 3;
const FIELDS = [
	"dependencies",
	"devDependencies",
	"peerDependencies",
	"optionalDependencies",
] as const;

const { directory, uses, version } = JSON.parse(process.argv[2] as string) as {
	directory: string;
	uses: string[];
	version?: string;
};

function run(command: string[]) {
	const { exitCode } = Bun.spawnSync(command, {
		cwd: existsSync(WORK) ? WORK : "/work",
		env: { ...process.env, BUN_INSTALL_CACHE_DIR: "/work/cache" },
		stdout: "inherit",
		stderr: "inherit",
	});
	if (exitCode !== 0) process.exit(1);
}

run(["cp", "-a", `${SOURCE}/${directory}/.`, WORK]);
rmSync(`${WORK}/.git`, { recursive: true, force: true });
rmSync(`${WORK}/node_modules`, { recursive: true, force: true });
if (existsSync(`${WORK}/bun.lock`) || existsSync(`${WORK}/bun.lockb`))
	run(["bun", "install", "--frozen-lockfile", "--ignore-scripts"]);

const manifest = JSON.parse(readFileSync(`${WORK}/package.json`, "utf8"));
const tarballs: Record<string, { file: string; version: string }> =
	version === undefined
		? JSON.parse(readFileSync(`${TARBALLS}/tarballs.json`, "utf8"))
		: {};

const needed = new Set([
	"@afora/core",
	...uses,
	...FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})).filter(
		(name) => name.startsWith("@afora/"),
	),
]);
for (const field of [...FIELDS, "peerDependenciesMeta", "resolutions"])
	for (const name of needed) delete manifest[field]?.[name];

const specOf = (name: string): string => {
	if (version !== undefined) return version;
	const tarball = tarballs[name];
	if (!tarball) {
		console.error(`no tarball of ${name} was built`);
		// the core is always built: without it something here is broken
		process.exit(name === "@afora/core" ? 1 : NO_TARBALL);
	}
	return `file:${TARBALLS}/${tarball.file}`;
};
manifest.dependencies ??= {};
manifest.overrides ??= {};
for (const name of needed) {
	manifest.dependencies[name] = specOf(name);
	manifest.overrides[name] = specOf(name);
}
// every tarball, so that no dependency of a tarball comes from the registry
for (const name of Object.keys(tarballs))
	manifest.overrides[name] = specOf(name);
writeFileSync(`${WORK}/package.json`, JSON.stringify(manifest, null, "\t"));

// Bun follows `paths` when it runs a test, which would test a source beside the
// package and not what was installed
if (existsSync(`${WORK}/tsconfig.json`)) {
	const tsconfig = Bun.JSONC.parse(
		readFileSync(`${WORK}/tsconfig.json`, "utf8"),
	) as { extends?: unknown; compilerOptions?: { paths?: object } };
	delete tsconfig.extends;
	const paths = tsconfig.compilerOptions?.paths as Record<string, unknown>;
	for (const key of Object.keys(paths ?? {}))
		if (/^(@afora\/|drizzle-orm($|\/))/.test(key)) delete paths[key];
	rmSync(`${WORK}/tsconfig.json`);
	writeFileSync(`${WORK}/tsconfig.json`, JSON.stringify(tsconfig));
}

rmSync(`${WORK}/node_modules`, { recursive: true, force: true });
run(["bun", "install", "--ignore-scripts"]);

for (const name of needed) {
	const expected = version ?? tarballs[name]?.version;
	const installed = JSON.parse(
		readFileSync(`${WORK}/node_modules/${name}/package.json`, "utf8"),
	).version;
	if (installed !== expected) {
		console.error(`${name}: ${installed} was installed, not ${expected}`);
		process.exit(1);
	}
}
