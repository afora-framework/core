# Changelog

## 27.2.0-beta.7 — 2026-12-28

- The first version, experimental: `localEmbedder`, an `Embedder` of `@afora/rag` that runs `Xenova/multilingual-e5-small` (or a model you pin) with Transformers.js, an optional peer; the model is downloaded only when asked (`download()`, `afora-embed-local download`), its files checked by hash, and an offline run fails with what to do (#398).
- `ollamaEmbedder`, in `@afora/embed-local/ollama`, an `Embedder` over a server of Ollama (#398).
- Catalog builders in `./std`, so that an `afora.json` names the package (#398).
- `"query: "` and `"passage: "` for an E5 model, named in the embedder's `name`; `queryPrefix` and `documentPrefix` for Ollama (#398).
