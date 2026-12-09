import { Flat } from "../aot/generated/flat.ts";
import { raw } from "./input.ts";

export const result = Flat.safeParse(raw);
