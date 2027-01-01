// @ottili/foundation-notifications — the bridge from v1's UI-facing NotificationBackend port
// (controller.ts) to v2's real, tested @ottili/foundation-capabilities notifications port.
//
// What maps cleanly:
//   fetchNotifications -> capability.inbox()
//   markNotificationsRead (one id at a time -- see below) -> capability.markRead()
//
// What does NOT exist in the real Platform notifications contract today, and is therefore
// honestly approximated rather than silently faked:
//
//   - No resolved title/body/severity/actions on the wire. The real contract carries only
//     `template_key` and raw parameters (services/notifications owns rendering server-side for
//     the channels it delivers to -- email, push -- but never handed the resolved text back to
//     the inbox read). Until that's added, `toFoundationNotification` below derives a severity
//     heuristically from the template key's own name and uses the template key itself as the
//     title key, so a caller gets *a* string to render, not the actual copy a human wrote.
//   - No bulk mark-all-read and no per-item archive operation. `markAllNotificationsRead` loops
//     `markRead` over every currently-loaded unread item -- correct outcome, N calls instead of
//     one, no server-side "mark everything newer than X" semantics.
//   - `archiveNotifications` throws. There is no archive concept in the real contract; pretending
//     one exists would make the UI's "archived" state a lie the next read silently contradicts.
//   - No per-product scoping or cursor pagination in the real contract (session/company only,
//     `limit` only). `companySlug`/`productId`/`cursor`/`scope` arguments are accepted for
//     interface compatibility and ignored, not silently misapplied.
import type { CapabilityPort } from '@ottili/foundation-capabilities/capability';
import { notificationsCapability, type InboxEntry } from '@ottili/foundation-capabilities/notifications';
import type { FeatureState } from '@ottili/foundation-contracts/renderer';
import type { FoundationNotification, NotificationInboxPage } from './contracts.js';
import type { NotificationBackend } from './controller.js';

/**
 * A human-readable message from the real sixteen-state union a capability call can fail with --
 * not a generic `.detail ?? .reason` guess, because the union has neither field on most branches.
 */
function messageFor(state: FeatureState): string {
  switch (state.state) {
    case 'permission_denied':
    case 'read_only':
      return state.reason_key;
    case 'entitlement_locked':
      return `This notification feature requires ${state.capability_id}.`;
    case 'approval_pending':
      return 'Waiting on an approval before this can proceed.';
    case 'rate_limited':
      return `Too many requests -- retry in ${state.retry_after_seconds}s.`;
    case 'degraded':
      return `${state.service_id} is degraded.`;
    case 'contract_mismatch':
      return state.reason;
    case 'conflict':
      return `This was already changed (expected ${state.expected_revision}, found ${state.actual_revision}).`;
    case 'failed':
      return `Request ${state.request_id} failed.`;
    case 'offline':
    case 'maintenance':
    case 'stale':
    case 'empty':
    case 'partial':
    case 'loading':
    case 'ready':
      return 'Notifications could not be loaded.';
    default: {
      // Exhaustive per FeatureState today; a state the catalogue adds later becomes a compile
      // error above (state.state narrows to `never`) rather than a silently swallowed case here.
      const exhaustive: never = state;
      return `Notifications could not be loaded (${(exhaustive as FeatureState).state}).`;
    }
  }
}

const SEVERITY_BY_TEMPLATE_FRAGMENT: readonly (readonly [string, FoundationNotification['severity']])[] =
  [
    ['failure', 'danger'],
    ['error', 'danger'],
    ['critical', 'critical'],
    ['warning', 'warning'],
    ['success', 'success'],
  ];

/**
 * Best-effort severity from the template key's own name (e.g. `hq.customer.created` -> info,
 * `billing.payment_failed` -> danger). This is a heuristic over a string, not a contract --
 * flagged loudly in the module doc above, not hidden in a helper name that sounds authoritative.
 */
function guessSeverity(templateKey: string): FoundationNotification['severity'] {
  const lower = templateKey.toLowerCase();
  for (const [fragment, severity] of SEVERITY_BY_TEMPLATE_FRAGMENT) {
    if (lower.includes(fragment)) return severity;
  }
  return 'info';
}

function toFoundationNotification(companyId: string, entry: InboxEntry): FoundationNotification {
  const parameters = Object.fromEntries(
    entry.parameters
      .filter((p): p is { name: string; value: string | number } => typeof p.value !== 'boolean' && p.value !== null)
      .map((p) => [p.name, p.value]),
  );
  // `entry.read_at` is optional on the wire; only set the model field when it is present so the
  // object stays assignable under the workspace's strict `exactOptionalPropertyTypes`.
  // `entry.read_at` is optional on the wire; only spread the model field when it is present so
  // the object stays assignable under the workspace's strict `exactOptionalPropertyTypes`.
  const notification: FoundationNotification = {
    notificationId: entry.delivery_id,
    companyId,
    productId: entry.template_key.split('.')[0] ?? 'platform',
    type: 'info',
    severity: guessSeverity(entry.template_key),
    // Approximated: the real title/body live server-side, keyed by template_key. A consumer
    // renders this string until the wire contract carries the resolved copy.
    titleKey: entry.template_key,
    parameters,
    createdAt: entry.created_at,
    ...(entry.read_at !== null ? { readAt: entry.read_at } : {}),
  };
  return notification;
}

export function platformNotificationBackend(
  port: CapabilityPort,
  companyId: string,
): NotificationBackend {
  const capability = notificationsCapability(port);

  return {
    async fetchNotifications<T>(
      _companySlug: string,
      _productId: string,
      options?: { limit?: number; unreadOnly?: boolean },
    ): Promise<T> {
      const inboxOptions: { unread_only?: boolean; limit?: number } = {};
      if (options?.unreadOnly !== undefined) inboxOptions.unread_only = options.unreadOnly;
      if (options?.limit !== undefined) inboxOptions.limit = options.limit;
      const result = await capability.inbox(inboxOptions);
      if (!result.ok) throw new Error(messageFor(result.state));
      const items = result.value.map((entry) => toFoundationNotification(companyId, entry));
      const page: NotificationInboxPage = {
        items,
        // The real contract has no cursor -- one page, no "more" to fetch. Honest, not silent.
        next_cursor: null,
        has_more: false,
        unread_count: items.filter((n) => !n.readAt).length,
      };
      return page as unknown as T;
    },

    async markNotificationsRead<T>(
      _companySlug: string,
      _productId: string,
      notificationIds: readonly string[],
      _read = true,
    ): Promise<T> {
      let updated = 0;
      for (const id of notificationIds) {
        const result = await capability.markRead(id);
        if (!result.ok) throw new Error(messageFor(result.state));
        updated += 1;
      }
      return { updated, unread_count: 0 } as unknown as T;
    },

    async markAllNotificationsRead<T>(): Promise<T> {
      // No bulk endpoint on the real contract: read the current inbox, mark every unread item.
      const unread = await capability.inbox({ unread_only: true });
      if (!unread.ok) throw new Error(messageFor(unread.state));
      let updated = 0;
      for (const entry of unread.value) {
        const result = await capability.markRead(entry.delivery_id);
        if (!result.ok) throw new Error(messageFor(result.state));
        updated += 1;
      }
      return { updated, unread_count: 0 } as unknown as T;
    },

    async archiveNotifications<T>(): Promise<T> {
      throw new Error(
        'archiveNotifications: the Platform notifications contract has no archive operation yet ' +
          '(see foundation-2.1/GAP_AUDIT.md). Not implemented as a silent no-op on purpose.',
      );
       
      return undefined as unknown as T;
    },
  };
}
