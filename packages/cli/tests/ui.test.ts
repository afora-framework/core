import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { blogSpec } from "../../codegen/tests/fixtures";
import {
	colorLevel,
	detectLanguage,
	displayOf,
	type Io,
	parse,
	run,
	takeGlobals,
	USAGE,
} from "../src";
import { en, languageOf, pt } from "../src/i18n";
import { AGENT_HINTS, showVersion, statusReporter } from "../src/interface";
import { closest, distance } from "../src/suggest";
import {
	animate,
	BANNER_MS,
	bannerLines,
	box,
	charWidth,
	LOGO_HEIGHT,
	LOGO_WIDTH,
	logoLines,
	nextSteps,
	painter,
	SUNRISE,
	safeText,
	select,
	sessionOf,
	steps,
	strip,
	sunriseLines,
	themeOf,
	width,
} from "../src/ui";
import { didYouMean, layerBar } from "../src/ui/screens";

const dirs: string[] = [];
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "afora-ui-"));
	dirs.push(dir);
	return dir;
}
afterEach(async () => {
	await Promise.all(
		dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
	);
});

/** Runs `fn` with `dir` as the current directory, which the commands of codegen read from. */
async function inDir<T>(dir: string, fn: () => Promise<T>): Promise<T> {
	const before = process.cwd();
	process.chdir(dir);
	try {
		return await fn();
	} finally {
		process.chdir(before);
	}
}

/** An in-memory `Io`: what is written is kept; a terminal when `tty`. */
function fakeIo(
	options: {
		env?: Record<string, string | undefined> | undefined;
		tty?: boolean;
		stdinTTY?: boolean;
		cwd?: string;
		locale?: string;
	} = {},
) {
	const written = { out: "", err: "" };
	const tty = options.tty ?? false;
	const io: Io = {
		out: (text) => {
			written.out += text;
		},
		err: (text) => {
			written.err += text;
		},
		...(options.env === undefined ? {} : { env: options.env }),
		isTTY: tty,
		cwd: options.cwd ?? process.cwd(),
		columns: 100,
		...(tty
			? {
					terminal: {
						stdin: { isTTY: options.stdinTTY ?? false },
						stdout: { isTTY: true, columns: 100, write: () => true },
					},
				}
			: {}),
		...(options.locale ? { locale: () => options.locale } : {}),
	};
	return { io, written };
}

/** A colored terminal (stdin not a TTY): no Ink, no motion. */
const colorIo = (env: Record<string, string> = {}, cwd?: string) =>
	fakeIo({
		env: { TERM: "xterm-256color", LANG: "en_US.UTF-8", ...env },
		tty: true,
		...(cwd ? { cwd } : {}),
	});

const ESC = String.fromCharCode(27);

describe("the modes of afora (#319)", () => {
	test("plain without an environment, with --plain, NO_COLOR, FORCE_COLOR=0, TERM=dumb, CI, outside a TTY and for mcp (#319)", () => {
		const tty = (env: Record<string, string | undefined> = {}) =>
			fakeIo({ env, tty: true, stdinTTY: true }).io;
		expect(displayOf(fakeIo({ tty: true }).io, "check").mode).toBe("plain");
		expect(displayOf(tty(), "check", { plain: true }).mode).toBe("plain");
		for (const env of [
			{ NO_COLOR: "1" },
			{ NO_COLOR: "0" },
			{ FORCE_COLOR: "0" },
			{ TERM: "dumb" },
			{ CI: "true" },
		]) {
			expect({ env, mode: displayOf(tty(env), "check").mode }).toEqual({
				env,
				mode: "plain",
			});
		}
		expect(displayOf(fakeIo({ env: {} }).io, "check").mode).toBe("plain");
		// FORCE_COLOR sets the level, and never colors piped output.
		expect(
			displayOf(fakeIo({ env: { FORCE_COLOR: "3" } }).io, "check").mode,
		).toBe("plain");
		expect(displayOf(tty(), "mcp").mode).toBe("plain");
		expect(displayOf(tty(), "mcp", { json: true }).mode).toBe("plain");
		expect(displayOf(tty(), undefined).level).toBe(1);
	});

	test("json for --json; rich when stdin and stdout are TTYs outside CI, color otherwise (#319)", () => {
		expect(
			displayOf(fakeIo({ env: {} }).io, "check", { json: true }).mode,
		).toBe("json");
		const rich = displayOf(
			fakeIo({ env: {}, tty: true, stdinTTY: true }).io,
			"check",
		);
		expect(rich).toMatchObject({ mode: "rich", motion: true });
		expect(displayOf(fakeIo({ env: {}, tty: true }).io, "check")).toMatchObject(
			{
				mode: "color",
				motion: false,
			},
		);
	});

	test("--no-motion and AFORA_NO_MOTION turn the animation off (#319)", () => {
		const io = (env: Record<string, string> = {}) =>
			fakeIo({ env, tty: true, stdinTTY: true }).io;
		expect(displayOf(io(), "check", { motion: false }).motion).toBe(false);
		expect(displayOf(io({ AFORA_NO_MOTION: "1" }), "check").motion).toBe(false);
		expect(displayOf(io({ AFORA_NO_MOTION: "0" }), "check").motion).toBe(true);
	});

	test("the color level: FORCE_COLOR, COLORTERM, TERM_PROGRAM, TERM with 256, else 16 colors (#319)", () => {
		expect(colorLevel({})).toBe(1);
		expect(colorLevel({ TERM: "xterm-256color" })).toBe(2);
		expect(colorLevel({ COLORTERM: "truecolor" })).toBe(3);
		expect(colorLevel({ COLORTERM: "24bit" })).toBe(3);
		expect(colorLevel({ TERM_PROGRAM: "ghostty" })).toBe(3);
		expect(colorLevel({ FORCE_COLOR: "2", COLORTERM: "truecolor" })).toBe(2);
	});

	test("the theme: AFORA_THEME, else the background of COLORFGBG, else dark (#319)", () => {
		expect(themeOf({})).toBe("dark");
		expect(themeOf({ COLORFGBG: "0;15" })).toBe("light");
		expect(themeOf({ COLORFGBG: "15;0" })).toBe("dark");
		expect(themeOf({ AFORA_THEME: "light", COLORFGBG: "15;0" })).toBe("light");
	});
});

describe("the language of the interface (#319)", () => {
	test("--lang, then AFORA_LANG, LC_ALL, LC_MESSAGES, the machine, LANG; English otherwise (#319)", () => {
		expect(languageOf("pt_BR.UTF-8")).toBe("pt");
		expect(languageOf("pt-PT")).toBe("pt");
		expect(languageOf("en_US")).toBe("en");
		expect(languageOf("C")).toBeUndefined();
		expect(detectLanguage(undefined, {})).toBe("en");
		expect(detectLanguage(undefined, { LANG: "pt_BR.UTF-8" })).toBe("pt");
		expect(detectLanguage(undefined, { LANG: "en_US" }, () => "pt-BR")).toBe(
			"pt",
		);
		expect(
			detectLanguage(undefined, { LC_ALL: "en_US.UTF-8" }, () => "pt-BR"),
		).toBe("en");
		expect(detectLanguage(undefined, { AFORA_LANG: "pt", LC_ALL: "en" })).toBe(
			"pt",
		);
		expect(detectLanguage("en", { AFORA_LANG: "pt" })).toBe("en");
		// The machine is asked only when nothing before it answers.
		let asked = 0;
		detectLanguage(undefined, { AFORA_LANG: "pt" }, () => {
			asked++;
			return "en";
		});
		expect(asked).toBe(0);
	});

	test("every word has its Portuguese, and plain mode is English without asking the machine (#319)", () => {
		expect(Object.keys(pt).sort()).toEqual(Object.keys(en).sort());
		expect(Object.keys(pt.command).sort()).toEqual(
			Object.keys(en.command).sort(),
		);
		expect(Object.keys(pt.status).sort()).toEqual(
			Object.keys(en.status).sort(),
		);
		let asked = false;
		const io: Io = {
			...fakeIo({ env: { AFORA_LANG: "pt" } }).io,
			locale: () => {
				asked = true;
				return "pt";
			},
		};
		expect(sessionOf(io, { command: "check" }).language).toBe("en");
		expect(asked).toBe(false);
	});

	test("the interface speaks Portuguese, and the line stays in English (#319)", async () => {
		const { io, written } = colorIo({ AFORA_LANG: "pt" });
		expect(await run(["--help"], io)).toBe(0);
		const text = strip(written.out);
		expect(text).toContain("Comandos");
		expect(text).toContain("valida a especificação");
		expect(text).toContain("Simple to write. Built to hold.");
	});
});

describe("width, strip and box (#319)", () => {
	test("strip takes out colors and cursor moves; width counts wide characters twice and combining marks not at all (#319)", () => {
		expect(strip(`${ESC}[38;2;1;2;3mab${ESC}[39m${ESC}[2K`)).toBe("ab");
		expect(width("afora")).toBe(5);
		expect(width("漢字")).toBe(4);
		expect(width("ｱ")).toBe(1);
		expect(width("Ａ")).toBe(2);
		expect(width("🙂")).toBe(2);
		expect(width("é")).toBe(1);
		expect(width("é")).toBe(1);
		expect(width(`${ESC}[1m漢${ESC}[22m`)).toBe(2);
		expect(charWidth(0x28ff)).toBe(1);
	});

	test("a box keeps its edges aligned around wide characters and wraps long lines (#319)", () => {
		const paint = painter(3);
		const lines = box(
			paint,
			["afora", "漢字のテスト", paint.role("amber", "🙂 ok")],
			{
				title: "Próximos passos",
			},
		);
		const widths = lines.map(width);
		expect(new Set(widths).size).toBe(1);
		expect(strip(lines[0] as string)).toContain(" Próximos passos ");
		const wrapped = box(paint, ["word ".repeat(40)], { columns: 40 });
		expect(wrapped.length).toBeGreaterThan(3);
		expect(Math.max(...wrapped.map(width))).toBeLessThanOrEqual(40);
	});

	test("the painter writes nothing at level 0, 16 colors without red, 256 and true colors (#319)", () => {
		expect(painter(0).role("orange", "x")).toBe("x");
		expect(painter(0).gradient("afora")).toBe("afora");
		const basic = [
			painter(1).role("orange", "x"),
			painter(1).gradient("afora"),
			painter(1).rgb([255, 0, 0], "x"),
			layerBar(painter(1), 0.5),
			...logoLines(painter(1)),
		].join("");
		expect(basic).not.toMatch(/\[(31|91)m/);
		expect(painter(2).role("sage", "x")).toContain("[38;5;");
		expect(painter(3).role("sage", "x")).toContain("[38;2;111;165;128m");
		expect(painter(3, "light").role("sage", "x")).toContain("[38;2;78;124;91m");
	});
});

describe("the banner (#319)", () => {
	test("the symbol is 24 × 13 braille cells, and the sunrise starts empty and ends on it (#319)", () => {
		const lines = logoLines(painter(3)).map(strip);
		expect(lines).toHaveLength(LOGO_HEIGHT);
		expect(LOGO_WIDTH).toBe(24);
		for (const line of lines) {
			expect(width(line)).toBe(LOGO_WIDTH);
			for (const char of line) {
				const code = char.codePointAt(0) as number;
				expect(char === " " || (code >= 0x2800 && code <= 0x28ff)).toBe(true);
			}
		}
		expect(
			sunriseLines(painter(3), 0).every((line) => line.trim() === ""),
		).toBe(true);
		expect(sunriseLines(painter(3), SUNRISE.total)).toEqual(
			logoLines(painter(3)),
		);
		// The horizon (line 7) rises first.
		const early = sunriseLines(painter(3), SUNRISE.grow).map(strip);
		expect(early[6]?.trim()).not.toBe("");
		expect(early[0]?.trim()).toBe("");
	});

	test("the word sits right of the symbol from 60 columns, under it below, with the line and the version (#319)", () => {
		const paint = painter(3);
		const wide = bannerLines(paint, { version: "27.1.0", columns: 80 }).map(
			strip,
		);
		expect(wide.join("\n")).toContain("Simple to write. Built to hold.");
		expect(wide.join("\n")).toContain("v27.1.0");
		expect(wide.length).toBe(LOGO_HEIGHT + 1);
		expect(wide.some((line) => line.includes("⠿") && line.includes("__"))).toBe(
			true,
		);
		const narrow = bannerLines(paint, { version: "27.1.0", columns: 50 }).map(
			strip,
		);
		expect(narrow.length).toBeGreaterThan(LOGO_HEIGHT + 5);
		expect(
			narrow.every((line) => !(line.includes("⠿") && line.includes("__"))),
		).toBe(true);
		expect(Math.max(...narrow.map(width))).toBeLessThan(50);
		// Before the word fades in, its place is blank, not painted in the paper's color.
		const first = bannerLines(paint, { columns: 80, ms: 0 }).map(strip);
		expect(first.join("").trim()).toBe("");
		expect(BANNER_MS).toBe(580);
	});
});

describe("afora in color (#319)", () => {
	test("afora and afora --help show the banner and the commands in two columns (#319)", async () => {
		for (const args of [[], ["--help"]]) {
			const { io, written } = colorIo();
			expect(await run(args, io)).toBe(0);
			expect(written.out).toContain(`${ESC}[`);
			const text = strip(written.out);
			expect(text).toContain("⠿");
			expect(text).toContain("Simple to write. Built to hold.");
			expect(text).toMatch(/check \[afora\.json\] +validate the spec/);
			expect(text).toMatch(/--no-motion +draw the last frame only/);
		}
	});

	test("afora <command> --help shows the usage of that command, painted (#319)", async () => {
		const { io, written } = colorIo();
		expect(await run(["generate", "--help"], io)).toBe(0);
		expect(written.out).toContain(`${ESC}[`);
		const text = strip(written.out);
		expect(text).toContain(
			"  afora generate [afora.json] [--out dir] [--check]",
		);
		expect(text).not.toContain("afora check");
		expect(text).not.toContain("⠿");
	});

	test("an unknown command exits 2 with ✗ and did you mean on stderr (#319)", async () => {
		const { io, written } = colorIo();
		expect(await run(["chek"], io)).toBe(2);
		const text = strip(written.err);
		expect(text).toContain('✗ afora: unknown command "chek"');
		expect(text).toContain('➜ did you mean "check"');
		expect(written.out).toBe("");
		const flag = colorIo();
		expect(await run(["check", "--provders", "x"], flag.io)).toBe(2);
		expect(strip(flag.written.err)).toContain('did you mean "--providers"');
	});

	test("check draws the tree of the spec, the problems with did you mean and a summary box (#319)", async () => {
		const dir = await temp();
		const spec = structuredClone(blogSpec) as unknown as {
			entities: Record<string, { fields: Record<string, unknown> }>;
		};
		(spec.entities.Post as { fields: Record<string, unknown> }).fields.author =
			"Usr";
		await writeFile(join(dir, "afora.json"), JSON.stringify(spec));
		const { io, written } = colorIo({}, dir);
		expect(await inDir(dir, () => run(["check"], io))).toBe(1);
		const text = strip(written.out);
		expect(text).toContain("afora.json");
		expect(text).toContain("├─ entities");
		expect(text).toMatch(/✓ User +\d+ fields/);
		expect(text).toMatch(/✗ Post/);
		expect(text).toContain("[unknown_type]");
		expect(text).toContain('➜ did you mean "User"');
		expect(text).toMatch(/╭─+╮/);
		expect(text).toMatch(/✗ 1 problem · took \d+ms/);

		await writeFile(join(dir, "afora.json"), JSON.stringify(blogSpec));
		const valid = colorIo({ AFORA_LANG: "pt" }, dir);
		expect(await inDir(dir, () => run(["check"], valid.io))).toBe(0);
		expect(strip(valid.written.out)).toMatch(/✓ válida · levou \d+ms/);
	});

	test("generate shows one file per line and a summary box with the time (#319)", async () => {
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), JSON.stringify(blogSpec));
		const first = colorIo({}, dir);
		expect(await inDir(dir, () => run(["generate"], first.io))).toBe(0);
		const wrote = strip(first.written.out);
		expect(wrote).toMatch(/✓ wrote +src\/domain\/\S+\.ts/);
		expect(wrote).toMatch(/\d+ written · 0 unchanged +took \d+ms/);
		const again = colorIo({}, dir);
		expect(await inDir(dir, () => run(["generate"], again.io))).toBe(0);
		const same = strip(again.written.out);
		expect(same).toMatch(/= unchanged +src\/domain\//);
		expect(same).toMatch(/0 written · \d+ unchanged/);
		expect(same).not.toContain("Everything is up to date.");
		const check = colorIo({}, dir);
		expect(await inDir(dir, () => run(["generate", "--check"], check.io))).toBe(
			0,
		);
	});

	test("the other commands keep their output, with the status word marked (#319)", () => {
		const { io, written } = colorIo();
		const s = sessionOf(io, { command: "init" });
		const report = statusReporter(s);
		report({ kind: "line", stream: "out", text: "created AGENTS.md" });
		report({ kind: "line", stream: "out", text: '{ "version": 1 }' });
		report({ kind: "line", stream: "err", text: "refused x: why" });
		expect(strip(written.out)).toBe(
			'  ✓ created AGENTS.md\n{ "version": 1 }\n',
		);
		expect(strip(written.err)).toBe("  ✗ refused x: why\n");
	});

	test("the agents of the init prompt are those of afora-codegen init (#319)", async () => {
		const { AGENTS } = await import("@afora/codegen/cli");
		expect(Object.keys(AGENT_HINTS).sort()).toEqual([...AGENTS].sort());
	});
});

describe("afora --json (#319)", () => {
	const jsonRun = async (args: string[], cwd?: string) => {
		const { io, written } = fakeIo({ env: {}, ...(cwd ? { cwd } : {}) });
		const code = await inDir(cwd ?? process.cwd(), () =>
			run([...args, "--json"], io),
		);
		return { code, document: JSON.parse(written.out), err: written.err };
	};

	test("check gives one document: the problems with didYouMean, and the plain output (#319)", async () => {
		const dir = await temp();
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				entities: {
					User: { fields: { a: "text" } },
					Post: { fields: { b: "Usr" } },
				},
			}),
		);
		const { code, document, err } = await jsonRun(["check"], dir);
		expect(code).toBe(1);
		expect(err).toBe("");
		expect(document).toMatchObject({
			command: "check",
			ok: false,
			exitCode: 1,
		});
		expect(document.issues[0]).toMatchObject({
			code: "unknown_type",
			didYouMean: "User",
		});
		expect(document.err).toContain("1 problem.");
	});

	test("help, version, generate and a misuse give one document each (#319)", async () => {
		expect((await jsonRun(["--help"])).document.usage).toBe(USAGE);
		expect((await jsonRun(["--version"])).document.packages).toHaveProperty(
			"@afora/cli",
		);
		const misuse = await jsonRun(["chek"]);
		expect(misuse.code).toBe(2);
		expect(misuse.document).toMatchObject({ ok: false, didYouMean: "check" });
		const dir = await temp();
		await writeFile(join(dir, "afora.json"), JSON.stringify(blogSpec));
		const generate = await jsonRun(["generate"], dir);
		expect(generate.code).toBe(0);
		expect(generate.document.files[0]).toMatchObject({ status: "wrote" });
	});
});

describe("the arguments of the interface (#319)", () => {
	test("the global flags are read before or after the command, and --lang takes en or pt (#319)", () => {
		expect(
			parse(["--plain", "check", "--no-motion", "--lang=pt"]),
		).toMatchObject({
			kind: "run",
			globals: { plain: true, json: false, motion: false, lang: "pt" },
			forward: ["check"],
		});
		expect(parse(["check", "--lang", "en", "--json"]).globals).toMatchObject({
			json: true,
			lang: "en",
		});
		expect(parse(["check", "--lang", "fr"])).toMatchObject({
			kind: "misuse",
			message: '--lang takes en or pt, not "fr".',
		});
		expect(takeGlobals(["extract", "--", "--json"])).toMatchObject({
			rest: ["extract", "--", "--json"],
		});
	});

	test("did you mean: the nearest name within a third of its length (#319)", () => {
		expect(distance("chek", "check")).toBe(1);
		expect(distance("ab", "ba")).toBe(1);
		expect(closest("genrate", ["check", "generate"])).toBe("generate");
		expect(closest("zzz", ["check", "generate"])).toBeUndefined();
		expect(
			didYouMean(
				{ path: [], code: "unknown_type", message: '"Usr" is not declared.' },
				{ entities: { User: {} } },
			),
		).toBe("User");
		expect(
			didYouMean(
				{
					path: [],
					code: "unknown_type",
					message: '"emial" is not a Std property. Available: text, email.',
				},
				{},
			),
		).toBe("email");
	});

	test("plain mode keeps the usage of afora byte for byte, with the global flags in it (#319)", async () => {
		const { io, written } = fakeIo({ env: { TERM: "xterm" }, tty: true });
		expect(await run(["--help", "--plain"], io)).toBe(0);
		expect(written.out).toBe(`${USAGE}\n`);
		expect(USAGE).toContain("--lang en|pt");
		expect(USAGE).toContain("--no-motion");
	});
});

describe("@afora/cli/ui (#319)", () => {
	test("the banner, the select, the steps and the next steps say nothing in plain mode, and the steps still run (#319)", async () => {
		const { io, written } = fakeIo({ env: {} });
		const s = sessionOf(io);
		const { banner } = await import("../src/ui");
		await banner(s, { version: "1.0.0" });
		expect(
			await select(s, "Which?", [{ value: "a", label: "a" }]),
		).toBeUndefined();
		const ran: string[] = [];
		await steps(s, [
			{ label: "one", run: () => void ran.push("one") },
			{ label: "two", run: async () => void ran.push("two") },
		]);
		nextSteps(s, ["cd app"]);
		expect(ran).toEqual(["one", "two"]);
		expect(written.out).toBe("");
	});

	test("in color the steps end ticked and the next steps are a numbered box (#319)", async () => {
		const { io, written } = colorIo();
		const s = sessionOf(io);
		await steps(s, [
			{ label: "copy the template", run: () => {} },
			{ label: "write afora.json", run: () => {} },
		]);
		nextSteps(s, ["cd my-app", "bun install"]);
		const text = strip(written.out);
		expect(text).toContain("✓ copy the template");
		expect(text).toContain("✓ write afora.json");
		expect(text).toContain("Next steps");
		expect(text).toMatch(/│ +1 +cd my-app +│/);
	});
});

describe("afora --help in plain mode (#319)", () => {
	test("does not load React or Ink, and starts quickly (#319)", async () => {
		const script = resolve(import.meta.dir, ".tmp-no-react.ts");
		await Bun.write(
			script,
			`import { run } from "../src";
const io = { out: () => {}, err: () => {}, env: {}, isTTY: false, cwd: process.cwd() };
const start = performance.now();
await run(["--help"], io);
await run(["chek"], io);
const ms = performance.now() - start;
const loaded = Object.keys(require.cache).filter((path) => /[\\\\/](react|ink|react-reconciler)[\\\\/]/.test(path));
console.log(JSON.stringify({ loaded, ms }));
`,
		);
		try {
			const proc = Bun.spawn(["bun", script], {
				stdout: "pipe",
				stderr: "pipe",
			});
			const text = await new Response(proc.stdout).text();
			expect(await proc.exited).toBe(0);
			const { loaded, ms } = JSON.parse(text) as {
				loaded: string[];
				ms: number;
			};
			expect(loaded).toEqual([]);
			expect(ms).toBeLessThan(1000);
			// And a check that would see them: loading the screens does load React.
			const control = Bun.spawn(
				[
					"bun",
					"-e",
					`await import(${JSON.stringify(resolve(import.meta.dir, "../src/ui/rich.tsx"))}); console.log(Object.keys(require.cache).some((p) => /[\\\\/]react[\\\\/]/.test(p)))`,
				],
				{ stdout: "pipe" },
			);
			expect((await new Response(control.stdout).text()).trim()).toBe("true");
		} finally {
			await rm(script, { force: true });
		}
	});

	test("the afora binary prints the usage when piped, in under a second (#319)", async () => {
		const started = performance.now();
		const proc = Bun.spawn(
			["bun", resolve(import.meta.dir, "../src/bin.ts"), "--help"],
			{
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, FORCE_COLOR: "3" },
			},
		);
		const out = await new Response(proc.stdout).text();
		expect(await proc.exited).toBe(0);
		expect(out).toBe(`${USAGE}\n`);
		expect(performance.now() - started).toBeLessThan(3000);
	});
});

describe("what the review of the interface found (#319)", () => {
	/** A rich terminal on in-memory streams Ink can draw on. */
	function richIo(
		options: { rows?: number; columns?: number; isErrTTY?: boolean } = {},
	) {
		const { EventEmitter } =
			require("node:events") as typeof import("node:events");
		const drawn: string[] = [];
		const stdout = Object.assign(new EventEmitter(), {
			isTTY: true,
			columns: options.columns ?? 100,
			rows: options.rows ?? 40,
			write: (chunk: string, ...rest: unknown[]) => {
				drawn.push(chunk);
				// Ink waits for the write to be done before it exits.
				const done = rest.find((arg) => typeof arg === "function");
				if (typeof done === "function") done();
				return true;
			},
		});
		const stdin = Object.assign(new EventEmitter(), {
			isTTY: true,
			setRawMode: () => {},
			setEncoding: () => {},
			ref: () => {},
			unref: () => {},
			resume: () => {},
			pause: () => {},
			read: () => null,
		});
		const written = { out: "", err: "" };
		const io: Io = {
			out: (text) => {
				written.out += text;
			},
			err: (text) => {
				written.err += text;
			},
			env: { TERM: "xterm-256color", LANG: "en_US.UTF-8" },
			isTTY: true,
			...(options.isErrTTY === undefined ? {} : { isErrTTY: options.isErrTTY }),
			cwd: process.cwd(),
			columns: options.columns ?? 100,
			rows: options.rows ?? 40,
			terminal: {
				stdin: stdin as unknown as NonNullable<Io["terminal"]>["stdin"],
				stdout: stdout as unknown as NonNullable<Io["terminal"]>["stdout"],
			},
		};
		return { io, written, drawn };
	}

	test("a step that fails at once reaches the caller, with no unhandled rejection (#319)", async () => {
		const { io } = richIo();
		const s = sessionOf(io);
		expect(s.display).toMatchObject({ mode: "rich", motion: true });
		const unhandled: unknown[] = [];
		const listen = (reason: unknown) => void unhandled.push(reason);
		process.on("unhandledRejection", listen);
		try {
			let caught: unknown;
			try {
				await steps(s, [
					{
						label: "fails",
						run: () => Promise.reject(new Error("no template")),
					},
					{ label: "never", run: () => {} },
				]);
			} catch (error) {
				caught = error;
			}
			await new Promise((done) => setTimeout(done, 20));
			expect((caught as Error).message).toBe("no template");
			expect(unhandled).toEqual([]);
		} finally {
			process.off("unhandledRejection", listen);
		}
	});

	test("standard error is painted only when it is a terminal (#319)", async () => {
		const redirected = colorIo();
		expect(await run(["frobnicate"], redirected.io)).toBe(2);
		expect(redirected.written.err).toContain("✗ afora: unknown command");
		expect(redirected.written.err).not.toContain(ESC);
		const terminal = fakeIo({
			env: { TERM: "xterm-256color", LANG: "en_US.UTF-8" },
			tty: true,
		});
		const both: Io = { ...terminal.io, isErrTTY: true };
		expect(await run(["frobnicate"], both)).toBe(2);
		expect(terminal.written.err).toContain(ESC);
	});

	test("a wrong --lang keeps --json and --plain: the misuse is told in the mode asked for (#319)", async () => {
		expect(parse(["--json", "--lang"])).toMatchObject({
			kind: "misuse",
			globals: { json: true },
		});
		expect(
			parse(["--plain", "--no-motion", "--lang=fr"]).globals,
		).toMatchObject({ plain: true, motion: false });
		const { io, written } = colorIo();
		expect(await run(["check", "--json", "--lang", "fr"], io)).toBe(2);
		expect(JSON.parse(written.out)).toMatchObject({ ok: false, exitCode: 2 });
		const plain = colorIo();
		expect(await run(["--plain", "--lang=fr"], plain.io)).toBe(2);
		expect(plain.written.err).not.toContain(ESC);
	});

	test("with --json, what the project code prints goes to standard error and standard output is one document (#319)", async () => {
		const { io, written } = fakeIo({ env: {} });
		const noisy = async () => ({
			main: async () => {
				console.log("loaded the app");
				process.stdout.write("raw write\n");
				return 0;
			},
		});
		expect(await run(["check", "--json"], io, noisy)).toBe(0);
		expect(JSON.parse(written.out)).toMatchObject({
			command: "check",
			exitCode: 0,
		});
		expect(written.err).toContain("loaded the app\n");
		expect(written.err).toContain("raw write\n");
		expect(console.log).not.toBeUndefined();
	});

	test("a terminal of 0 columns falls back to COLUMNS, then 80, and never under 20 (#319)", () => {
		const base = fakeIo({ env: {} }).io;
		expect(sessionOf({ ...base, columns: 0 }).columns).toBe(80);
		expect(
			sessionOf({ ...base, columns: 0, env: { COLUMNS: "132" } }).columns,
		).toBe(132);
		expect(
			sessionOf({ ...base, columns: undefined, env: { COLUMNS: "0" } }).columns,
		).toBe(80);
		expect(sessionOf({ ...base, columns: 5 }).columns).toBe(20);
		expect(sessionOf({ ...base, columns: 0, rows: 0 }).rows).toBeUndefined();
	});

	test("control characters of a spec are shown escaped, never sent to the terminal (#319)", async () => {
		const dir = await temp();
		const evil = `User${ESC}]0;owned${String.fromCharCode(7)}${ESC}[2J`;
		await writeFile(
			join(dir, "afora.json"),
			JSON.stringify({
				version: 1,
				entities: {
					[evil]: { fields: { a: "text" } },
					Post: { fields: { b: `Usr${ESC}[31m` } },
				},
			}),
		);
		const { io, written } = colorIo({}, dir);
		await inDir(dir, () => run(["check"], io));
		const text = strip(written.out + written.err);
		expect(text).not.toContain(ESC);
		expect(text).not.toContain(String.fromCharCode(7));
		expect(text).toContain("User\\x1b]0;owned\\x07\\x1b[2J");
		expect(safeText("a\u009bb\tc\nd", "\n")).toBe("a\\x9bb\\x09c\nd");
		const s = sessionOf(colorIo().io);
		const out = colorIo();
		nextSteps({ ...s, io: out.io }, [`cd x${ESC}[2J`]);
		expect(strip(out.written.out)).toContain("cd x\\x1b[2J");
	});

	test("a moving screen taller than the terminal is drawn once, not redrawn (#319)", async () => {
		const { io, written, drawn } = richIo({ rows: 6 });
		const s = sessionOf(io);
		expect(s.display.motion).toBe(true);
		const lines = Array.from({ length: 10 }, (_, i) => `line ${i}`);
		let calls = 0;
		await animate(
			s,
			() => {
				calls++;
				return lines;
			},
			30,
		);
		expect(drawn).toEqual([]);
		expect(written.out).toBe(`${lines.join("\n")}\n`);
		expect(calls).toBe(2);
	});

	test("a line of several lines keeps its newlines and tabs in color, raw lines too, escaped all the same (#319)", () => {
		const { io, written } = colorIo();
		const report = statusReporter(sessionOf(io));
		report({ kind: "line", stream: "out", text: '{\n\t"a": 1\n}' });
		report({
			kind: "line",
			stream: "out",
			raw: true,
			text: `flowchart\n\tA["/x${ESC}]0;t${String.fromCharCode(7)}"]\n`,
		});
		const text = strip(written.out);
		expect(text).toBe('{\n\t"a": 1\n}\nflowchart\n\tA["/x\\x1b]0;t\\x07"]\n');
		expect(written.out).not.toContain(`${ESC}]`);
		expect(text).not.toContain("\\x0a");
	});

	test("the versions found in the project are printed escaped (#319)", () => {
		const { io, written } = colorIo();
		showVersion(sessionOf(io), {
			lines: [`@afora/core 27.1.0${ESC}]0;t${String.fromCharCode(7)}`],
			warning: `outside the range${ESC}[2J`,
		});
		expect(strip(written.out)).toContain("@afora/core 27.1.0\\x1b]0;t\\x07");
		expect(written.err).toContain("\\x1b[2J");
		expect(written.out + written.err).not.toContain(`${ESC}]`);
	});

	test("the height of a screen counts the rows its long lines wrap to (#319)", async () => {
		const { io, written, drawn } = richIo({ rows: 8, columns: 100 });
		const s = sessionOf(io);
		const lines = ["a".repeat(300), "b".repeat(300), "c"];
		await animate(s, () => lines, 20);
		expect(drawn).toEqual([]);
		expect(written.out).toBe(`${lines.join("\n")}\n`);
	});

	test("--lang followed by a flag has no value and keeps the flag; the misuse names the command (#319)", async () => {
		expect(parse(["--lang", "--json"])).toMatchObject({
			kind: "misuse",
			message: "--lang takes en or pt.",
			globals: { json: true },
		});
		expect(parse(["check", "--lang", "fr", "--json"])).toMatchObject({
			kind: "misuse",
			command: "check",
		});
		const { io, written } = colorIo();
		expect(await run(["check", "--lang", "--json"], io)).toBe(2);
		expect(JSON.parse(written.out)).toMatchObject({
			command: "check",
			ok: false,
			exitCode: 2,
		});
	});

	test("with --json, what the project prints after the command is done goes to standard error too (#319)", async () => {
		const dir = await temp();
		const script = join(dir, "late.ts");
		const src = resolve(import.meta.dir, "../src/run.ts");
		await writeFile(
			script,
			`import { run } from ${JSON.stringify(src)};
const late = async () => ({
	main: async () => {
		setTimeout(() => {
			console.log("late log");
			process.stdout.write("late write\\n");
		}, 20);
		return 0;
	},
});
process.exitCode = await run(["check", "--json"], undefined, late);
`,
		);
		const child = Bun.spawn(["bun", script], {
			stdout: "pipe",
			stderr: "pipe",
			env: { ...process.env, NO_COLOR: "1" },
		});
		const [out, err] = await Promise.all([
			new Response(child.stdout).text(),
			new Response(child.stderr).text(),
		]);
		expect(await child.exited).toBe(0);
		expect(JSON.parse(out)).toMatchObject({ command: "check", exitCode: 0 });
		expect(err).toContain("late log\n");
		expect(err).toContain("late write\n");
	});
});
