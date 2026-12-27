/**
 * The specs of the project that extend one a formula is written out of
 * (#688): what the formula gave their own resources is not written anywhere,
 * so each is compared before the file changes.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { isInside } from "./boundary";
import { checkSpec } from "./check";
import { diffApi } from "./diff";
import { sameButOrigins } from "./formula-eject";
import { referenceToPath } from "./load";
import { isObject } from "./spec/field";
import type { CodegenOptions, ResolvedSpec, Spec } from "./spec/types";

/** A spec that extends the one that changes. */
interface Extender {
	/** Its path, from the directory of the spec that changes. */
	readonly path: string;
	/** What would not be the same in it; empty when nothing would. */
	readonly changes: readonly string[];
	/** Why it could not be compared. */
	readonly unread?: string;
}

/** The specs found, and where. */
interface Extenders {
	readonly root: string;
	readonly found: readonly Extender[];
	/** Whether the directory has more than was read. */
	readonly partial: boolean;
}

const SPEC = "afora.json";
const SKIPPED = ["node_modules", "dist", "build", "coverage"];
const MOST_DIRECTORIES = 10_000;

/** The repository or the workspace `dir` is in, else the current directory when it holds `dir`, else `dir`. */
async function projectRootOf(dir: string): Promise<string> {
	let workspace: string | undefined;
	for (let at = dir; ; at = dirname(at)) {
		if (existsSync(join(at, ".git"))) return at;
		const manifest = await readFile(join(at, "package.json"), "utf8").catch(
			() => "",
		);
		if (
			workspace === undefined &&
			(manifest.includes('"workspaces"') ||
				existsSync(join(at, "pnpm-workspace.yaml")))
		) {
			workspace = at;
		}
		if (dirname(at) === at) {
			if (workspace !== undefined) return workspace;
			const current = await realpath(process.cwd());
			return isInside(current, dir) ? current : dir;
		}
	}
}

/** The spec files under `root`, one that is a link by its real path; a linked directory is not read. */
async function specsUnder(
	root: string,
): Promise<{ files: string[]; partial: boolean }> {
	const files = new Set<string>();
	const queue = [root];
	let read = 0;
	for (let dir = queue.shift(); dir !== undefined; dir = queue.shift()) {
		read += 1;
		if (read > MOST_DIRECTORIES)
			return { files: [...files].sort(), partial: true };
		const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
		for (const entry of entries) {
			const path = join(dir, entry.name);
			if (entry.name === SPEC && (entry.isFile() || entry.isSymbolicLink())) {
				const real = await realpath(path).catch(() => undefined);
				if (real !== undefined && (await stat(real)).isFile()) files.add(real);
			} else if (
				entry.isDirectory() &&
				!entry.name.startsWith(".") &&
				!SKIPPED.includes(entry.name)
			) {
				queue.push(path);
			}
		}
	}
	return { files: [...files].sort(), partial: false };
}

/** The specs under the project of `file` that extend it, at any depth, compared with `next` in its place. */
export async function extendersOf(
	file: string,
	next: Spec,
	options: CodegenOptions,
): Promise<Extenders> {
	const changed = await realpath(file);
	const root = await projectRootOf(dirname(changed));
	const { files, partial } = await specsUnder(root);

	/** The spec at `path` with what it extends, as they are written, and whether `changed` is among them. */
	const treeOf = async (
		path: string,
		replaced: Spec | undefined,
		trail: readonly string[] = [],
	): Promise<{ resolved: ResolvedSpec; reaches: boolean }> => {
		const real = await realpath(path);
		if (trail.includes(real)) throw new Error("it extends itself");
		const spec =
			real === changed && replaced !== undefined
				? replaced
				: (JSON.parse(await readFile(real, "utf8")) as Spec);
		const extended: Record<string, ResolvedSpec> = {};
		let reaches = real === changed;
		const references =
			isObject(spec) && Array.isArray(spec.extends) ? spec.extends : [];
		for (const reference of references as readonly string[]) {
			const held = await treeOf(referenceToPath(reference, real), replaced, [
				...trail,
				real,
			]);
			extended[reference] = held.resolved;
			reaches ||= held.reaches;
		}
		return { resolved: { spec, extends: extended }, reaches };
	};

	const found: Extender[] = [];
	for (const path of files) {
		if (path === changed) continue;
		const shown = relative(dirname(changed), path);
		const unread = (why: string) =>
			found.push({ path: shown, changes: [], unread: why.replace(/\.$/, "") });
		try {
			const before = await treeOf(path, undefined);
			if (!before.reaches) continue;
			const after = await treeOf(path, next);
			const [old, other] = [before, after].map(({ resolved }) =>
				checkSpec(resolved.spec, resolved.extends, options),
			) as [ReturnType<typeof checkSpec>, ReturnType<typeof checkSpec>];
			const [invalid] = old.issues;
			if (invalid !== undefined) {
				unread(
					`it is not a valid spec, ${invalid.path.join(".")}: ${invalid.message}`,
				);
				continue;
			}
			if (other.issues.length > 0) {
				found.push({
					path: shown,
					changes: other.issues.map(
						({ path: at, message }) => `${at.join(".")}: ${message}`,
					),
				});
				continue;
			}
			if (sameButOrigins(old, other)) {
				found.push({ path: shown, changes: [] });
				continue;
			}
			const { changes } = diffApi(
				{
					value: before.resolved.spec,
					extended: before.resolved.extends ?? {},
				},
				{ value: after.resolved.spec, extended: after.resolved.extends ?? {} },
				options,
			);
			const operations = changes.filter(
				({ subject, effect }) =>
					subject === "operation" && effect !== "neutral",
			);
			found.push({
				path: shown,
				changes:
					operations.length > 0
						? operations.map(
								({ effect, name, detail }) => `${effect} ${name}: ${detail}`,
							)
						: ["what its resources give is not the same"],
			});
		} catch (error) {
			unread(error instanceof Error ? error.message : String(error));
		}
	}
	return { root, found, partial };
}
