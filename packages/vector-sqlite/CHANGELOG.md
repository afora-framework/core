# Changelog

## 27.2.0-beta.7 — 2026-12-28

- The first version, experimental: `sqliteVectorStore`, a `VectorStore` of `@afora/rag` in a SQLite file with the `sqlite-vec` extension, on `bun:sqlite` and `node:sqlite` (Node 22.13 or later), with an exact search inside the filter (#398).
- Catalog builders in `./std`, so that an `afora.json` names the package (#398).
- `ids(filter, { after, limit })`, the ids that pass a filter, a page at a time (#398).
