import { describe, expect, it } from "bun:test";
import { providerContract } from "@afora/core/testing";
import { aforaTemplateProvider } from "../src/index.js";

// The contract every repository provider keeps: inserts, queries, unique
// keys and soft deletion, and the groups of each capability it declares.
providerContract({ describe, it, expect }, () => aforaTemplateProvider());
