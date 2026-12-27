import { describe, expect, it } from "bun:test";
import { inMemoryProvider } from "../index";
import { auditContract } from "./audit-contract";

auditContract({ describe, it, expect }, () => inMemoryProvider());
