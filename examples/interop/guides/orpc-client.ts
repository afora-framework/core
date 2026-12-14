import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { ContractRouterClient } from "@orpc/contract";
import type { contract } from "./orpc";

export const client: ContractRouterClient<typeof contract> = createORPCClient(
	new RPCLink({ url: "https://api.example.com/rpc" }),
);

// const { todo } = await client.addTodo({ title: "Buy milk", slug: "buy-milk" });
