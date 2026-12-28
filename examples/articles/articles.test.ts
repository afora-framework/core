import { expect, test } from "bun:test";
import { inMemoryVectorStore } from "@afora/rag/experimental";
import { fakeEmbedder } from "@afora/rag/testing";
import { articlesApp } from "./src/app";

test("an article is found by what it says, and only while it is published (#402)", async () => {
	const App = articlesApp(fakeEmbedder(), inMemoryVectorStore());
	const { item } = await App.commands.Content.run("create", {
		title: "Refunds",
		body: "A refund returns within five days.",
		status: "published",
	});
	await App.commands.Content.run("create", {
		title: "Shipping",
		body: "Parcels leave daily.",
		status: "draft",
	});
	await App.deliveries.drain();

	const sources = () =>
		App.commands.Reading.run("sources", { question: "refund days" });
	expect(await sources()).toEqual({ titles: ["Refunds"] });

	await App.commands.Content.run("update", { id: item.id, status: "draft" });
	await App.deliveries.drain();
	expect(await sources()).toEqual({ titles: [] });
});
