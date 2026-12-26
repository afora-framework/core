import { describe, it } from "bun:test";
import { wsHub } from "../src/index";
import { hubContract } from "../src/testing";

hubContract(
	{ describe, it },
	{ name: "wsHub", create: () => ({ hub: wsHub() }) },
);
