import { describe, expect, it } from "bun:test";
import { inMemoryProvider } from "../index";
import { idempotencyContract } from "./idempotency-contract";

idempotencyContract({ describe, it, expect }, () => inMemoryProvider());
