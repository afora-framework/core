import { blueprintOf } from "../../src/index.ts";

const B = blueprintOf((ctx) => ({ name: ctx.string }));

export const result = B.safeParse({ name: "a" });
