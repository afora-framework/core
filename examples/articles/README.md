# Articles

Articles found by what they say, with the formula `retrievable` of [`@afora/rag`](../../packages/rag/README.md): [`src/app.ts`](src/app.ts) declares which texts are searched, and a use case asks for the closest articles. Experimental.

```sh
bun install
bun test
```

The test uses the fake embedder, which needs no key and no network: it only tells that two texts share words. An application gives the services `embedder` and `vectorStore` its own.

Its guide is [Retrieval](../../docs/rag.md).
