import { clientOf, fetchTransport } from "@afora/core/client";
import { AddTodo } from "./todos.contract";

export const api = clientOf(
	{ AddTodo },
	{ transport: fetchTransport({ baseUrl: "https://api.example.com" }) },
);

// const { todo } = await api.AddTodo({ title: "Buy milk", slug: "buy-milk" });
