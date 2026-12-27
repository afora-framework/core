import { describe, expect, it } from "bun:test";
import { memoryQueue, queueContract } from "../experimental";
import { inMemoryProvider } from "../index";

describe("the database (#488)", () => {
	queueContract(
		{ describe, it, expect },
		{ provider: () => inMemoryProvider() },
	);
});

describe("memoryQueue (#488)", () => {
	queueContract(
		{ describe, it, expect },
		{ backend: () => memoryQueue({ heldFor: 400, maxBytes: 4096 }) },
	);
});

describe("memoryQueue with unique keys and a short delay (#488)", () => {
	queueContract(
		{ describe, it, expect },
		{
			backend: () =>
				memoryQueue({ heldFor: 400, uniqueKeys: true, maxDelay: 60_000 }),
		},
	);
});
