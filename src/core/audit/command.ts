const audited = new WeakSet<object>();

/** Notes that `command` is one of an application with an audit log, whose entries name its operations. @internal */
export function markAuditedCommand(command: object): void {
	audited.add(command);
}

/** Whether the calls of `command` tell the audit log which operation they are. @internal */
export const isAuditedCommand = (command: object): boolean =>
	audited.has(command);
