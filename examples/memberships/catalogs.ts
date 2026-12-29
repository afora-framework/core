import { stages as http } from "@afora/hono";
import { stages as socket } from "@afora/ws";

/** What `afora generate` reads to resolve the sinks afora.json names. */
export const stages = [...http, ...socket];
