/**
 * `afora rag index [afora.json | <file.ts>#App]`: keeps `.afora/rag/index.json`
 * in step with the project, with `planIndex` and `applyIndex` of `@afora/rag`
 * (no indexing logic of its own). `@afora/rag` is an optional peer, loaded
 * when the command runs. The application of `<file>#App` is described in a
 * process of its own, so that each run reads the files as they are.
 */
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import {
	link,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
	checkSpec,
	discoverCatalog,
	loadSpec,
	mergeCatalogs,
} from "@afora/codegen";
import type {
	Chunk,
	Embedder,
	IndexFiles,
	VectorStore,
} from "@afora/rag/experimental";
import type { Session } from "./ui/session";
import { safeText } from "./ui/theme";

/** What `rag index` takes besides the arguments, for a test. */
export interface RagOptions {
	/** Stops `--watch`, as Ctrl-C does. */
	readonly signal?: AbortSignal;
	/** Whether SIGINT and SIGTERM of the process stop `--watch`; `true` by default. */
	readonly handleSignals?: boolean;
	/** How long a burst of changes is gathered into one, in ms; 100 by default. */
	readonly debounceMs?: number;
	/** How often the lock of a run is renewed, in ms; 60000 by default. */
	readonly heartbeatMs?: number;
	/** `watch` of `node:fs`, in place of it. */
	readonly watch?: (
		root: string,
		listener: (event: string, name: string | null) => void,
	) => {
		on(event: "error", listener: (error: Error) => void): unknown;
		close(): void;
	};
}

// held in variables, so that the build of this package does not need them
const RAG: string = "@afora/rag/experimental";
const CHUNKS: string = "@afora/codegen/chunks";

type Rag = typeof import("@afora/rag/experimental");

const INDEX = join(".afora", "rag", "index.json");

/** The files of an index, on disk. */
export const nodeFiles: IndexFiles = {
	read: async (path) => {
		try {
			return await readFile(path, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
			throw error;
		}
	},
	write: async (path, text) => {
		await mkdir(dirname(path), { recursive: true });
		await writeFile(path, text);
	},
	rename: (from, to) => rename(from, to),
	create: async (path, text) => {
		await mkdir(dirname(path), { recursive: true });
		// filled apart and then linked: it is never there empty
		const filled = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
		await writeFile(filled, text);
		try {
			await link(filled, path);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw error;
		} finally {
			await rm(filled, { force: true });
		}
	},
	remove: (path) => rm(path, { force: true }),
	alive: (pid) => {
		try {
			process.kill(pid, 0);
			return true;
		} catch (error) {
			return (error as NodeJS.ErrnoException).code === "EPERM";
		}
	},
};

/** Throws when `.afora` or a file of the index is a link out of the project. */
async function insideProject(root: string): Promise<void> {
	const real = await realpath(root);
	for (const part of [".afora", join(".afora", "rag"), INDEX]) {
		const path = join(root, part);
		const linked = await lstat(path).then(
			(found) => found.isSymbolicLink(),
			() => false,
		);
		if (!linked) continue;
		// a link to nothing cannot be shown to stay inside
		const target = await realpath(path).catch(() => "");
		if (!target.startsWith(`${real}${sep}`)) {
			throw new Error(
				`${part} is a link to a place outside the project: afora rag index does not follow it.`,
			);
		}
	}
}

/** Removes what a killed run left beside the index. Called under the lock. */
async function removeLeftovers(dir: string): Promise<void> {
	for (const name of await readdir(dir).catch(() => [])) {
		const written = /^index\.json\.\d+\.tmp$/.test(name);
		const lock = /^index\.json\.lock\.(\d+)\./.exec(name);
		// only the holder writes the index; another's lock file may be in use
		if (written || (lock && !nodeFiles.alive(Number(lock[1])))) {
			await rm(join(dir, name), { force: true });
		}
	}
}

/** Prints what an application describes of itself, to the file it is told. */
const DESCRIBE = `(async () => {
	const { pathToFileURL } = await import("node:url");
	const { writeFileSync } = await import("node:fs");
	const module = await import(pathToFileURL(process.env.AFORA_APP_FILE).href);
	const app = module[process.env.AFORA_APP_NAME];
	if (typeof app?.describe !== "function") {
		throw new Error("no application is exported as " + process.env.AFORA_APP_NAME);
	}
	writeFileSync(process.env.AFORA_APP_OUT, JSON.stringify(app.describe()));
	process.exit(0);
})().catch((error) => {
	process.stderr.write(String(error?.message ?? error));
	process.exit(1);
});`;

async function describeApp(
	cwd: string,
	file: string,
	name: string,
): Promise<object> {
	const dir = await mkdtemp(join(tmpdir(), "afora-rag-"));
	const out = join(dir, "describe.json");
	try {
		await new Promise<void>((done, fail) => {
			const child = spawn(process.execPath, ["-e", DESCRIBE], {
				cwd,
				env: {
					...process.env,
					AFORA_APP_FILE: resolve(cwd, file),
					AFORA_APP_NAME: name,
					AFORA_APP_OUT: out,
				},
				stdio: ["ignore", "ignore", "pipe"],
			});
			let told = "";
			child.stderr.on("data", (chunk) => {
				told = `${told}${chunk}`.slice(-2000);
			});
			child.on("error", fail);
			child.on("close", (code) =>
				code === 0
					? done()
					: fail(new Error(`Cannot read the application ${file}: ${told}`)),
			);
		});
		return JSON.parse(await readFile(out, "utf8")) as object;
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

/** The chunks of the project: of its spec, or of the application of `<file>#App`. */
async function chunksOfProject(
	cwd: string,
	source: string,
	rag: Rag,
): Promise<Chunk[]> {
	const at = source.lastIndexOf("#");
	if (at !== -1) {
		return rag.chunksOf(
			await describeApp(cwd, source.slice(0, at), source.slice(at + 1)),
		);
	}
	const file = resolve(cwd, source);
	const discovered = await discoverCatalog(dirname(file));
	const { options } = mergeCatalogs(discovered, {});
	const loaded = await loadSpec(file, options);
	const { issues } = checkSpec(loaded.spec, loaded.extended, options);
	if (issues.length > 0) {
		// an index of a spec read in part would drop what it has of the rest
		const told = issues
			.slice(0, 5)
			.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
		throw new Error(
			`${source} does not validate (${issues.length} issue${issues.length === 1 ? "" : "s"}; see afora check):\n${told.join("\n")}`,
		);
	}
	const { chunksOfSpec } = (await import(
		CHUNKS
	)) as typeof import("@afora/codegen/chunks");
	return chunksOfSpec(loaded.spec, loaded.extended, options);
}

/** What the module of `--embedder` or `--vector-store` gives. */
async function moduleValue(
	cwd: string,
	flag: string,
	path: string,
	named: string,
	method: string,
): Promise<unknown> {
	const module = (await import(
		pathToFileURL(resolve(cwd, path)).href
	)) as Record<string, unknown>;
	let value = module.default ?? module[named];
	if (typeof value === "function") value = await value();
	if (typeof (value as Record<string, unknown>)?.[method] !== "function") {
		throw new Error(
			`--${flag} ${path} must export, by default or as \`${named}\`, an object with \`${method}\` or a function that gives one.`,
		);
	}
	return value;
}

const count = (number: number): string =>
	`${number} chunk${number === 1 ? "" : "s"}`;

const REASONS: Readonly<Record<string, string>> = {
	embedder:
		"The embedder or its dimensions changed: every chunk is embedded again.",
	forced: "--force: every chunk is embedded again.",
};

interface Settings {
	readonly source: string;
	readonly embedder?: Embedder;
	readonly store?: VectorStore;
	readonly dryRun: boolean;
	readonly force: boolean;
}

/** One run over the project, and what it tells. */
async function indexOnce(
	s: Session,
	rag: Rag,
	{ source, embedder, store, dryRun, force }: Settings,
	last: { chunks?: string },
	heartbeatMs: number,
): Promise<void> {
	const { cwd } = s.io;
	const chunks = await chunksOfProject(cwd, source, rag);
	// a watch wakes for files that say nothing new, such as those a store writes
	const seen = JSON.stringify(chunks);
	if (last.chunks === seen) return;
	const root = source.includes("#") ? cwd : dirname(resolve(cwd, source));
	const path = join(root, INDEX);
	await insideProject(root);
	const file = rag.indexFileOf(nodeFiles, { path, pid: process.pid });
	const lock = dryRun ? undefined : await file.lock();
	// renewed while a batch is long; a lock taken over is told at the next save
	const beat =
		lock && setInterval(() => lock.refresh().catch(() => {}), heartbeatMs);
	try {
		if (lock) await removeLeftovers(dirname(path));
		// forced, a broken index is rebuilt, and a whole one still says which
		// ids in a store are its own
		let index = force
			? await file.read().catch(() => undefined)
			: await file.read();
		if (!embedder && index?.embedder && !force) {
			throw new Error(
				`The index has vectors of the embedder "${index.embedder}": give --embedder to keep it, or --force to replace it by one without vectors.`,
			);
		}
		// a store that lost everything is filled from the start
		if (store && !(await store.identity())) index = undefined;
		const plan = await rag.planIndex({
			chunks,
			index,
			embedder,
			force,
			external: store !== undefined,
		});
		// from here on the model and the store may be called: a watch does not try
		// the same chunks again, whatever comes of it
		last.chunks = seen;
		if (!dryRun) {
			await rag.applyIndex(plan, {
				embedder,
				store,
				save: async (next) => {
					await lock?.refresh();
					await file.write(next);
				},
			});
		}
		const counts = {
			embed: plan.embed.length,
			remove: plan.remove.length,
			keep: plan.keep.length,
		};
		const shown = relative(cwd, path);
		if (s.display.mode === "json") {
			s.io.out(
				`${JSON.stringify({ command: "rag index", ok: true, exitCode: 0, dryRun, ...counts, ...(plan.reason ? { reason: plan.reason } : {}), vectors: embedder !== undefined, index: shown }, null, 2)}\n`,
			);
			return;
		}
		const reason = plan.reason && REASONS[plan.reason];
		if (reason) s.io.out(`${reason}\n`);
		const done = dryRun
			? `would embed ${count(counts.embed)}, remove ${counts.remove}, keep ${counts.keep}`
			: `embedded ${count(counts.embed)}, removed ${counts.remove}, kept ${counts.keep}`;
		const lexical = `${dryRun ? "would index" : "indexed"} ${count(counts.embed + counts.keep)} without vectors (no --embedder), ${dryRun ? "remove" : "removed"} ${counts.remove}`;
		s.io.out(`${safeText(shown)}: ${embedder ? done : lexical}\n`);
	} finally {
		clearInterval(beat);
		await lock?.release();
	}
}

/** Changes under these are of no source of the project. */
const IGNORED = /(^|[\\/])(node_modules|\.afora|\.git|dist)([\\/]|$)/;
const SOURCES = /\.(json|[cm]?[jt]sx?)$/;

/**
 * Runs again after each burst of changes under `root`, until told to stop;
 * the run in progress is waited for. Gives the error that ended the watch.
 */
async function watching(
	s: Session,
	root: string,
	once: () => Promise<void>,
	{
		signal,
		handleSignals = true,
		debounceMs = 100,
		watch: watched = (dir, listener) =>
			watch(dir, { recursive: true }, listener),
	}: RagOptions,
): Promise<Error | undefined> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let busy: Promise<void> | undefined;
	let again = false;
	const go = () => {
		if (busy) {
			again = true;
			return busy;
		}
		busy = (async () => {
			do {
				again = false;
				await once();
			} while (again);
			busy = undefined;
		})();
		return busy;
	};
	const watcher = watched(root, (_event, name) => {
		if (name && (IGNORED.test(name) || !SOURCES.test(name))) return;
		clearTimeout(timer);
		timer = setTimeout(go, debounceMs);
	});
	let end: (error?: Error) => void = () => {};
	const ended = new Promise<Error | undefined>((stop) => {
		end = stop;
	});
	watcher.on("error", (error) => end(error));
	const stop = () => end();
	if (signal?.aborted) stop();
	signal?.addEventListener("abort", stop, { once: true });
	if (handleSignals) {
		process.once("SIGINT", stop);
		process.once("SIGTERM", stop);
	}
	await go();
	if (s.display.mode !== "json") {
		s.io.out(`watching ${safeText(relative(s.io.cwd, root) || ".")}\n`);
	}
	const error = await ended;
	clearTimeout(timer);
	watcher.close();
	again = false;
	await busy;
	return error;
}

export async function ragIndex(
	s: Session,
	forward: readonly string[],
	options: RagOptions = {},
): Promise<number> {
	const { values, positionals } = parseArgs({
		args: forward.slice(2),
		options: {
			embedder: { type: "string" },
			"vector-store": { type: "string" },
			"dry-run": { type: "boolean" },
			watch: { type: "boolean" },
			force: { type: "boolean" },
		},
		allowPositionals: true,
		strict: true,
	});
	const fail = (error: string, code = 1) => {
		if (s.display.mode === "json") {
			s.io.out(
				`${JSON.stringify({ command: "rag index", ok: false, exitCode: code, error }, null, 2)}\n`,
			);
		} else
			s.io.err(
				`${error
					.split("\n")
					.map((line) => safeText(line))
					.join("\n")}\n`,
			);
		return code;
	};
	if (values["vector-store"] && !values.embedder) {
		return fail("--vector-store keeps vectors: give --embedder too.", 2);
	}
	const message = (error: unknown) =>
		error instanceof Error ? error.message : String(error);
	let rag: Rag;
	try {
		rag = (await import(RAG)) as Rag;
	} catch (error) {
		return fail(
			`afora rag index needs @afora/rag. Install it in the project:\n  bun add @afora/rag\n  (or: npm install @afora/rag)\n${message(error)}`,
		);
	}
	const { cwd } = s.io;
	const source = positionals[0] ?? "afora.json";
	let settings: Settings;
	try {
		const load = async (
			flag: "embedder" | "vector-store",
			named: string,
			method: string,
		) => {
			const path = values[flag];
			return path === undefined
				? undefined
				: moduleValue(cwd, flag, path, named, method);
		};
		settings = {
			source,
			embedder: (await load("embedder", "embedder", "embed")) as
				| Embedder
				| undefined,
			store: (await load("vector-store", "vectorStore", "upsert")) as
				| VectorStore
				| undefined,
			dryRun: values["dry-run"] === true,
			force: values.force === true,
		};
	} catch (error) {
		return fail(message(error));
	}
	/** The chunks of the last run that ended well, which a watch does not repeat. */
	const last: { chunks?: string } = {};
	const once = async (): Promise<number> => {
		try {
			await indexOnce(s, rag, settings, last, options.heartbeatMs ?? 60_000);
			return 0;
		} catch (error) {
			const another =
				(error as Error).name === "EmbedderMismatch" && settings.store;
			return fail(
				another
					? `${message(error)}\n--force clears the store and fills it with this embedder.`
					: message(error),
			);
		}
	};
	if (!values.watch) return once();
	// --force is for the first run: the next ones embed what changed
	const first = settings;
	const file = source.slice(
		0,
		source.includes("#") ? source.lastIndexOf("#") : source.length,
	);
	const broken = await watching(
		s,
		source.includes("#") ? cwd : dirname(resolve(cwd, file)),
		async () => {
			if ((await once()) === 0) settings = { ...first, force: false };
		},
		options,
	);
	return broken ? fail(`Cannot watch anymore: ${message(broken)}`) : 0;
}
