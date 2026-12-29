/**
 * Checks that the people who must be able to publish each package are its npm
 * owners (GOVERNANCE.md, Continuity). It reads the public registry, with no
 * token, and prints npm user names only.
 *
 * A prerelease gets one warning; a stable version is refused. It counts the
 * owners of a package on npm only: access through a team of an organization is
 * not in the public document of a package, and neither is who may approve the
 * `npm` environment of GitHub.
 *
 * Run: `bun scripts/publishers.ts <version>`, or `--list` for the names.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The npm user names that every package lists: one per person, at least two
 * people. The handle of GitHub may differ from the name on npm.
 */
const PUBLISHERS: readonly string[] = ["hoyasumii"];

const ATTEMPTS = 3;
const AT_A_TIME = 5;
const TIMEOUT_MS = 10_000;

export type PublishersOptions = {
	publishers?: readonly string[];
	packages?: readonly string[];
	fetch?: (url: string, init?: RequestInit) => Promise<Response>;
	sleep?: (ms: number) => Promise<unknown>;
};

type Reading =
	| { name: string; owners: string[] }
	| { name: string; why: string };

/** The names of the packages a release publishes. */
export function packagesOf(root: string): string[] {
	const dirs = readdirSync(join(root, "packages"), { withFileTypes: true })
		.filter((entry) => entry.isDirectory())
		.map((entry) => `packages/${entry.name}`);
	return [".", ...dirs.sort()].flatMap((dir) => {
		let manifest: string;
		try {
			manifest = readFileSync(join(root, dir, "package.json"), "utf8");
		} catch {
			return [];
		}
		const { name, private: hidden } = JSON.parse(manifest);
		return hidden ? [] : [name as string];
	});
}

async function ownersOf(
	name: string,
	{ fetch: get = fetch, sleep = Bun.sleep }: PublishersOptions,
): Promise<Reading> {
	let why = "";
	for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
		if (attempt > 1) await sleep(1000 * 2 ** (attempt - 2));
		try {
			const response = await get(`https://registry.npmjs.org/${name}`, {
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
			if (!response.ok) {
				why = String(response.status);
				// not on npm: asking again does not change it
				if (response.status === 404) break;
				continue;
			}
			const body: unknown = await response.json().catch(() => undefined);
			if (body === undefined) why = "unreadable body";
			else if (
				typeof body !== "object" ||
				body === null ||
				!("maintainers" in body) ||
				!Array.isArray(body.maintainers)
			)
				why = "no maintainers";
			else {
				const owners = body.maintainers.map((owner) => String(owner?.name));
				return { name, owners };
			}
		} catch (error) {
			why = error instanceof Error ? error.message : String(error);
		}
	}
	return { name, why };
}

export async function checkPublishers(
	version: string,
	options: PublishersOptions = {},
): Promise<{ exitCode: number; lines: string[] }> {
	const publishers = [...new Set(options.publishers ?? PUBLISHERS)];
	const packages =
		options.packages ?? packagesOf(join(import.meta.dirname, ".."));
	const readings: Reading[] = [];
	for (let at = 0; at < packages.length; at += AT_A_TIME) {
		const some = packages.slice(at, at + AT_A_TIME);
		readings.push(
			...(await Promise.all(some.map((name) => ownersOf(name, options)))),
		);
	}

	const problems: string[] = [];
	if (publishers.length < 2) {
		problems.push("a second npm owner is not named in scripts/publishers.ts");
	}
	for (const reading of readings) {
		if ("why" in reading) {
			problems.push(`Could not read \`${reading.name}\`: ${reading.why}`);
			continue;
		}
		const absent = publishers.filter((user) => !reading.owners.includes(user));
		if (absent.length) {
			problems.push(`\`${reading.name}\` does not list ${absent.join(", ")}`);
		}
	}

	if (!problems.length) {
		return {
			exitCode: 0,
			lines: [
				`${readings.length} packages list ${publishers.join(", ")} as npm owners.`,
			],
		};
	}
	const unread = readings.flatMap((reading) =>
		"why" in reading ? [reading.why] : [],
	);
	if (unread.includes("404")) {
		problems.push(
			"404 is a package that is not on npm yet: see scripts/release-setup.sh",
		);
	}
	if (unread.some((why) => why !== "404")) {
		problems.push("if npm did not answer, run the workflow again");
	}
	// One annotation, since GitHub shows ten of a kind per step. %0A is its newline.
	const prerelease = /-(alpha|beta|rc)(\.|$)/.test(version);
	const level = prerelease ? "warning" : "error";
	const head = prerelease
		? "Publishers of the packages (a stable version would be refused)"
		: `Publishers of the packages: ${version} is not published`;
	return {
		exitCode: prerelease ? 0 : 1,
		lines: [`::${level}::${[head, ...problems].join("%0A")}`],
	};
}

if (import.meta.main) {
	const [argument] = process.argv.slice(2);
	if (argument === "--list") console.log(PUBLISHERS.join("\n"));
	else if (!argument) {
		console.error("usage: bun scripts/publishers.ts <version> | --list");
		process.exit(1);
	} else {
		const { exitCode, lines } = await checkPublishers(argument);
		console.log(lines.join("\n"));
		process.exitCode = exitCode;
	}
}
