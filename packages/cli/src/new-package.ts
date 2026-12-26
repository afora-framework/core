/**
 * `afora new package <name> --kind provider|sink|service|property|formula`: writes a
 * package for afora that builds with `tsc`, passes the contract test of its
 * kind with `bun test`, and is found by `afora check` through the `"afora"`
 * field of its package.json. It never runs an install, `git` or anything
 * on the network: it prints the commands to run next.
 */
import { relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	checkPackageTarget,
	namesOf,
	PACKAGE_KINDS,
	type PackageKind,
	packageFiles,
	packageNameProblem,
	ScaffoldRefusal,
	writePackage,
} from "./scaffold";
import { nextSteps, select, steps } from "./ui/index";
import { indent, symbols } from "./ui/screens";
import { print, type Session } from "./ui/session";
import { safeText } from "./ui/theme";
import { ownManifest } from "./version";

/** What `newPackage` takes besides the arguments, for a test. */
export interface NewPackageOptions {
	/** Where the templates are; templates/ of the package by default. */
	readonly templatesDir?: string;
	/** The version of afora the package is written against; that of `@afora/cli` by default. */
	readonly version?: string;
}

/** The commands to run in the new package, in order. */
const nextOf = (dir: string) => [
	...(dir === "." ? [] : [`cd ${dir}`]),
	"bun install   (or: npm install)",
	"bun test",
	"bun run build",
];

/**
 * Runs `afora new package` with `forward` (`new package <name> [flags]`, as
 * `parse` gives it) in the session `s`; gives the exit code: `0` written,
 * `1` refused (an invalid name, a target outside the current directory or
 * not empty: nothing is written), `2` used wrongly.
 */
export async function newPackage(
	s: Session,
	forward: readonly string[],
	options: NewPackageOptions = {},
): Promise<number> {
	const mode = s.display.mode;
	const { values, positionals } = parseArgs({
		args: forward.slice(2),
		options: {
			kind: { type: "string" },
			dir: { type: "string" },
			license: { type: "boolean" },
		},
		allowPositionals: true,
		strict: true,
	});
	const name = positionals[0] as string;
	const result = (
		code: number,
		fields: Record<string, unknown>,
		lines: () => void,
	): number => {
		if (mode === "json") {
			s.io.out(
				`${JSON.stringify({ command: "new", ok: code === 0, exitCode: code, ...fields }, null, 2)}\n`,
			);
		} else lines();
		return code;
	};
	const refuse = (message: string, code = 1) =>
		result(code, { error: message }, () => {
			if (mode === "plain") s.io.err(`${message}\n`);
			else
				print(
					s,
					[
						`${symbols(s.errPaint).bad} ${s.errPaint.role("ink", safeText(message))}`,
					],
					"err",
				);
		});

	const problem = packageNameProblem(name);
	if (problem !== undefined)
		return refuse(
			`"${safeText(name)}" is not a valid npm name: ${problem}. Nothing was written.`,
		);
	let kind = values.kind as PackageKind | undefined;
	if (kind !== undefined && !PACKAGE_KINDS.includes(kind))
		return refuse(
			`--kind takes ${PACKAGE_KINDS.join(", ")}, not "${safeText(kind)}".`,
			2,
		);
	if (kind === undefined && mode !== "rich")
		return refuse(
			`new package needs --kind ${PACKAGE_KINDS.join("|")}: there is no terminal to ask in.`,
			2,
		);

	const dirFlag = values.dir ?? (name.split("/").at(-1) as string);
	const target = resolve(s.io.cwd, dirFlag);
	const shown = relative(s.io.cwd, target) || ".";
	let exists: boolean;
	try {
		exists = await checkPackageTarget(s.io.cwd, target, shown);
	} catch (error) {
		if (error instanceof ScaffoldRefusal) return refuse(error.message);
		throw error;
	}

	if (kind === undefined) {
		print(s, [""]);
		kind = (await select(
			s,
			s.m.newPackage.whichKind,
			PACKAGE_KINDS.map((value) => ({
				value,
				label: value,
				hint: s.m.newPackage.kinds[value],
			})),
		)) as PackageKind | undefined;
		print(s, [""]);
		if (kind === undefined) {
			print(s, [`  ${s.errPaint.role("muted", s.m.cancelled)}`, ""], "err");
			return 2;
		}
		// The select may have waited a while: the target is checked again.
		try {
			exists = await checkPackageTarget(s.io.cwd, target, shown);
		} catch (error) {
			if (error instanceof ScaffoldRefusal) return refuse(error.message);
			throw error;
		}
	}
	const chosen: PackageKind = kind;

	let files: { readonly path: string; readonly text: string }[];
	try {
		const names = namesOf(name, chosen);
		files = await packageFiles(chosen, names, {
			version: options.version ?? ownManifest().version ?? "27.1.0",
			license: values.license === true,
			...(options.templatesDir ? { templatesDir: options.templatesDir } : {}),
		});
	} catch (error) {
		if (error instanceof ScaffoldRefusal) return refuse(error.message);
		throw error;
	}
	try {
		await steps(s, [
			{
				label: s.m.newPackage.write(chosen),
				run: () => writePackage(target, files, exists),
			},
		]);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return refuse(
			`Could not write ${shown}: ${safeText(reason)}. Nothing was written.`,
		);
	}
	const paths = files.map((file) =>
		shown === "." ? file.path : `${shown}/${file.path}`,
	);
	const next = nextOf(shown);
	return result(
		0,
		{ name, kind: chosen, dir: shown, files: paths, next },
		() => {
			if (mode === "plain") {
				s.io.out(
					`${[
						...paths.map((path) => `wrote ${path}`),
						`Created ${name} (${chosen}) in ${shown}: ${files.length} files.`,
						"Next:",
						...next.map((line) => `  ${line}`),
					].join("\n")}\n`,
				);
				return;
			}
			const mark = symbols(s.paint);
			print(s, [
				"",
				...indent(
					paths.map(
						(path) =>
							`${mark.ok} ${s.paint.role("ink", s.m.status.wrote)} ${s.paint.role("ink", safeText(path))}`,
					),
				),
				"",
				`  ${s.paint.role("ink", safeText(s.m.newPackage.created(name, shown, files.length)))}`,
				"",
			]);
			nextSteps(s, next);
			print(s, [""]);
		},
	);
}
