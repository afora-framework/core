import { chatToolsOf } from "@afora/ai/chat";
import { App } from "./domain";

/** The operations of `Assistant`, for the caller of each message. */
export const chatTools = chatToolsOf(() => App.outputs.Assistant.build());
