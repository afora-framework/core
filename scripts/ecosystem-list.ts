/**
 * ecosystem.json: the packages whose tests run against the next core
 * (.github/workflows/ecosystem.yml). The list is read by the runner and by the
 * report, so this file uses built-ins only. It checks the shape; that a
 * repository is public, licensed and tests without secrets is reviewed by a
 * person on the pull request.
 */
import { readFileSync } from "node:fs";
import { parseVersion } from "./release-channel.ts";

export interface EcosystemEntry {
	/** The npm package name, unique in the list. */
	readonly name: string;
	/** `https://github.com/<owner>/<repository>`. */
	readonly repository: string;
	/** A full commit, or `refs/tags/<tag>`. */
	readonly ref: string;
	/** One line, run by `sh -c` in a container without network. */
	readonly test: string;
	/** The folder of the package, when it is not the repository's root. */
	readonly directory?: string;
	/** `@afora/*` packages it needs and does not declare. */
	readonly uses?: readonly string[];
	/** The published version of the control run; npm `latest` when absent. */
	readonly control?: string;
}

const PACKAGE_NAME = /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const REPOSITORY = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)$/;
const REF = /^([0-9a-f]{40}|refs\/tags\/[\w.+-]+)$/;
const AFORA_NAME = /^@afora\/[a-z0-9][a-z0-9._-]*$/;

const text = (value: unknown, pattern: RegExp): value is string =>
	typeof value === "string" && pattern.test(value);

/** A name of npm: no space, no backtick, and `@` only for a scope. */
export const isPackageName = (value: unknown): value is string =>
	text(value, PACKAGE_NAME) && value.length <= 214;

const RULES: Record<keyof EcosystemEntry, (value: unknown) => boolean> = {
	name: isPackageName,
	repository: (value) => {
		if (typeof value !== "string") return false;
		const [, owner, name] = REPOSITORY.exec(value) ?? [];
		return [owner, name].every(
			(part) =>
				part !== undefined &&
				part !== "." &&
				part !== ".." &&
				!part.endsWith(".git"),
		);
	},
	ref: (value) => text(value, REF),
	test: (value) =>
		typeof value === "string" &&
		value.trim() !== "" &&
		!/[\0\r\n\u2028\u2029]/.test(value),
	directory: (value) =>
		typeof value === "string" &&
		value !== "" &&
		!value.startsWith("/") &&
		!value.includes("\\") &&
		!value.split("/").includes(".."),
	uses: (value) =>
		Array.isArray(value) && value.every((name) => text(name, AFORA_NAME)),
	control: (value) =>
		typeof value === "string" && parseVersion(value) !== undefined,
};

const OPTIONAL = new Set(["directory", "uses", "control"]);

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The entries of the list's text; throws naming the entry and the key. */
export function parseEcosystem(source: string): EcosystemEntry[] {
	const list: unknown = JSON.parse(source);
	if (!isObject(list) || !Array.isArray(list.packages))
		throw new Error('ecosystem.json: expected { "packages": [...] }');
	const extra = Object.keys(list).find((key) => key !== "packages");
	if (extra !== undefined)
		throw new Error(`ecosystem.json: unknown key ${JSON.stringify(extra)}`);

	const names = new Set<unknown>();
	return list.packages.map((entry: unknown, index) => {
		if (!isObject(entry))
			throw new Error(`ecosystem.json: entry ${index} is not an object`);
		const label = RULES.name(entry.name) ? entry.name : `entry ${index}`;
		const fail = (key: string, what: string): never => {
			throw new Error(`ecosystem.json: ${label}: ${what} ${key}`);
		};
		for (const key of Object.keys(entry))
			if (!Object.hasOwn(RULES, key)) fail(JSON.stringify(key), "unknown key");
		for (const [key, valid] of Object.entries(RULES)) {
			if (entry[key] === undefined && OPTIONAL.has(key)) continue;
			if (!valid(entry[key])) fail(key, "invalid");
		}
		if (names.has(entry.name)) fail("name", "repeated");
		names.add(entry.name);
		return entry as unknown as EcosystemEntry;
	});
}

export function readEcosystem(path = "ecosystem.json"): EcosystemEntry[] {
	return parseEcosystem(readFileSync(path, "utf8"));
}
