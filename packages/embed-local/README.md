# @afora/embed-local

Embedders for [`@afora/rag`](https://github.com/afora-framework/core/tree/main/packages/rag#readme) that run on your machine, with no API key. **Experimental:** the port it implements, `Embedder`, is in `@afora/rag/experimental`, and both may change in any release.

```bash
bun add @afora/core @afora/rag @afora/embed-local @huggingface/transformers
# or: npm install @afora/core @afora/rag @afora/embed-local @huggingface/transformers
```

```bash
bunx --no-install afora-embed-local download   # about 135 MB, once
```

```ts
import { localEmbedder } from "@afora/embed-local";

const embedder = localEmbedder(); // offline: nothing is downloaded here
const [vector] = await embedder.embed(["como guardar uma senha"]);
console.log(vector?.length, embedder.dimensions); // 384 384
```

## The model

| What       | Value                                                                                                                                                            |
| ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Model      | [`Xenova/multilingual-e5-small`](https://huggingface.co/Xenova/multilingual-e5-small), 8-bit weights                                                             |
| Revision   | `761b726dd34fb83930e26aab4e9ac3899aa1fa78`                                                                                                                       |
| Dimensions | 384                                                                                                                                                              |
| Download   | 135 MB: `onnx/model_quantized.onnx` 118 MB, `tokenizer.json` 17 MB, and three small files                                                                        |
| License    | MIT, as declared by [`intfloat/multilingual-e5-small`](https://huggingface.co/intfloat/multilingual-e5-small). The ONNX copy by Xenova declares none of its own. |

## When it downloads

Only when you ask: `download()`, the command above, or the first `embed` of an embedder made with `offline: false`. The default is `offline: true`, and an `embed` without the files fails with `ModelNotDownloaded`, which says what to run. Once the files are there, nothing is asked of the network.

The files go to `$XDG_CACHE_HOME/afora/models`, or `~/.cache/afora/models`; `cacheDir` and `--cache-dir` choose another folder. Those of the default model are checked against SHA-256 hashes that the package carries, when downloaded and each time the model is loaded: a file that differs is `ModelFileMismatch`.

## Options

`localEmbedder({ model, revision, cacheDir, offline })`. Another model of the Hub needs its `revision`, the 40 digits of a commit, so that what is downloaded does not change under you:

```bash
bunx --no-install afora-embed-local download --model owner/name --revision <commit>
```

It must have `onnx/model_quantized.onnx`, `config.json`, `tokenizer.json` and `tokenizer_config.json`. Its files are checked against the hashes the Hub lists for that commit, kept beside them. Its `dimensions` are read from `config.json`, so they are known after the download.

## How it embeds

- The vector of a text is the mean of its tokens, at length 1. A model that wants another pooling is not supported.
- **An E5 model gets `"query: "` before every text,** those of the index and those asked alike: the port does not say which is which. The model card asks for `"query: "` and `"passage: "` in retrieval, so results may be a little worse than with both.
- **One text runs at a time.** With 8-bit weights, a text in a batch gets another vector than on its own (a cosine distance of 0.002 to 0.011 in our measure), and this keeps them the same. Measured on an Apple M2 with other work running: about 110 texts per second for texts of 5 to 120 words (batches of 32 gave about 80), and 470 for texts of 10 words (batches gave 830).
- A text past 512 tokens is cut there.

## In an `afora.json`

The catalog of `@afora/embed-local/std` (also the `"afora"` field of the package.json) names `localEmbedder` and `ollamaEmbedder` as services, with their options as JSON:

```json afora:services
"embedder": { "use": "localEmbedder", "options": { "offline": true } }
```

```bash
afora generate --services @afora/embed-local/std
```

## Ollama

For a server of [Ollama](https://ollama.com) that you run. No peer is needed.

```ts
import { ollamaEmbedder } from "@afora/embed-local/ollama";

const embedder = ollamaEmbedder({ model: "all-minilm", dimensions: 384 });
```

`ollamaEmbedder({ model, dimensions, baseUrl, timeoutMs })`: `dimensions` is that of the model, since a store asks for it before any text; `baseUrl` is `http://127.0.0.1:11434` by default. The texts are sent as they are, 32 to a request, to `<baseUrl>/api/embed`. A redirect is refused, an answer of more than 32 MB is cut off, and any failure is `EmbeddingRequestFailed`. The `name` is `ollama:<model>`: rebuild the index if you pull another model under the same name. It was tested against a local fake server, not against Ollama.

## What an install does

[`@huggingface/transformers`](https://github.com/huggingface/transformers.js) is an optional peer dependency: you install it, and it is loaded when a model is first used. This package declares no install script. The peer brings native packages, so here is what each does, for `@huggingface/transformers` 4.3.2:

- **`onnxruntime-node` 1.30.0 has a `postinstall`.** Read, not run: its script downloads files the npm package does not carry, which in its list are only the CUDA libraries for Linux x64. So **npm on Linux x64 downloads GPU libraries** unless you set `ONNXRUNTIME_NODE_INSTALL=skip`. The CPU files are in the package.
- **`protobufjs` has a `postinstall`** that only prints a warning about version ranges. Read, not run.
- **`sharp` 0.35 has no install script.**
- **Bun runs no dependency script unless you trust it.** Run on macOS arm64: `bun add` blocked both scripts, and the embedder worked without them. Neither package is in Bun's default trusted list.

It is large: 473 MB of `node_modules` on macOS arm64, of which `onnxruntime-node` is 288 MB and `onnxruntime-web` 141 MB.
