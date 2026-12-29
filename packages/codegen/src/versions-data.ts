/** Written by scripts/gen-versions.ts from CHANGELOG.md: do not edit. */

export type VersionLine = {
	line: string;
	latest: string;
	/** The day its fixes stop (`YYYY-MM-DD`), `null` while none is set. */
	ends: string | null;
};

export const VERSION_LINES: readonly VersionLine[] = [
	{ line: "27.0", latest: "27.0.0", ends: null },
	{ line: "0.0", latest: "0.0.13", ends: "2026-12-01" },
];
