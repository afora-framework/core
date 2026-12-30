/** A flag of a command, in the shape `parseArgs` of `node:util` takes. */
export interface FlagSpec {
	readonly type: "string" | "boolean";
	readonly multiple?: boolean;
}

/**
 * Which package runs a command: `afora` parses it and hands it over, or
 * runs it itself (`cli`).
 */
export type Owner = "codegen" | "mcp" | "cli";

/** A command of `afora`. Its usage lines are those of `USAGE` that name it. */
export interface Command {
	readonly name: string;
	readonly owner: Owner;
	readonly flags: Readonly<Record<string, FlagSpec>>;
	/** The fewest and most arguments it takes besides its flags. */
	readonly args: readonly [min: number, max: number];
	/** The values the first argument may take (`schema lock|check`). */
	readonly sub?: readonly string[];
	/** The flags each value of `sub` takes, when they differ. */
	readonly subFlags?: Readonly<Record<string, readonly string[]>>;
}

const string: FlagSpec = { type: "string" };
const boolean: FlagSpec = { type: "boolean" };
const repeated: FlagSpec = { type: "string", multiple: true };

/** The catalog flags, read the same way by every command that validates a spec. */
const CATALOG: Readonly<Record<string, FlagSpec>> = {
	providers: string,
	stages: string,
	policies: string,
	services: string,
	formulas: string,
	"no-discover": boolean,
};

/** The commands of `afora`, in the order of the usage. */
export const COMMANDS: readonly Command[] = [
	{
		name: "check",
		owner: "codegen",
		flags: { ...CATALOG, out: string, lock: string, target: string },
		args: [0, 1],
	},
	{
		name: "generate",
		owner: "codegen",
		flags: {
			...CATALOG,
			out: string,
			check: boolean,
			lock: string,
			"max-bytes": string,
			timeout: string,
		},
		args: [0, 1],
	},
	{
		name: "dev",
		owner: "cli",
		flags: { ...CATALOG, out: string, run: string, trace: boolean },
		args: [0, 1],
	},
	{
		name: "extract",
		owner: "codegen",
		flags: {
			"output-dir": string,
			import: repeated,
			formulas: string,
			"no-discover": boolean,
		},
		args: [1, 1],
	},
	{
		name: "schema",
		owner: "codegen",
		flags: { out: string, force: boolean, lock: string },
		args: [2, 2],
		sub: ["lock", "check"],
		subFlags: { lock: ["out", "force"], check: ["lock"] },
	},
	{
		name: "validators",
		owner: "codegen",
		flags: { ...CATALOG, out: string, "allow-skipped": boolean },
		args: [0, 1],
	},
	{
		name: "client",
		owner: "codegen",
		flags: {
			...CATALOG,
			from: string,
			out: string,
			"max-bytes": string,
			timeout: string,
			"allow-skipped": boolean,
		},
		args: [0, 0],
	},
	{
		name: "diff",
		owner: "codegen",
		flags: {
			...CATALOG,
			"fail-on": string,
			format: string,
		},
		args: [2, 2],
	},
	{
		name: "add",
		owner: "codegen",
		flags: {
			...CATALOG,
			to: string,
			lock: string,
			options: string,
			without: string,
			access: string,
			dry: boolean,
			yes: boolean,
			format: string,
			import: repeated,
		},
		args: [1, 2],
	},
	{
		name: "eject",
		owner: "codegen",
		flags: {
			...CATALOG,
			from: string,
			only: string,
			lock: string,
			dry: boolean,
			yes: boolean,
			import: repeated,
		},
		args: [1, 2],
	},
	{
		name: "upgrade-formula",
		owner: "codegen",
		flags: {
			...CATALOG,
			lock: string,
			dry: boolean,
			yes: boolean,
			format: string,
			import: repeated,
		},
		args: [1, 2],
	},
	{
		name: "remove",
		owner: "codegen",
		flags: {
			...CATALOG,
			from: string,
			"drop-keys": boolean,
			lock: string,
			dry: boolean,
			yes: boolean,
			import: repeated,
		},
		args: [1, 2],
	},
	{
		name: "explain",
		owner: "codegen",
		flags: { ...CATALOG, format: string, import: repeated },
		args: [1, 2],
	},
	{
		name: "diagram",
		owner: "codegen",
		flags: {
			...CATALOG,
			view: string,
			format: string,
			out: string,
			import: repeated,
		},
		args: [0, 1],
	},
	{
		name: "env",
		owner: "codegen",
		flags: { ...CATALOG, format: string },
		args: [0, 1],
	},
	{
		name: "init",
		owner: "codegen",
		flags: {
			agent: string,
			app: string,
			"dry-run": boolean,
			force: boolean,
			"no-install": boolean,
		},
		args: [0, 0],
	},
	{
		name: "models",
		owner: "cli",
		flags: {},
		args: [1, 2],
		sub: ["check"],
	},
	{
		name: "rag",
		owner: "cli",
		flags: {
			embedder: string,
			"vector-store": string,
			"dry-run": boolean,
			watch: boolean,
			force: boolean,
		},
		args: [1, 2],
		sub: ["index"],
	},
	{
		name: "new",
		owner: "cli",
		flags: { kind: string, dir: string, license: boolean },
		args: [2, 2],
		sub: ["package"],
	},
	{
		name: "mcp",
		owner: "mcp",
		flags: {
			...CATALOG,
			project: string,
			app: string,
			probe: boolean,
			embedder: string,
			"vector-store": string,
		},
		args: [0, 0],
	},
];

/** The command named `name`. */
export const commandOf = (name: string): Command | undefined =>
	COMMANDS.find((command) => command.name === name);
