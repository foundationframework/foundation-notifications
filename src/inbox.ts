/**
 * Notification inbox model — SoT §23.1, §23.2, §23.4.
 *
 * Pure state transitions so optimistic updates and their rollback are testable. The legacy
 * dashboard had optimistic updates with rollback (SoT §3.2) but tangled into the component;
 * this keeps the behaviour and separates it.
 */
import type {
  FoundationNotification,
  NotificationChannel,
  NotificationPreferences,
} from "./contracts.js";

import { planDelivery, type ChannelAvailability, type DeliveryPlan } from "./preferences.js";

export interface InboxState {
  items: readonly FoundationNotification[];
  unreadCount: number;
  nextCursor: string | null;
  hasMore: boolean;
}

export const EMPTY_INBOX: InboxState = { items: [], unreadCount: 0, nextCursor: null, hasMore: false };

/** SoT §23.2 — notifications sharing a grouping key collapse into one row with a count. */
export interface GroupedNotification {
  representative: FoundationNotification;
  count: number;
  /** All members, newest first, for the expanded view. */
  members: readonly FoundationNotification[];
}

export function groupNotifications(
  items: readonly FoundationNotification[],
): readonly GroupedNotification[] {
  const groups = new Map<string, FoundationNotification[]>();
  const ungrouped: FoundationNotification[] = [];

  for (const item of items) {
    if (!item.groupingKey) {
      ungrouped.push(item);
      continue;
    }
    const existing = groups.get(item.groupingKey);
    if (existing) existing.push(item);
    else groups.set(item.groupingKey, [item]);
  }

  const grouped: GroupedNotification[] = [];
  for (const members of groups.values()) {
    const sorted = [...members].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    grouped.push({ representative: sorted[0]!, count: sorted.length, members: sorted });
  }
  for (const item of ungrouped) {
    grouped.push({ representative: item, count: 1, members: [item] });
  }

  return grouped.sort((a, b) => b.representative.createdAt.localeCompare(a.representative.createdAt));
}

/** Inserts a realtime notification, keeping the list newest-first and de-duplicated. */
export function applyIncoming(state: InboxState, incoming: FoundationNotification): InboxState {
  // A reconnect can replay events; the same id must not appear twice.
  if (state.items.some((item) => item.notificationId === incoming.notificationId)) return state;

  const items = [incoming, ...state.items].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return {
    ...state,
    items,
    unreadCount: state.unreadCount + (incoming.readAt ? 0 : 1),
  };
}

/** Optimistic mark-as-read. `rollback` restores the exact prior state on failure. */
export function markRead(state: InboxState, notificationId: string, readAt: string): {
  next: InboxState;
  rollback: () => InboxState;
} {
  const target = state.items.find((item) => item.notificationId === notificationId);
  if (!target || target.readAt) return { next: state, rollback: () => state };

  const next: InboxState = {
    ...state,
    items: state.items.map((item) => (item.notificationId === notificationId ? { ...item, readAt } : item)),
    unreadCount: Math.max(0, state.unreadCount - 1),
  };
  return { next, rollback: () => state };
}

export function markAllRead(state: InboxState, readAt: string): { next: InboxState; rollback: () => InboxState } {
  const next: InboxState = {
    ...state,
    items: state.items.map((item) => (item.readAt ? item : { ...item, readAt })),
    unreadCount: 0,
  };
  return { next, rollback: () => state };
}

/** Appends a cursor page, de-duplicating against what is already loaded. */
export function appendPage(
  state: InboxState,
  page: { items: readonly FoundationNotification[]; next_cursor: string | null; has_more: boolean; unread_count: number },
): InboxState {
  const seen = new Set(state.items.map((item) => item.notificationId));
  const merged = [...state.items, ...page.items.filter((item) => !seen.has(item.notificationId))];
  return {
    items: merged,
    unreadCount: page.unread_count,
    nextCursor: page.next_cursor,
    hasMore: page.has_more,
  };
}

/** Drops expired notifications — an expiry the client can see should not linger in the UI. */
export function pruneExpired(state: InboxState, now: string): InboxState {
  const items = state.items.filter((item) => !item.expiresAt || item.expiresAt > now);
  if (items.length === state.items.length) return state;
  return {
    ...state,
    items,
    unreadCount: items.filter((item) => !item.readAt).length,
  };
}

// --- Delivery preferences (SoT §23.4) ----------------------------------------------------

export interface DeliveryDecision {
  deliver: boolean;
  reason: DeliveryPlan["reason"];
}

/**
 * Whether a notification should be delivered on a channel right now.
 *
 * Delegates to `planDelivery` so there is exactly one delivery decision on the platform.
 * This used to carry its own copy of the rules, and that copy was missing the type-default
 * fallback the contract promises — the effect being that an unconfigured type delivered on
 * every channel, including push and email.
 *
 * Critical severity overrides quiet hours and digest batching (SoT §23.4 "Critical
 * Override") — a production outage must reach someone at 3am.
 */
export function shouldDeliver(
  notification: Pick<FoundationNotification, "type" | "severity">,
  channel: NotificationChannel,
  preferences: NotificationPreferences,
  now: { hour: number; minute: number; day: number },
  availability?: ChannelAvailability,
): DeliveryDecision {
  const plan = planDelivery(notification, preferences, now, availability);
  const entry = plan.find((candidate) => candidate.channel === channel);
  // An unknown channel cannot deliver; saying so beats returning a cheerful default.
  if (!entry) return { deliver: false, reason: "channel_unavailable" };
  return { deliver: entry.deliver, reason: entry.reason };
}
