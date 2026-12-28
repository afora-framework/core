/**
 * `@afora/notifications`: one notice, declared once by `notificationOf`, for
 * mail, the application, push and SMS. The memory channels and the contract
 * kit of a channel are in `@afora/notifications/testing`. Experimental.
 */
export {
	CHANNELS,
	type ChannelContent,
	type ChannelMessage,
	type ChannelName,
	type NotificationChannel,
} from "./channels";
export {
	InvalidNotification,
	InvalidNotificationData,
	PushDeliveryFailed,
} from "./exceptions";
export {
	formulas,
	inbox,
	NotificationFormulas,
	notificationPreferences,
	pushSubscriptions,
} from "./formulas";
export { InboxItem, InboxItemRecord } from "./inbox";
export {
	inboxArchive,
	inboxList,
	inboxRead,
	inboxReadAll,
	inboxUnread,
} from "./inbox-use-cases";
export {
	type Notification,
	type NotificationDeclaration,
	type NotificationTemplates,
	notificationOf,
	type Template,
} from "./notification";
export {
	MAX_RECEIVERS,
	type Notifier,
	type NotifierOptions,
	type NotifyUseCase,
	notifierOf,
} from "./notifier";
export {
	NotificationPreference,
	NotificationPreferenceRecord,
} from "./preference";
export { preferenceList, preferenceSet } from "./preference-use-cases";
export { PUSH_HOSTS } from "./push-endpoint";
export {
	MAX_SUBSCRIPTIONS,
	PushSubscription,
	PushSubscriptionRecord,
} from "./push-subscription";
export { pushSubscribe, pushUnsubscribe } from "./push-use-cases";
export {
	type Channels,
	NotificationChannels,
	Recipients,
	type RecipientsService,
} from "./services";
