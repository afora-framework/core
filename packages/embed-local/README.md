# @afora/embed-local

Embedders for [`@afora/rag`](https://github.com/afora-framework/core/tree/main/packages/rag#readme) that run on your machine, with no API key. **Experimental.**

## What an install does

[`@huggingface/transformers`](https://github.com/huggingface/transformers.js) is an optional peer dependency: you install it, and it is loaded when a model is first used. This package declares no install script. The peer brings native packages, so here is what each does, for `@huggingface/transformers` 4.3.2:

- **`onnxruntime-node` 1.30.0 has a `postinstall`.** Read, not run: its script downloads files the npm package does not carry, which in its list are only the CUDA libraries for Linux x64. So **npm on Linux x64 downloads GPU libraries** unless you set `ONNXRUNTIME_NODE_INSTALL=skip`. The CPU files are in the package.
- **`protobufjs` has a `postinstall`** that only prints a warning about version ranges. Read, not run.
- **`sharp` 0.35 has no install script.**
- **Bun runs no dependency script unless you trust it.** Run on macOS arm64: `bun add` blocked both scripts, and the embedder worked without them. Neither package is in Bun's default trusted list.

It is large: 473 MB of `node_modules` on macOS arm64, of which `onnxruntime-node` is 288 MB and `onnxruntime-web` 141 MB.
