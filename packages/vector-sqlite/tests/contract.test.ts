import { afterAll, describe, expect, it } from "bun:test";
import { join } from "node:path";
import { vectorStoreContract } from "@afora/rag/testing";
import { sqliteVectorStore } from "@afora/vector-sqlite";
import { removeTemporaryFolders, temporaryFolder } from "./setup";

afterAll(removeTemporaryFolders);

vectorStoreContract(
	{ describe, it, expect },
	() => sqliteVectorStore({ path: join(temporaryFolder(), "vectors.db") }),
	{ name: "sqliteVectorStore on Bun (#398)" },
);
