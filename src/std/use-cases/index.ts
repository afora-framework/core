import { useCaseCatalogOf } from "../../core/use-case/plugin-catalog";
import type { IUseCaseCatalog } from "../../core/use-case/types/plugin.interface";
import { apiKeyCreate, apiKeyRevoke } from "./api-key";
import { auditLog, auditOf } from "./audit";
import { changePassword, login, logout, refresh, register } from "./auth";
import { create, delete_, get, list, restore, update } from "./crud";
import { emailLinkFinish, emailLinkSend, emailLinkStart } from "./email-link";
import { export_, exportRun } from "./export";
import { import_, importRun } from "./import";
import {
	archive,
	publish,
	tag,
	unarchive,
	unpublish,
	untag,
} from "./lifecycle";
import { oauthCallback, oauthLink, oauthLinkStart, oauthStart } from "./oauth";
import {
	passwordResetFinish,
	passwordResetSend,
	passwordResetStart,
} from "./password-reset";
import { report } from "./report";
import { search } from "./search";
import {
	loginVerify,
	totpConfirm,
	totpRecovery,
	totpStart,
	totpStop,
} from "./second-factor";
import { sessionList, sessionRevoke, sessionRevokeAll } from "./sessions";
import { teamCreate, teamRemove, teamRole } from "./team";
import {
	teamInvitations,
	teamInvite,
	teamInviteSend,
	teamJoin,
} from "./team-invite";
import { transferStatus } from "./transfer-status";
import type { StdUseCasePlugins } from "./types";
import {
	changeEmail,
	emailVerifyFinish,
	emailVerifySend,
	emailVerifyStart,
} from "./verify-email";

/**
 * The standard use cases, by name, for the `useCases` of `commandOf` to
 * pick from, as `(ctx) => ({ create: ctx.create(Posts) })`: `create`, `get`,
 * `list`, `update`, `delete` and `restore` for any entity; `search` for one
 * whose repository has an index with `search`; `report` for what one with `aggregate` adds up; `export` and `import` for a
 * listing as a CSV or JSON Lines file, with `exportRun`, `importRun` and
 * `transferStatus` for the large ones that a job runs; `publish`,
 * `unpublish`, `archive`, `unarchive`, `tag` and `untag` for the entities
 * with those record plugins; `register`, `login` and `changePassword`
 * for the authenticatable ones, and `refresh` and `logout` for the tokens of `login`;
 * `sessionList`, `sessionRevoke` and `sessionRevokeAll` for the sessions of the caller;
 * `loginVerify`, `totpStart`, `totpConfirm`, `totpStop` and `totpRecovery` for a second factor;
 * `emailLinkStart`, `emailLinkSend` and `emailLinkFinish` for a link sent by
 * email; `oauthStart`, `oauthCallback`, `oauthLinkStart` and `oauthLink` for an
 * identity provider; `passwordResetStart`, `passwordResetSend` and `passwordResetFinish`
 * for a password that was forgotten; `emailVerifyStart`, `emailVerifySend`,
 * `emailVerifyFinish` and `changeEmail` for an email that is proven; `apiKeyCreate` and `apiKeyRevoke` for the keys of an API;
 * `teamCreate`, `teamRole` and `teamRemove` for the members of a team, and
 * `teamInvite`, `teamInviteSend`, `teamInvitations` and `teamJoin` for who is
 * invited to one; `auditOf` and `auditLog` for the audit log.
 * `StdUseCases.context` is that `ctx`.
 */
// Annotated: inferring the catalog from twenty plugins is costly to check.
export const StdUseCases: IUseCaseCatalog<StdUseCasePlugins> = useCaseCatalogOf(
	create,
	get,
	list,
	update,
	delete_,
	restore,
	search,
	report,
	export_,
	exportRun,
	import_,
	importRun,
	transferStatus,
	publish,
	unpublish,
	archive,
	unarchive,
	tag,
	untag,
	register,
	login,
	changePassword,
	refresh,
	logout,
	sessionList,
	sessionRevoke,
	sessionRevokeAll,
	loginVerify,
	totpStart,
	totpConfirm,
	totpStop,
	totpRecovery,
	emailLinkStart,
	emailLinkSend,
	emailLinkFinish,
	oauthStart,
	oauthCallback,
	oauthLinkStart,
	oauthLink,
	passwordResetStart,
	passwordResetSend,
	passwordResetFinish,
	emailVerifyStart,
	emailVerifySend,
	emailVerifyFinish,
	changeEmail,
	apiKeyCreate,
	apiKeyRevoke,
	teamCreate,
	teamInvite,
	teamInviteSend,
	teamInvitations,
	teamJoin,
	teamRole,
	teamRemove,
	auditOf,
	auditLog,
) as unknown as IUseCaseCatalog<StdUseCasePlugins>;
