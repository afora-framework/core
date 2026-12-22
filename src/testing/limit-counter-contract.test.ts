import { describe, expect, it } from "bun:test";
import { memoryCounter } from "../core/limits/counter";
import { limitCounterContract } from "./limit-counter-contract";

limitCounterContract({ describe, it, expect }, () => memoryCounter());
