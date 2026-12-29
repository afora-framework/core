/**
 * The warning of `check` for a project on a line of `@afora/core` that stops
 * getting fixes (VERSIONING.md, "Supported versions"). It reads what is
 * installed and the dates this package was published with: no network.
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { SpecIssue } from "./spec/types";
import type { VersionLine } from "./versions-data";

const LINK =
	"https://github.com/afora-framework/core/blob/main/VERSIONING.md#supported-versions";

/** The version of the `@afora/core` installed for `directory`, if one is read. */
function installedCore(directory: string): string | undefined {
	for (let at = resolve(directory); ; at = dirname(at)) {
		try {
			const manifest = join(at, "node_modules/@afora/core/package.json");
			const { version } = JSON.parse(readFileSync(manifest, "utf8"));
			return typeof version === "string" ? version : undefined;
		} catch (error) {
			// absent here: a parent may hold it; unreadable: nothing to judge
			const { code } = error as NodeJS.ErrnoException;
			if (code !== "ENOENT" && code !== "ENOTDIR") return undefined;
			if (dirname(at) === at) return undefined;
		}
	}
}

/** One warning or none. `today` is `YYYY-MM-DD`; on the last day, fixes still come. */
export function versionNoticeOf(
	projectDir: string,
	data: readonly VersionLine[],
	today: string,
): SpecIssue[] {
	const version = installedCore(projectDir);
	const line = version && /^(\d+\.\d+)\.\d+/.exec(version)?.[1];
	const ends = data.find((row) => row.line === line)?.ends;
	if (!ends) return [];
	const status = ends < today ? "stopped getting fixes on" : "gets fixes until";
	const message = `@afora/core ${version} is on the ${line} line, which ${status} ${ends}. See ${LINK}`;
	return [{ code: "unsupported_core_version", path: [], message }];
}
