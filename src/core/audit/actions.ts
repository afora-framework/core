/** The actions of a repository that write. */
export const WRITE_ACTIONS: ReadonlySet<unknown> = new Set([
	"create",
	"update",
	"delete",
	"restore",
	"increment",
	"patch",
	"patchMany",
	"incrementMany",
	"deleteMany",
]);
