/**
 * `afora dev [afora.json] [--out dir] [--run "<command>" [--trace]]`: watches the spec,
 * the specs it extends and the files that give its catalogs, and on each
 * change loads, validates and generates with `loadSpec`, `checkSpec`,
 * `generate` and `writeGenerated` of `@afora/codegen` (no generation logic
 * of its own). With `--run`, it runs a command and restarts it after a
 * generate that changed a file. `node:fs` `watch` and `node:child_process`
 * are used here, in the command line, never in `@afora/core`.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { type FSWatcher, watch } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	type CodegenOptions,
	checkSpec,
	discoverCatalog,
	type EventPolicyCatalogEntry,
	generate,
	InvalidSpecError,
	loadSpec,
	mergeCatalogs,
	type ProviderCatalogEntry,
	referenceToPath,
	remoteDocumentsOfPin,
	remotePinPath,
	replacedLine,
	type ServiceCatalogEntry,
	type SpecIssue,
	type StageCatalogEntry,
	writeGenerated,
} from "@afora/codegen";
import { symbols, warningLines } from "./ui/screens";
import type { Session } from "./ui/session";
import { safeText } from "./ui/theme";

/** What `dev` takes besides the arguments, for a test. */
export interface DevOptions {
	/** Stops the loop, as Ctrl-C does. */
	readonly signal?: AbortSignal;
	/** Whether SIGINT and SIGTERM of the process stop the loop; `true` by default. */
	readonly handleSignals?: boolean;
	/** How long a burst of changes is gathered into one, in ms; 100 by default. */
	readonly debounceMs?: number;
	/** How long the command gets to stop after SIGTERM, before SIGKILL, in ms; 5000 by default. */
	readonly graceMs?: number;
}

/** What one round of load, validate and generate came to. */
type Outcome = "changed" | "unchanged" | "invalid" | "refused";

/** The catalog flags, by the key of the catalog they give. */
const CATALOG_FLAGS = [
	"providers",
	"stages",
	"policies",
	"services",
	"formulas",
] as const;
type CatalogFlag = (typeof CATALOG_FLAGS)[number];

/** A line of `dev`: what happened, and the path or text it is about. */
type DevEvent =
	| { readonly event: "watching"; readonly files: readonly string[] }
	| { readonly event: "changed"; readonly path: string }
	| {
			readonly event: "wrote" | "removed";
			readonly path: string;
	  }
	| {
			readonly event: "refused";
			readonly path: string;
			readonly reason: string;
	  }
	| { readonly event: "issue"; readonly issue: SpecIssue }
	/** A warning or a note of `checkSpec`: advice, which stops nothing. */
	| { readonly event: "warning"; readonly issue: SpecIssue }
	| { readonly event: "invalid"; readonly problems: number }
	| { readonly event: "unchanged" }
	| { readonly event: "note"; readonly text: string }
	| { readonly event: "started" | "restarted"; readonly command: string }
	| { readonly event: "exited"; readonly code: string }
	| { readonly event: "stopped" };

const inside = (root: string, path: string) => {
	const rel = relative(root, path);
	return (
		rel === "" ||
		(!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
	);
};

/** The real path of `path`, or `path` when it does not exist (yet). */
const real = (path: string) => realpath(path).catch(() => path);

/** How a line of `dev` is printed in the mode of the session. */
function printerOf(s: Session): (event: DevEvent) => void {
	const mode = s.display.mode;
	if (mode === "json") {
		return (event) => s.io.out(`${JSON.stringify(event)}\n`);
	}
	if (mode === "plain") {
		return (event) => {
			const out = (text: string) => s.io.out(`${text}\n`);
			const err = (text: string) => s.io.err(`${text}\n`);
			switch (event.event) {
				case "watching":
					return out(`watching ${event.files.join(", ")}`);
				case "changed":
					return out(`changed ${event.path}`);
				case "wrote":
				case "removed":
					return out(`${event.event} ${event.path}`);
				case "refused":
					return err(`refused ${event.path}: ${event.reason}`);
				case "issue":
					return err(
						`${event.issue.path.join(".") || "(root)"}: [${event.issue.code}] ${event.issue.message}`,
					);
				case "warning":
					return err(
						`warning ${event.issue.path.join(".") || "(root)"}: [${event.issue.code}] ${event.issue.message}`,
					);
				case "invalid":
					return err(
						`invalid (${event.problems} problem${event.problems === 1 ? "" : "s"})`,
					);
				case "unchanged":
					return out("Everything is up to date.");
				case "note":
					return err(event.text);
				case "started":
				case "restarted":
					return out(`${event.event} ${event.command}`);
				case "exited":
					return err(`exited ${event.code}`);
				case "stopped":
					return out("stopped");
			}
		};
	}
	return (event) => {
		const p = s.paint;
		const e = s.errPaint;
		const mark = symbols(p);
		const bad = symbols(e).bad;
		const w = s.m.dev;
		const out = (text: string) => s.io.out(`  ${text}\n`);
		const err = (text: string) => s.io.err(`  ${text}\n`);
		switch (event.event) {
			case "watching":
				return out(
					`${mark.hint} ${p.role("ink", w.watching(event.files.length))} ${p.role("muted", safeText(event.files.join(" · ")))}`,
				);
			case "changed":
				return out(
					`${p.role("teal", "~")} ${p.role("muted", w.changed)} ${p.role("ink", safeText(event.path))}`,
				);
			case "wrote":
				return out(
					`${mark.ok} ${p.role("ink", s.m.status.wrote)} ${p.role("ink", safeText(event.path))}`,
				);
			case "removed":
				return out(
					`${p.role("muted", "−")} ${p.role("muted", s.m.status.removed)} ${p.role("ink", safeText(event.path))}`,
				);
			case "refused":
				return err(
					`${bad} ${e.role("orange", s.m.status.refused)} ${e.role("ink", safeText(event.path))} ${e.role("muted", safeText(event.reason))}`,
				);
			case "issue":
				return err(
					`${bad} ${e.role("amber", event.issue.path.join(".") || "(root)")} ${e.role("muted", `[${event.issue.code}]`)} ${e.role("ink", safeText(event.issue.message))}`,
				);
			case "warning":
				return s.io.err(`${warningLines(e, s.m, [event.issue]).join("\n")}\n`);
			case "invalid":
				return err(`${bad} ${e.role("orange", w.invalid(event.problems))}`);
			case "unchanged":
				return out(`${mark.same} ${p.role("muted", w.upToDate)}`);
			case "note":
				return err(`${e.role("muted", safeText(event.text))}`);
			case "started":
			case "restarted":
				return out(
					`${mark.hint} ${p.role("ink", event.event === "started" ? w.started : w.restarted)} ${p.role("amber", safeText(event.command))}`,
				);
			case "exited":
				return err(`${bad} ${e.role("ink", w.exited(event.code))}`);
			case "stopped":
				return out(`${p.role("muted", w.stopped)}`);
		}
	};
}

/**
 * The root of the workspace `dir` is part of: the nearest directory above
 * it whose package.json has `workspaces` (npm, Yarn, Bun) or that has a
 * pnpm-workspace.yaml; `undefined` when there is none.
 */
async function workspaceRootOf(dir: string): Promise<string | undefined> {
	for (let at = dirname(dir); ; at = dirname(at)) {
		const manifest = await readFile(join(at, "package.json"), "utf8").then(
			(text) => {
				try {
					return JSON.parse(text) as { workspaces?: unknown };
				} catch {
					return undefined;
				}
			},
			() => undefined,
		);
		if (manifest?.workspaces !== undefined) return at;
		const pnpm = await readFile(join(at, "pnpm-workspace.yaml"), "utf8").then(
			() => true,
			() => false,
		);
		if (pnpm) return at;
		if (dirname(at) === at) return undefined;
	}
}

/** The command run by `--run`, in its own process group on POSIX so it is stopped with what it started. */
class Child {
	private process: ChildProcess | undefined;
	private exited: Promise<void> = Promise.resolve();
	private stopping = false;
	/**
	 * The process group of the last command on POSIX, kept after the
	 * command exits: what it started may still be running in it.
	 */
	private group: number | undefined;

	constructor(
		private readonly command: string,
		private readonly cwd: string,
		private readonly graceMs: number,
		private readonly onExit: (code: string) => void,
		private readonly trace: boolean,
	) {}

	get running(): boolean {
		return this.process !== undefined;
	}

	start(): void {
		const child = spawn(this.command, {
			cwd: this.cwd,
			shell: true,
			stdio: "inherit",
			// Read by an application of `@afora/core` that has no `trace`.
			...(this.trace ? { env: { ...process.env, AFORA_DEV_TRACE: "1" } } : {}),
			detached: process.platform !== "win32",
		});
		this.process = child;
		if (child.pid !== undefined && process.platform !== "win32")
			this.group = child.pid;
		this.stopping = false;
		this.exited = new Promise((done) => {
			const end = (code: number | null, signal: NodeJS.Signals | null) => {
				if (this.process === child) this.process = undefined;
				if (!this.stopping)
					this.onExit(signal ? signal : `code ${code ?? "unknown"}`);
				done();
			};
			child.once("exit", end);
			child.once("error", () => end(null, null));
		});
	}

	/** Whether a process of the group of `pid` is still there. */
	private static groupAlive(pid: number): boolean {
		try {
			process.kill(-pid, 0);
			return true;
		} catch {
			return false;
		}
	}

	private signal(pid: number, signal: NodeJS.Signals): void {
		try {
			if (process.platform === "win32") this.process?.kill(signal);
			else process.kill(-pid, signal);
		} catch {
			// Already gone.
		}
	}

	/**
	 * Stops the command: SIGTERM to its process group, then SIGKILL once
	 * the grace period is over, and waits until no process of the group is
	 * left, so nothing it started outlives it.
	 */
	async stop(): Promise<void> {
		const child = this.process;
		const pid = child?.pid ?? this.group;
		if (pid === undefined || (!child && !Child.groupAlive(pid))) {
			await this.exited;
			this.group = undefined;
			return;
		}
		this.stopping = true;
		const exited = () => child === undefined || this.process !== child;
		const gone = () =>
			process.platform === "win32"
				? exited()
				: exited() && !Child.groupAlive(pid);
		this.signal(pid, "SIGTERM");
		const until = Date.now() + this.graceMs;
		while (!gone() && Date.now() < until) await sleep(25);
		if (!gone()) {
			this.signal(pid, "SIGKILL");
			const last = Date.now() + 5000;
			while (!gone() && Date.now() < last) await sleep(25);
		}
		await this.exited;
		this.group = undefined;
	}

	/**
	 * Kills what is left of the command at once, without waiting: for the
	 * `exit` of `afora` itself (an error, or a signal it was not stopped
	 * by), when nothing asynchronous can run any more.
	 */
	killNow(): void {
		if (process.platform === "win32") {
			this.process?.kill("SIGKILL");
			return;
		}
		if (this.group !== undefined && Child.groupAlive(this.group))
			this.signal(this.group, "SIGKILL");
	}
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * Runs `afora dev` with `forward` (`dev [afora.json] [flags]`, as `parse`
 * gives it) in the session `s`. Gives `0` when stopped (Ctrl-C, or
 * `options.signal`), `1` when it cannot start (no spec, a catalog module
 * outside the project), `2` for a command used wrongly.
 */
export async function dev(
	s: Session,
	forward: readonly string[],
	options: DevOptions = {},
): Promise<number> {
	const show = printerOf(s);
	const fail = (text: string, code = 1) => {
		if (s.display.mode === "json")
			s.io.out(
				`${JSON.stringify({ event: "error", error: text, exitCode: code })}\n`,
			);
		else s.io.err(`${text}\n`);
		return code;
	};
	const { values, positionals } = parseArgs({
		args: forward.slice(1),
		options: {
			out: { type: "string" },
			run: { type: "string" },
			trace: { type: "boolean" },
			providers: { type: "string" },
			stages: { type: "string" },
			policies: { type: "string" },
			services: { type: "string" },
			formulas: { type: "string" },
			"no-discover": { type: "boolean" },
		},
		allowPositionals: true,
		strict: true,
	});
	if (values.run !== undefined && values.run.trim() === "")
		return fail("--run takes a command line.", 2);
	if (values.trace && values.run === undefined)
		return fail("--trace prints the requests of the command of --run.", 2);

	const cwd = s.io.cwd;
	const specFile = resolve(cwd, positionals[0] ?? "afora.json");
	const root = dirname(specFile);
	const realRoot = await real(root);
	const shown = (path: string) => relative(cwd, path) || basename(path);
	try {
		await readFile(specFile, "utf8");
	} catch {
		return fail(`Cannot read ${shown(specFile)}: give the spec to watch.`);
	}
	const modules: Partial<Record<CatalogFlag, string>> = {};
	for (const key of CATALOG_FLAGS) {
		const given = values[key];
		if (given === undefined) continue;
		const path = resolve(cwd, given);
		if (!inside(realRoot, await real(path)) || !inside(root, path))
			return fail(
				`--${key} ${given} is outside the project (${shown(root) || "."}): afora dev reads and watches only files under it.`,
			);
		modules[key] = path;
	}

	// The catalog modules, imported again when they change.
	const loaded = new Map<string, readonly unknown[]>();
	let generation = 0;
	const catalogOf = async (key: CatalogFlag, path: string) => {
		let entries = loaded.get(path);
		if (!entries) {
			generation += 1;
			const module = (await import(
				`${pathToFileURL(path).href}?afora-dev=${generation}`
			)) as Record<string, unknown>;
			const value = module[key] ?? module.default;
			if (!Array.isArray(value))
				throw new Error(
					`${shown(path)} must export \`${key}\` (or a default export): an array of { name, module, export }.`,
				);
			entries = value;
			loaded.set(path, entries);
		}
		return entries;
	};

	// The workspace the project is part of, if any: a package an `extends`
	// names may be installed (hoisted) or linked there, above the project.
	const workspace = await workspaceRootOf(root);
	const realWorkspace = workspace && (await real(workspace));

	/**
	 * Whether `afora dev` reads and watches `target`, reached from `file` by
	 * `ref`: inside the project; or, when the project is in a workspace, inside
	 * the workspace when `ref` names a package (or `file` came from one), so a
	 * package hoisted to the `node_modules` of the workspace, or one of its
	 * packages linked there, is followed, and a relative path out of the
	 * project is not.
	 */
	const readable = async (
		target: string,
		ref: string,
		fromPackage: boolean,
	): Promise<boolean> => {
		const realTarget = await real(target);
		if (inside(root, target) && inside(realRoot, realTarget)) return true;
		if (!realWorkspace) return false;
		const named = !ref.startsWith(".") && !isAbsolute(ref);
		return (named || fromPackage) && inside(realWorkspace, realTarget);
	};

	/** The specs `file` extends, at any depth, by path; refused when one is outside the project. */
	const extendedFiles = async (
		file: string,
		seen: Set<string>,
		fromPackage = false,
	): Promise<{ files: string[]; refused?: { ref: string; file: string } }> => {
		const files: string[] = [];
		let spec: unknown;
		try {
			spec = JSON.parse(await readFile(file, "utf8"));
		} catch {
			return { files };
		}
		const refs = (spec as { extends?: unknown })?.extends;
		if (!Array.isArray(refs)) return { files };
		for (const ref of refs) {
			if (typeof ref !== "string") continue;
			let target: string;
			try {
				target = referenceToPath(ref, file);
			} catch {
				continue;
			}
			if (!(await readable(target, ref, fromPackage)))
				return { files, refused: { ref, file } };
			if (seen.has(target)) continue;
			seen.add(target);
			files.push(target);
			const named = !ref.startsWith(".") && !isAbsolute(ref);
			const deeper = await extendedFiles(
				target,
				seen,
				fromPackage || (named && !inside(realRoot, await real(target))),
			);
			files.push(...deeper.files);
			if (deeper.refused) return { files, refused: deeper.refused };
		}
		return { files };
	};

	/** The files the loop watches: the spec, what it extends, the catalog modules, package.json and the remote pin. */
	let watched = new Set<string>([specFile]);

	/** The warnings and notes told last: told again only when they change. */
	let told = "[]";

	/** One round: load, validate, generate. */
	const round = async (): Promise<Outcome> => {
		const outer = await extendedFiles(specFile, new Set([specFile]));
		watched = new Set([
			specFile,
			...outer.files,
			...Object.values(modules),
			join(root, "package.json"),
		]);
		if (outer.refused) {
			show({
				event: "refused",
				path: `extends ${outer.refused.ref}`,
				reason: `in ${shown(outer.refused.file)}: it resolves outside the project directory, which afora dev does not read or watch`,
			});
			return "refused";
		}
		const invalid = (issues: readonly SpecIssue[]): Outcome => {
			for (const issue of issues) show({ event: "issue", issue });
			show({ event: "invalid", problems: issues.length });
			return "invalid";
		};
		let catalogs: CodegenOptions;
		const catalogIssues: SpecIssue[] = [];
		try {
			const given: Record<string, readonly unknown[]> = {};
			for (const key of CATALOG_FLAGS) {
				const path = modules[key];
				if (path) given[key] = await catalogOf(key, path);
			}
			const typed = given as {
				providers?: readonly ProviderCatalogEntry[];
				stages?: readonly StageCatalogEntry[];
				policies?: readonly EventPolicyCatalogEntry[];
				services?: readonly ServiceCatalogEntry[];
				formulas?: CodegenOptions["formulas"];
			};
			if (values["no-discover"]) catalogs = typed;
			else {
				const discovered = await discoverCatalog(root);
				const merged = mergeCatalogs(discovered, typed);
				for (const entry of merged.replaced)
					show({ event: "note", text: replacedLine(entry) });
				catalogIssues.push(...discovered.issues);
				catalogs = merged.options;
			}
		} catch (error) {
			return invalid([
				{
					path: [],
					code: "catalog_failed",
					message: error instanceof Error ? error.message : String(error),
				},
			]);
		}
		let loadedSpec: Awaited<ReturnType<typeof loadSpec>>;
		try {
			loadedSpec = await loadSpec(specFile, catalogs);
		} catch (error) {
			return invalid([
				{
					path: [],
					code: "load_failed",
					message: error instanceof Error ? error.message : String(error),
				},
			]);
		}
		const { spec, extended, ...checked } = checkSpec(
			loadedSpec.spec,
			loadedSpec.extended,
			catalogs,
		);
		const advice = [...checked.warnings, ...checked.notes];
		if (JSON.stringify(advice) !== told) {
			told = JSON.stringify(advice);
			for (const issue of advice) show({ event: "warning", issue });
		}
		const issues = [...catalogIssues, ...checked.issues];
		if (issues.length > 0) return invalid(issues);
		// The remotes come from their pin, never from the network: `afora generate` reads and pins them.
		const remotes = (spec as { remotes?: Record<string, never> }).remotes ?? {};
		let generateOptions: CodegenOptions = catalogs;
		if (Object.keys(remotes).length > 0) {
			const pin = remotePinPath(specFile);
			watched.add(pin);
			const text = await readFile(pin, "utf8").catch(() => undefined);
			const read = remoteDocumentsOfPin(remotes, text, shown(pin), "afora");
			if (read.issues.length > 0) return invalid(read.issues);
			generateOptions = { ...catalogs, remotes: read.documents };
		}
		let files: ReturnType<typeof generate>;
		try {
			files = generate(
				values.out ? { ...spec, output: { dir: values.out } } : spec,
				extended,
				generateOptions,
			);
		} catch (error) {
			if (error instanceof InvalidSpecError) return invalid(error.issues);
			throw error;
		}
		const result = await writeGenerated(root, files);
		if (result.refused.length > 0) {
			for (const item of result.refused)
				show({ event: "refused", path: item.path, reason: item.reason });
			return "refused";
		}
		for (const path of result.written) show({ event: "wrote", path });
		for (const path of result.removed) show({ event: "removed", path });
		if (result.written.length === 0 && result.removed.length === 0) {
			show({ event: "unchanged" });
			return "unchanged";
		}
		return "changed";
	};

	// The watchers: one per directory of a watched file, so a file an editor
	// replaces (a temporary file renamed over it) is still seen.
	const watchers = new Map<string, FSWatcher>();
	const pending = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | undefined;
	let busy: Promise<void> = Promise.resolve();
	let stopped = false;
	const debounceMs = options.debounceMs ?? 100;

	const child =
		values.run === undefined
			? undefined
			: new Child(
					values.run,
					cwd,
					options.graceMs ?? 5000,
					(code) => show({ event: "exited", code }),
					values.trace === true,
				);

	const sync = () => {
		const dirs = new Set([...watched].map((file) => dirname(file)));
		for (const [dir, watcher] of watchers) {
			if (dirs.has(dir)) continue;
			watcher.close();
			watchers.delete(dir);
		}
		for (const dir of dirs) {
			if (watchers.has(dir)) continue;
			try {
				const watcher = watch(dir, (_event, name) => {
					const changed =
						name === null || name === undefined
							? [...watched].filter((file) => dirname(file) === dir)
							: [join(dir, name.toString())].filter((file) =>
									watched.has(file),
								);
					if (changed.length === 0 || stopped) return;
					for (const file of changed) pending.add(file);
					if (timer) clearTimeout(timer);
					timer = setTimeout(fire, debounceMs);
				});
				watcher.on("error", () => {
					watcher.close();
					watchers.delete(dir);
				});
				watchers.set(dir, watcher);
			} catch {
				// A directory that does not exist yet is watched once it does.
			}
		}
	};

	const cycle = async (changed: readonly string[]) => {
		for (const file of changed) {
			show({ event: "changed", path: shown(file) });
			if (Object.values(modules).includes(file)) loaded.delete(file);
		}
		let outcome: Outcome;
		try {
			outcome = await round();
		} catch (error) {
			show({
				event: "note",
				text: error instanceof Error ? error.message : String(error),
			});
			outcome = "invalid";
		}
		sync();
		if (stopped || !child || outcome !== "changed") return;
		await child.stop();
		if (stopped) return;
		child.start();
		show({ event: "restarted", command: values.run as string });
	};

	const fire = () => {
		timer = undefined;
		const changed = [...pending];
		pending.clear();
		busy = busy.then(() => cycle(changed));
	};

	// The first round, then the command, then the changes.
	await round().catch((error) =>
		show({
			event: "note",
			text: error instanceof Error ? error.message : String(error),
		}),
	);
	sync();
	show({ event: "watching", files: [...watched].map(shown) });
	// The last resort: whatever ends afora (an error that escapes, a signal
	// it does not handle) kills the command and what it started.
	const killNow = () => child?.killNow();
	if (child) {
		process.on("exit", killNow);
		child.start();
		show({ event: "started", command: values.run as string });
	}

	let wake = () => {};
	const until = new Promise<void>((done) => {
		wake = done;
	});
	const stop = () => {
		if (stopped) return;
		stopped = true;
		wake();
	};
	options.signal?.addEventListener("abort", stop, { once: true });
	if (options.signal?.aborted) stop();
	const handle = options.handleSignals !== false;
	// SIGHUP too: a closed terminal does not reach the command, which runs
	// in a session of its own, so afora stops it before it ends.
	const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
	if (handle) for (const name of SIGNALS) process.on(name, stop);
	await until;
	if (timer) clearTimeout(timer);
	for (const watcher of watchers.values()) watcher.close();
	watchers.clear();
	await busy;
	await child?.stop();
	// Removed only now: a second Ctrl-C while the command stops does not
	// end afora before it, which would leave the command behind.
	if (handle) for (const name of SIGNALS) process.off(name, stop);
	if (child) process.off("exit", killNow);
	show({ event: "stopped" });
	return 0;
}
