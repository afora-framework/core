/** An access that asks for a signed in caller, whose id is `userId` of the context. */
export const CALLER = { context: { userId: "subject" } } as const;
