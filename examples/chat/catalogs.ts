// What a project that installs the packages does not write: the generator reads
// it from their package.json. This one takes them from the repository.
import { stages as hono } from "@afora/hono";
import ai from "../../packages/ai/package.json" with { type: "json" };

export const formulas = ai.afora.formulas;
export const services = ai.afora.services;
export const stages = [...ai.afora.stages, ...hono];
