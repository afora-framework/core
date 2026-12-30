/** A peer of `child.ts` that says it started and then answers nothing. */
process.on("message", () => {});
process.send?.({ url: "http://localhost:1/" });
