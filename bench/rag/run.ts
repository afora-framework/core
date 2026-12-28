/**
 * `bun run bench:rag` (#401): where the pages that answer the questions of
 * `questions.json` rank in four searches of the docs. It runs on the machine
 * and downloads nothing. CI does not run it.
 *
 * With `--questions <file>`, another set is run and the report is printed, not
 * written over `RESULTS.md`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
	localEmbedder,
	ModelNotDownloaded,
} from "../../packages/embed-local/src/index";
import { docChunksOf } from "../../packages/mcp/src/doc-chunks";
import { docsLibrary, pageNameOf } from "../../packages/mcp/src/docs";
import type { Project } from "../../packages/mcp/src/spec-file";
import { aforaDocsTool } from "../../packages/mcp/src/tools/docs";
import {
	applyIndex,
	hybridRetriever,
	inMemoryVectorStore,
	lexicalRanker,
	planIndex,
} from "../../packages/rag/src/experimental";
import { DEPTH, decide, type Outcome, pagesOfRanking, scoresOf } from "./rule";

/** The most hits an answer of `afora_search` can have. */
const LIMIT = 25;
const root = join(import.meta.dir, "../..");

const MODES = {
	docs: "(a) `afora_docs({ search })`",
	vectors: "(b) vectors only",
	hybrid: "(c) hybrid",
	lexical: "(d) `lexicalRanker`",
} as const;
type Mode = keyof typeof MODES;

interface Question {
	readonly id: string;
	readonly question: string;
	readonly pages: readonly string[];
	readonly kind: Outcome["kind"];
}

const { values } = parseArgs({ options: { questions: { type: "string" } } });
const file = values.questions ?? join(import.meta.dir, "questions.json");
const { reviewed, questions } = JSON.parse(readFileSync(file, "utf8")) as {
	reviewed: boolean;
	questions: Question[];
};

const embedder = localEmbedder({
	cacheDir: process.env.AFORA_EMBED_MODEL_DIR,
});
try {
	await embedder.embed(["ready?"], { as: "query" });
} catch (error) {
	const { message, details } = error as Error & {
		details?: { folder?: string; command?: string; reason?: string };
	};
	console.error(
		error instanceof ModelNotDownloaded
			? `bench:rag needs the model of the embedder, which is not on disk (${details?.folder}).\nIt downloads nothing by itself. Download it, about 135 MB, with:\n  bun packages/embed-local/src/bin.ts download`
			: `bench:rag could not run the model: ${details?.reason ?? message}\nTransformers.js is installed apart, as the embed-model job of ci.yml does:\n  (cd packages/embed-local/model && bun install --frozen-lockfile --ignore-scripts)\n  mkdir -p packages/embed-local/node_modules/@huggingface\n  ln -s "$PWD/packages/embed-local/model/node_modules/@huggingface/transformers" packages/embed-local/node_modules/@huggingface/transformers`,
	);
	process.exit(1);
}

const library = docsLibrary();
const chunks = docChunksOf(library);
const names = new Set(library.pages.map((page) => page.name));
for (const { id, pages } of questions) {
	for (const page of pages) {
		if (!names.has(pageNameOf(page) ?? "")) {
			throw new Error(`${id}: ${page} is not a page the server searches`);
		}
	}
}

// the vectors of the docs, built as `afora_search` builds its index
console.error(`Embedding ${chunks.length} chunks of the docs...`);
const store = inMemoryVectorStore();
const plan = await planIndex({ chunks, embedder });
const index = await applyIndex(plan, { embedder, save: async () => {} });
await store.claim({
	embedder: embedder.name,
	dimensions: embedder.dimensions,
});
await store.upsert(
	index.chunks.flatMap(({ id, vector }) =>
		vector ? [{ id, vector, metadata: {} }] : [],
	),
);

const pageOfChunk = new Map(
	chunks.map((chunk) => [chunk.id, chunk.source?.file ?? ""]),
);
const pagesOf = (hits: readonly { id: string }[]) =>
	hits.map(({ id }) => pageOfChunk.get(id) as string);
const lexical = lexicalRanker(chunks);
const hybrid = hybridRetriever({ chunks, embedder, store });

/** The pages each search ranks for a question, best first. */
async function rankingsOf(query: string): Promise<Record<Mode, string[]>> {
	const answer = (await aforaDocsTool.handle(
		{ search: query },
		{} as Project,
	)) as { pages: { name: string }[]; more?: string[] };
	const [vector] = await embedder.embed([query], { as: "query" });
	return {
		docs: [...answer.pages.map(({ name }) => name), ...(answer.more ?? [])],
		vectors: pagesOf(await store.search(vector as number[], { limit: LIMIT })),
		hybrid: pagesOf(await hybrid.retrieve(query, { limit: LIMIT })),
		lexical: pagesOf(lexical.rank(query, { limit: LIMIT })),
	};
}

const modes = Object.keys(MODES) as Mode[];
const outcomes: Record<Mode, Outcome[]> = {
	docs: [],
	vectors: [],
	hybrid: [],
	lexical: [],
};
for (const { id, kind, question, pages } of questions) {
	const expected = new Set(pages.map((page) => pageNameOf(page)));
	const rankings = await rankingsOf(question);
	for (const mode of modes) {
		const at = pagesOfRanking(rankings[mode]).findIndex((page) =>
			expected.has(page),
		);
		outcomes[mode].push({ id, kind, rank: at < 0 ? undefined : at + 1 });
	}
}

function table(kind?: Outcome["kind"]): string {
	const rows = modes.map((mode) => {
		const { questions: of, hit1, hit5, mrr } = scoresOf(outcomes[mode], kind);
		const share = (hits: number) =>
			`${hits}/${of} (${Math.round((hits / of) * 100)}%)`;
		return `| ${MODES[mode]} | ${share(hit1)} | ${share(hit5)} | ${mrr.toFixed(3)} |`;
	});
	return [
		"| Search | hit@1 | hit@5 | MRR |",
		"| --- | --- | --- | --- |",
		...rows,
	].join("\n");
}

const { mode, baseline, gain, exactLost } = decide(outcomes);
const version = (
	JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
		version: string;
	}
).version;
const [model, revision, ...rest] = embedder.name.split(/[@:]/);
const missed = questions
	.map((question, at) => ({ question, at }))
	.filter(({ at }) =>
		modes.every((each) => (outcomes[each][at]?.rank ?? DEPTH + 1) > 5),
	);

const report = `# Retrieval over the docs

Generated by \`bun run bench:rag\`; do not edit by hand. The questions, how it is measured and the rule are in [README.md](README.md).

- afora ${version}, ${new Date().toISOString().slice(0, 10)}, Bun ${Bun.version}
- Model: \`${model}\`, revision \`${revision}\`, ${rest.join(", ")}
- ${questions.length} questions over ${chunks.length} chunks of ${library.pages.length} pages; reviewed by a person: ${reviewed ? "yes" : "not yet"}

## All questions

${table()}

## Paraphrase

${table("paraphrase")}

## Exact

${table("exact")}

## Decision

**\`${mode}\`** is the default of \`afora_search\`. The better baseline at hit@5 is ${MODES[baseline as Mode]}; at 5 the hybrid has ${Math.abs(gain)} ${gain < 0 ? "fewer" : "more"} than it (4 more are needed), and misses at 5 ${exactLost.length} exact questions that it hits (1 is allowed)${exactLost.length ? `: ${exactLost.join(", ")}` : ""}.

## Rank of the first expected page

\`-\`: not among the first ${DEPTH} pages.

| Id | ${modes.map((each) => MODES[each].slice(0, 3)).join(" | ")} |
| --- | ${modes.map(() => "---").join(" | ")} |
${questions.map(({ id }, at) => `| ${id} | ${modes.map((each) => outcomes[each][at]?.rank ?? "-").join(" | ")} |`).join("\n")}

## Missed at 5 by every search

${missed.length ? missed.map(({ question: { id, question, pages } }) => `- ${id} "${question}" (${pages.join(", ")})`).join("\n") : "None."}
`;

if (values.questions) console.log(report);
else {
	writeFileSync(join(import.meta.dir, "RESULTS.md"), report);
	console.log(report);
}
