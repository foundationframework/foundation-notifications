// @ottili/foundation-notifications — the UI-facing notification model.
//
// Ported from Foundation v1 (packages/foundation/contracts/src/notifications.ts) unchanged in
// shape. This is intentionally richer than v2's real wire contract
// (@ottili/contracts-core/notifications' InboxEntry: delivery_id, template_key, raw parameters,
// created_at, read_at -- no severity, no resolved title/body, no actions, no grouping). See
// adapter.ts for exactly how the two are reconciled and what is approximated, not guessed at
// silently, until the Platform notifications contract grows these fields for real.

export type TranslationKey = string;

export type NotificationSeverity = 'info' | 'success' | 'warning' | 'danger' | 'critical';

export const NOTIFICATION_TYPES = [
  'info',
  'action_required',
  'approval',
  'warning',
  'failure',
  'success',
  'mention',
  'assignment',
  'maintenance',
  'integration_health',
  'billing',
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface ResourceReference {
  readonly productId: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly href?: string;
}

export interface NotificationAction {
  readonly actionId: string;
  readonly labelKey: TranslationKey;
  readonly href?: string;
  readonly style: 'primary' | 'secondary' | 'danger';
  readonly requiresPreflight: boolean;
}

export interface FoundationNotification {
  readonly notificationId: string;
  readonly companyId: string;
  readonly productId: string;
  readonly type: string;
  readonly severity: NotificationSeverity;
  readonly titleKey: TranslationKey;
  readonly bodyKey?: TranslationKey;
  readonly parameters?: Readonly<Record<string, string | number>>;
  readonly resource?: ResourceReference;
  readonly actions?: readonly NotificationAction[];
  readonly readAt?: string;
  readonly createdAt: string;
  readonly expiresAt?: string;
  readonly groupingKey?: string;
}

export const NOTIFICATION_CHANNELS = ['in_app', 'email', 'push', 'desktop', 'connected'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export interface NotificationChannelPreference {
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
}

export interface QuietHours {
  readonly enabled: boolean;
  readonly start: string;
  readonly end: string;
  readonly days: readonly number[];
}

export interface NotificationPreferences {
  readonly types: Readonly<Record<string, readonly NotificationChannelPreference[]>>;
  readonly quietHours: QuietHours;
  readonly digest: 'off' | 'daily' | 'weekly';
  readonly criticalOverride: boolean;
}

export type NotificationTransportState =
  | { readonly transport: 'sse'; readonly state: 'connected' }
  | { readonly transport: 'sse'; readonly state: 'connecting'; readonly attempt: number }
  | {
      readonly transport: 'polling';
      readonly state: 'connected';
      readonly intervalMs: number;
      readonly reason: string;
    }
  | { readonly transport: 'none'; readonly state: 'disconnected'; readonly reason: string };

export interface NotificationInboxPage {
  readonly items: readonly FoundationNotification[];
  readonly next_cursor: string | null;
  readonly has_more: boolean;
  readonly unread_count: number;
}
