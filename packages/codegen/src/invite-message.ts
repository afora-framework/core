/** `{word}` or `{word.key}`: what a message may name, right or wrong. */
export const PLACEHOLDER = /\{([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?\}/g;

/** Whether the message of a `teamInviteSend` says something of who invites. */
export const namesInviter = ({
	subject,
	text,
}: Readonly<Record<string, unknown>>): boolean =>
	[subject, text].some(
		(value) =>
			typeof value === "string" &&
			[...value.matchAll(PLACEHOLDER)].some(
				([, word, key]) => word === "inviter" && key !== undefined,
			),
	);
