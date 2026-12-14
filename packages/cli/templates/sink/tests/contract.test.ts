import { describe, expect, it } from "bun:test";
import { httpProviderContract } from "@afora/core/testing";
import { type AforaTemplateServer, aforaTemplateSink } from "../src/index.js";

// The contract every sink that serves HTTP keeps: routes, statuses, input
// validation, problem bodies, access and the documents it serves.
httpProviderContract<AforaTemplateServer>(
	"aforaTemplate",
	{
		sink: (options, hooks) => aforaTemplateSink(options, hooks),
		fetch: (server, request) => server.fetch(request),
	},
	{ describe, it, expect },
);
