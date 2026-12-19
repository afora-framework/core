import { describe, expect, it } from "bun:test";
import { inMemoryProvider } from "../index";
import { deliveryContract } from "./delivery-contract";

deliveryContract({ describe, it, expect }, () => inMemoryProvider());
