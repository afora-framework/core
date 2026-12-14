import { describe, expect, it } from "bun:test";
import { serviceContract } from "@afora/core/testing";
import {
	type AforaTemplateClient,
	aforaTemplateService,
} from "../src/index.js";

// The contract of a service: the cases of its kind, run on a fresh value,
// errors of the layer `service`, and the catalog name it is made under.
serviceContract<AforaTemplateClient>(
	{ describe, it, expect },
	{
		name: "aforaTemplate",
		use: "aforaTemplate",
		create: aforaTemplateService(),
		cases: [
			{
				name: "gives back what was stored",
				async run(store, expect) {
					await store.set("greeting", "hello");
					expect(await store.get("greeting")).toBe("hello");
				},
			},
			{
				name: "gives undefined for a key never stored",
				async run(store, expect) {
					expect(await store.get("missing")).toBe(undefined);
				},
			},
		],
		failure: (store) => store.get(""),
	},
);
