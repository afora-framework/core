import { createTRPCClient, httpBatchLink } from "@trpc/client";
import type { Router } from "./trpc";

export const client = createTRPCClient<Router>({
	links: [httpBatchLink({ url: "https://api.example.com/trpc" })],
});

// const { todo } = await client.addTodo.mutate({ title: "Buy milk", slug: "buy-milk" });
