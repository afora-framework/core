import { describe, expect, it } from "bun:test";
import { executorContract } from "../../src/testing";
import { nodeExecutor } from "./node-executor";

executorContract({ describe, it, expect }, () => nodeExecutor(), {
	name: "an executor over Node, written for the tests",
});
