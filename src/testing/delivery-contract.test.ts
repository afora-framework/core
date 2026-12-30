import { describe, expect, it } from "bun:test";
import { recorded } from "../../tests/support/record";
import { inMemoryProvider } from "../index";
import { deliveryContract } from "./delivery-contract";

deliveryContract(recorded("memory", { describe, it, expect }), () =>
	inMemoryProvider(),
);
