/**
 * The language of the interface of `afora`: English or Portuguese, for the
 * words of the interface only. The messages of the commands (a problem of a
 * spec, a refused file) stay as `@afora/codegen` writes them, plain mode is
 * always English, and the line of afora stays in English in both.
 */

/** The languages the interface speaks. */
export type Language = "en" | "pt";

export const LANGUAGES: readonly Language[] = ["en", "pt"];

/** The line of afora, in English in every language. */
export const LINE = "Simple to write. Built to hold.";

/** The descriptions of the commands, in the help. */
interface CommandWords {
	readonly check: string;
	readonly generate: string;
	readonly extract: string;
	readonly schema: string;
	readonly validators: string;
	readonly client: string;
	readonly diff: string;
	readonly add: string;
	readonly eject: string;
	readonly "upgrade-formula": string;
	readonly remove: string;
	readonly explain: string;
	readonly diagram: string;
	readonly env: string;
	readonly init: string;
	readonly mcp: string;
	readonly models: string;
	readonly new: string;
	readonly dev: string;
}

/** Every word of the interface. */
export interface Messages {
	readonly usage: string;
	readonly usageArgs: string;
	readonly commands: string;
	readonly globalFlags: string;
	readonly helpFoot: string;
	readonly command: CommandWords;
	readonly flag: {
		readonly plain: string;
		readonly json: string;
		readonly lang: string;
		readonly noMotion: string;
		readonly version: string;
		readonly help: string;
	};
	readonly fields: (n: number) => string;
	readonly uses: (name: string) => string;
	readonly didYouMean: string;
	/** The word before a warning of the spec. */
	readonly warning: string;
	readonly problems: (n: number) => string;
	readonly valid: string;
	readonly took: (ms: number) => string;
	readonly seconds: (s: number) => string;
	readonly status: {
		readonly wrote: string;
		readonly unchanged: string;
		readonly removed: string;
		readonly refused: string;
		readonly stale: string;
	};
	readonly writing: string;
	readonly written: (n: number) => string;
	readonly unchangedCount: (n: number) => string;
	readonly removedCount: (n: number) => string;
	readonly refusedCount: (n: number) => string;
	readonly staleCount: (n: number) => string;
	readonly nothingWritten: string;
	readonly whichAgent: string;
	/** The choice of `init` that sets up every client found. */
	readonly allAgents: string;
	readonly keys: string;
	readonly filter: string;
	readonly noMatch: string;
	readonly cancelled: string;
	readonly unknownCommand: (name: string) => string;
	readonly unknownFlag: (name: string) => string;
	readonly seeHelp: string;
	readonly nextSteps: string;
	readonly ready: (name: string) => string;
	readonly newPackage: {
		readonly whichKind: string;
		readonly kinds: {
			readonly provider: string;
			readonly sink: string;
			readonly service: string;
			readonly property: string;
			readonly formula: string;
		};
		readonly write: (kind: string) => string;
		readonly created: (name: string, dir: string, files: number) => string;
	};
	readonly dev: {
		readonly watching: (files: number) => string;
		readonly changed: string;
		readonly started: string;
		readonly restarted: string;
		readonly exited: (code: string) => string;
		readonly invalid: (n: number) => string;
		readonly upToDate: string;
		readonly stopped: string;
	};
}

const plural = (n: number, one: string, many: string) =>
	`${n} ${n === 1 ? one : many}`;

export const en: Messages = {
	usage: "Usage",
	usageArgs: "<command> [flags]",
	commands: "Commands",
	globalFlags: "Global flags",
	helpFoot: "afora <command> --help for the flags of one command",
	command: {
		check: "validate the spec",
		generate: "write the code (to output.dir, or --out)",
		extract: "print the afora.json of an application",
		schema: "write or check the schema lock",
		validators: "write validators a client can run without @afora/core",
		client: "write a typed client of the use cases",
		diff: "compare the API of two specs or two describe() outputs",
		add: "show what a standard formula gives an entity, then write it",
		eject: "write what a formula gives an entity as declarations",
		"upgrade-formula":
			"show what a new version of a formula changes, then accept it",
		remove: "take a formula out of an entity, and keep its data",
		explain: "list each part of an entity and where it comes from",
		diagram: "print a diagram of the application",
		env: "list the environment variables the spec declares",
		init: "set up an agent for the project",
		mcp: "serve the project to agents over MCP",
		models: "check the models of openRouterModel",
		new: "write a package: provider, sink, service, property or formula",
		dev: "watch the spec: check, generate and restart",
	},
	flag: {
		plain: "no color, no symbols, one fact per line",
		json: "one JSON document, for scripts and agents",
		lang: "language of the interface: en, pt",
		noMotion: "draw the last frame only",
		version: "print the versions",
		help: "print this help",
	},
	fields: (n) => plural(n, "field", "fields"),
	uses: (name) => `uses ${name}`,
	didYouMean: "did you mean",
	warning: "warning",
	problems: (n) => plural(n, "problem", "problems"),
	valid: "valid",
	took: (ms) => `took ${ms}ms`,
	seconds: (s) => `took ${s.toFixed(1)}s`,
	status: {
		wrote: "wrote",
		unchanged: "unchanged",
		removed: "removed",
		refused: "refused",
		stale: "stale",
	},
	writing: "writing",
	written: (n) => `${n} written`,
	unchangedCount: (n) => `${n} unchanged`,
	removedCount: (n) => `${n} removed`,
	refusedCount: (n) => `${n} refused`,
	staleCount: (n) => `${n} stale`,
	nothingWritten: "nothing was written",
	whichAgent: "Which agent do you use?",
	allAgents: "all of these",
	keys: "↑↓ move · type to filter · enter choose · esc cancel",
	filter: "type to filter",
	noMatch: "nothing matches",
	cancelled: "cancelled",
	unknownCommand: (name) => `unknown command "${name}"`,
	unknownFlag: (name) => `unknown flag "${name}"`,
	seeHelp: "afora --help lists the commands",
	nextSteps: "Next steps",
	ready: (name) => `${name} is ready`,
	newPackage: {
		whichKind: "Which kind of package?",
		kinds: {
			provider: "a store for repositories",
			sink: "serves an output over HTTP",
			service: "a client of a system outside the application",
			property: "a value with its own rules",
			formula: "keys, use cases and routes an entity gets by name",
		},
		write: (kind) => `write the ${kind} template`,
		created: (name, dir, files) => `Created ${name} in ${dir}: ${files} files.`,
	},
	dev: {
		watching: (files) => `watching ${plural(files, "file", "files")}`,
		changed: "changed",
		started: "started",
		restarted: "restarted",
		exited: (code) => `the command exited (${code})`,
		invalid: (n) => `invalid (${plural(n, "problem", "problems")})`,
		upToDate: "Everything is up to date.",
		stopped: "stopped",
	},
};

export const pt: Messages = {
	usage: "Uso",
	usageArgs: "<comando> [flags]",
	commands: "Comandos",
	globalFlags: "Opções globais",
	helpFoot: "afora <comando> --help mostra as flags de um comando",
	command: {
		check: "valida a especificação",
		generate: "escreve o código (em output.dir, ou --out)",
		extract: "imprime o afora.json de uma aplicação",
		schema: "escreve ou confere o lock do schema",
		validators: "escreve validadores que um cliente roda sem @afora/core",
		client: "escreve um cliente tipado dos casos de uso",
		diff: "compara a API de duas especificações ou de duas saídas de describe()",
		add: "mostra o que uma fórmula padrão dá a uma entidade e depois escreve",
		eject: "escreve como declarações o que uma fórmula dá a uma entidade",
		"upgrade-formula":
			"mostra o que uma nova versão de uma fórmula muda e depois a aceita",
		remove: "tira uma fórmula de uma entidade e mantém os dados dela",
		explain: "lista cada parte de uma entidade e de onde ela vem",
		diagram: "imprime um diagrama da aplicação",
		env: "lista as variáveis de ambiente que a especificação declara",
		init: "configura um agente para o projeto",
		mcp: "serve o projeto a agentes via MCP",
		models: "confere os modelos de openRouterModel",
		new: "escreve um pacote: provider, sink, service, property ou formula",
		dev: "vigia a especificação: valida, gera e reinicia",
	},
	flag: {
		plain: "sem cor, sem símbolos, um fato por linha",
		json: "um documento JSON, para scripts e agentes",
		lang: "idioma da interface: en, pt",
		noMotion: "desenha só o último quadro",
		version: "imprime as versões",
		help: "imprime esta ajuda",
	},
	fields: (n) => plural(n, "campo", "campos"),
	uses: (name) => `usa ${name}`,
	didYouMean: "você quis dizer",
	warning: "aviso",
	problems: (n) => plural(n, "problema", "problemas"),
	valid: "válida",
	took: (ms) => `levou ${ms}ms`,
	seconds: (s) => `levou ${s.toFixed(1).replace(".", ",")}s`,
	status: {
		wrote: "escrito",
		unchanged: "inalterado",
		removed: "removido",
		refused: "recusado",
		stale: "desatualizado",
	},
	writing: "escrevendo",
	written: (n) => plural(n, "escrito", "escritos"),
	unchangedCount: (n) => plural(n, "inalterado", "inalterados"),
	removedCount: (n) => plural(n, "removido", "removidos"),
	refusedCount: (n) => plural(n, "recusado", "recusados"),
	staleCount: (n) => plural(n, "desatualizado", "desatualizados"),
	nothingWritten: "nada foi escrito",
	whichAgent: "Qual agente você usa?",
	allAgents: "todos estes",
	keys: "↑↓ mover · digite para filtrar · enter escolher · esc cancelar",
	filter: "digite para filtrar",
	noMatch: "nenhum resultado",
	cancelled: "cancelado",
	unknownCommand: (name) => `comando desconhecido "${name}"`,
	unknownFlag: (name) => `opção desconhecida "${name}"`,
	seeHelp: "afora --help lista os comandos",
	nextSteps: "Próximos passos",
	ready: (name) => `${name}: tudo pronto`,
	newPackage: {
		whichKind: "Que tipo de pacote?",
		kinds: {
			provider: "um armazenamento para repositórios",
			sink: "serve uma saída por HTTP",
			service: "um cliente de um sistema fora da aplicação",
			property: "um valor com regras próprias",
			formula: "chaves, casos de uso e rotas que uma entidade ganha pelo nome",
		},
		write: (kind) => `escrever o template ${kind}`,
		created: (name, dir, files) =>
			`${name} criado em ${dir}: ${files} arquivos.`,
	},
	dev: {
		watching: (files) => `vigiando ${plural(files, "arquivo", "arquivos")}`,
		changed: "alterado",
		started: "iniciado",
		restarted: "reiniciado",
		exited: (code) => `o comando terminou (${code})`,
		invalid: (n) => `inválida (${plural(n, "problema", "problemas")})`,
		upToDate: "Tudo está em dia.",
		stopped: "parado",
	},
};

/** The words of a language. */
export const messagesOf = (language: Language): Messages =>
	language === "pt" ? pt : en;

/** `pt_BR.UTF-8`, `pt-PT`, `pt` give pt; `C` and `POSIX` say nothing (undefined); any other language gives en. */
export function languageOf(tag: string | undefined): Language | undefined {
	if (!tag) return undefined;
	const head = tag
		.trim()
		.toLowerCase()
		.split(/[_.@-]/)[0];
	if (!head || head === "c" || head === "posix") return undefined;
	return head === "pt" ? "pt" : "en";
}

/**
 * The language of the interface: `--lang`, then `AFORA_LANG`, then
 * `LC_ALL` and `LC_MESSAGES` (set on purpose), then the language of the
 * machine (on macOS the first of `AppleLanguages`, which the `LANG` of a
 * terminal often does not follow), then `LANG`. English otherwise.
 * `machine` is asked only when nothing before it answers.
 */
export function detectLanguage(
	flag: string | undefined,
	env: Readonly<Record<string, string | undefined>> = {},
	machine?: () => string | undefined,
): Language {
	for (const tag of [flag, env.AFORA_LANG, env.LC_ALL, env.LC_MESSAGES]) {
		const language = languageOf(tag);
		if (language) return language;
	}
	return languageOf(machine?.()) ?? languageOf(env.LANG) ?? "en";
}
