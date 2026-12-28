import {
	type Chunk,
	hybridRetriever,
	inMemoryVectorStore,
} from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";

const chunks: Chunk[] = [
	{
		id: "password",
		kind: "property",
		name: "Password",
		text: "Stored hashed, masked in logs.",
		refs: [],
	},
	{
		id: "slug",
		kind: "property",
		name: "Slug",
		text: "A readable part of a URL.",
		refs: [],
	},
];
const embedder = fakeEmbedder(); // for tests: give your model's in an application
const store = inMemoryVectorStore();
await store.claim({ embedder: embedder.name, dimensions: embedder.dimensions });
const vectors = await embedder.embed(chunks.map((chunk) => chunk.text));
await store.upsert(
	chunks.map(({ id }, at) => ({ id, vector: vectors[at] ?? [], metadata: {} })),
);
const retriever = hybridRetriever({ embedder, store, chunks });
const [hit] = await retriever.retrieve("keep a password out of the logs");
console.log(hit?.chunk.name); // Password
