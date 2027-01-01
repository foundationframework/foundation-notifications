// @ottili/foundation-notifications — inbox model, realtime transport, delivery preferences and
// the Platform-backed adapter. Ported from Foundation v1 (SoT chapters 8.8, 23); see GAP_AUDIT.md
// for what changed on the way in and package.json's description for why.
//
// No wildcard export (blueprint chapter 14: "no wildcard export of all internals") -- every
// public name is listed explicitly, same rule enforced in @ottili/platform-sdk this cycle.
//
// UI components (NotificationBell, NotificationInbox, NotificationPreferencesForm) are not
// exported yet: they still import v1 primitive names (EmptyState, ErrorState, Card, Table) that
// v2's @ottili/foundation-ui does not have under those names (it has StatePanel/StateBoundary
// for all sixteen states as one component, DataGrid instead of Table, no Card at all). Real
// per-component adaptation, not a rename, tracked in GAP_AUDIT.md -- not silently shipped broken.

export {
  EMPTY_INBOX,
  groupNotifications,
  applyIncoming,
  markRead,
  markAllRead,
  appendPage,
  pruneExpired,
  shouldDeliver,
} from './inbox.js';
export type {
  InboxState,
  GroupedNotification,
  DeliveryDecision,
} from './inbox.js';

export {
  NOTIFICATION_TYPE_DEFAULTS,
  defaultChannelsForType,
  isChannelEnabled,
  ALL_CHANNELS_AVAILABLE,
  buildPreferenceMatrix,
  setChannelPreference,
  resetTypePreference,
  localClock,
  quietHoursEndingAt,
  isInQuietHours,
  parseHHmm,
  nextDigestAt,
  planDigest,
  planDelivery,
} from './preferences.js';
export type {
  ChannelSetting,
  TypePreferenceRow,
  ChannelAvailability,
  LocalClock,
  DigestEntry,
  DigestPlan,
  DeliveryPlan,
} from './preferences.js';

export { reconnectDelayMs, NotificationTransport } from './transport.js';
export type { EventSourceLike, TransportOptions } from './transport.js';

export { NotificationInboxController } from './controller.js';
export type { NotificationBackend, InboxSnapshot, NotificationControllerOptions } from './controller.js';

export { platformNotificationBackend } from './adapter.js';

export {
  NOTIFICATION_TYPES,
  NOTIFICATION_CHANNELS,
} from './contracts.js';
export type {
  TranslationKey,
  NotificationSeverity,
  NotificationType,
  ResourceReference,
  NotificationAction,
  FoundationNotification,
  NotificationChannel,
  NotificationChannelPreference,
  QuietHours,
  NotificationPreferences,
  NotificationTransportState,
  NotificationInboxPage,
} from './contracts.js';
