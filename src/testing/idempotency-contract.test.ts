import { describe, expect, it } from "bun:test";
import { recorded } from "../../tests/support/record";
import { inMemoryProvider } from "../index";
import { idempotencyContract } from "./idempotency-contract";

idempotencyContract(recorded("memory", { describe, it, expect }), () =>
	inMemoryProvider(),
);
