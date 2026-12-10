import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

interface Manifest {
	readonly name?: string;
	readonly version?: string;
	readonly peerDependencies?: Readonly<Record<string, string>>;
}

const readManifest = (path: string | URL): Manifest | undefined => {
	try {
		return JSON.parse(readFileSync(path, "utf8")) as Manifest;
	} catch {
		return undefined;
	}
};

/** The package.json of `@afora/cli` itself (one directory above `src/` and `dist/`). */
export const ownManifest = (): Manifest =>
	readManifest(new URL("../package.json", import.meta.url)) ?? {};

/** The version of the package `name` as `from` (a file) resolves it, or `undefined`. */
function versionOf(name: string, from: string): string | undefined {
	try {
		const path = createRequire(from).resolve(`${name}/package.json`);
		return readManifest(path)?.version;
	} catch {
		return undefined;
	}
}

type Version = {
	readonly core: readonly [number, number, number];
	readonly pre: readonly string[];
};

function parseVersion(text: string): Version | undefined {
	const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(
		text.trim(),
	);
	if (!match) return undefined;
	return {
		core: [Number(match[1]), Number(match[2]), Number(match[3])],
		pre: match[4] ? match[4].split(".") : [],
	};
}

/** Compares two versions by semver precedence. */
function compare(a: Version, b: Version): number {
	for (let i = 0; i < 3; i++) {
		const diff = (a.core[i] as number) - (b.core[i] as number);
		if (diff !== 0) return Math.sign(diff);
	}
	if (a.pre.length === 0 || b.pre.length === 0) {
		return a.pre.length === b.pre.length ? 0 : a.pre.length === 0 ? 1 : -1;
	}
	for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
		const x = a.pre[i];
		const y = b.pre[i];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const nx = /^\d+$/.test(x);
		const ny = /^\d+$/.test(y);
		if (nx && ny && Number(x) !== Number(y))
			return Math.sign(Number(x) - Number(y));
		if (nx !== ny) return nx ? -1 : 1;
		if (x !== y) return x < y ? -1 : 1;
	}
	return 0;
}

const sameCore = (a: Version, b: Version) =>
	a.core.every((part, index) => part === b.core[index]);

/**
 * Whether `version` satisfies `range`, for the ranges the afora packages
 * use: `*`, an exact version, `>=x` and `^x`. A prerelease satisfies a range
 * only when its comparator has a prerelease of the same `x.y.z`, as npm
 * reads it. `undefined` for a range it does not read.
 */
export function satisfies(version: string, range: string): boolean | undefined {
	const target = parseVersion(version);
	if (!target) return undefined;
	const text = range.trim();
	if (text === "*" || text === "") return target.pre.length === 0;
	const operator = text.startsWith(">=")
		? ">="
		: text.startsWith("^")
			? "^"
			: "";
	const bound = parseVersion(text.slice(operator.length).trim());
	if (!bound) return undefined;
	if (
		target.pre.length > 0 &&
		!(bound.pre.length > 0 && sameCore(target, bound))
	)
		return false;
	const above = compare(target, bound) >= 0;
	if (operator === ">=") return above;
	if (operator === "^") {
		const [major, minor] = bound.core;
		if (major !== 0) return above && target.core[0] === major;
		if (minor !== 0)
			return above && target.core[0] === 0 && target.core[1] === minor;
		return compare(target, bound) === 0 || (above && sameCore(target, bound));
	}
	return compare(target, bound) === 0;
}

/** The lines of `afora --version`, and the warning when the resolved `@afora/core` is out of range. */
export function versionReport(cwd: string): {
	readonly lines: readonly string[];
	/** Each package and its version, `null` when it is not installed (for `--json`). */
	readonly packages: Readonly<Record<string, string | null>>;
	readonly warning?: string;
} {
	const own = ownManifest();
	// codegen and mcp as `afora` loads them; the core as the project does.
	const self = import.meta.url;
	const from = join(cwd, "package.json");
	const codegen = versionOf("@afora/codegen", self);
	const mcp = versionOf("@afora/mcp", self);
	const core = versionOf("@afora/core", from);
	const range = own.peerDependencies?.["@afora/core"];
	const packages = {
		"@afora/cli": own.version ?? null,
		"@afora/codegen": codegen ?? null,
		"@afora/mcp": mcp ?? null,
		"@afora/core": core ?? null,
	};
	const lines = [
		`@afora/cli ${own.version ?? "unknown"}`,
		`@afora/codegen ${codegen ?? "not installed"}`,
		`@afora/mcp ${mcp ?? "not installed"}`,
		core === undefined
			? "@afora/core not found from the project"
			: `@afora/core ${core} (as the project resolves it)`,
	];
	if (core === undefined) {
		return {
			lines,
			packages,
			warning: `@afora/core is not installed in the project: bun add @afora/core typebox (or npm install @afora/core typebox).`,
		};
	}
	if (range !== undefined && satisfies(core, range) === false) {
		return {
			lines,
			packages,
			warning: `@afora/core ${core} is outside the range @afora/cli ${own.version ?? ""} supports (${range}): install a version in it.`,
		};
	}
	return { lines, packages };
}
