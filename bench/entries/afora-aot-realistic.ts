import { Everything } from "../aot/realistic/generated/everything.ts";
import { raw } from "./input.ts";

export const result = Everything.safeParse(raw);
