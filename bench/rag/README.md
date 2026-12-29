# Retrieval over the docs

`bun run bench:rag` asks where the page that answers a question ranks in four searches of the docs that `@afora/mcp` ships, and writes [RESULTS.md](RESULTS.md). It runs on the machine: the model is that of `@afora/embed-local`, nothing is downloaded and no API is called. CI does not run it; it checks the questions (`packages/rag/tests/bench-questions.test.ts`).

## The questions

`questions.json` has 40, written from reading the pages and before any search was run: 20 of kind `exact`, with the name the page uses, and 20 of kind `paraphrase`, which share no content word with the title and headings of their pages. `reviewed` says whether the person who maintains afora has read them.

## What is compared

| Search | What it is |
| --- | --- |
| (a) | `afora_docs({ search })`, with the whole question as the term: it looks for that text in the lines of the pages, and answers 3 pages and the names of 7 more. |
| (b) | The vectors of the chunks alone, one chunk per heading. |
| (c) | `hybridRetriever`: the fusion of (b) and (d), what `afora_search` does with an embedder. |
| (d) | `lexicalRanker` alone, BM25 over the same chunks, what `afora_search` does without one. |

(b), (c) and (d) rank 25 chunks, the most an answer of `afora_search` holds. A page is hit when any of its chunks ranks, and the chunks of one page count once. A ranking is read 10 pages deep: hit@1, hit@5, and MRR, which is 0 past the 10th.

## The rule

Committed before the first run. Hybrid is the default of `afora_search` when both hold:

1. at hit@5 it has at least 4 questions (10 points) more than the better of (a) and (d), told apart by hit@5, (d) on a tie;
2. of the questions of kind `exact` that this baseline hits at 5, it misses at 5 no more than 1.

Else the default is lexical. The questions, the weights and the model are not changed after the first run. A bug found in the script is fixed, said here and in the pull request, with both runs.

## Reading the result

The first run is that of [RESULTS.md](RESULTS.md), on the docs as of the commit that added the script; the pages that now tell its result were written after, so a later run ranks over slightly other text. It was the only run: no bug was found in the script, and nothing was tuned after it. The default is lexical.

What limits it: one set of 40 questions, in English, written by one author and waiting for the review of the maintainer; one small local model, which cuts a text past 512 tokens; the documentation alone, not the declarations of a project. (a) finds nothing here because it looks for the whole question as text in a line, which is not how its description asks to be used (a word, not a sentence).

## Running it

The model, about 135 MB, and Transformers.js, which has a lockfile of its own, are installed once:

```bash
(cd packages/embed-local/model && bun install --frozen-lockfile --ignore-scripts)
mkdir -p packages/embed-local/node_modules/@huggingface
ln -s "$PWD/packages/embed-local/model/node_modules/@huggingface/transformers" packages/embed-local/node_modules/@huggingface/transformers
bun packages/embed-local/src/bin.ts download
bun run bench:rag
```
