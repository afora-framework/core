import { wsHub } from "@afora/ws";

/** Who follows which topic, and where the events of memberships are published. */
export const hub = wsHub();
