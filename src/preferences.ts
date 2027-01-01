/**
 * Notification delivery preferences — SoT §23.1, §23.4.
 *
 * `shouldDeliver` in `inbox.ts` answered "may this go out on this channel right now". Three
 * things it depended on had no runtime behind them, and each was a real hole rather than a
 * missing convenience:
 *
 * 1. **Type defaults.** The contract says a missing entry "falls back to the type default",
 *    and there was no default table. The effect was the opposite of safe: an unconfigured
 *    notification type delivered on *every* channel, so a new product contributing an `info`
 *    type would push and email everyone on it.
 * 2. **The user's timezone.** Quiet hours are "HH:mm in the user's timezone" and nothing
 *    resolved that. Callers passed the browser's clock, which is right only for users in
 *    the same zone as the device — and wrong precisely for the travelling user quiet hours
 *    exist for.
 * 3. **Channel availability.** A `connected` channel (Telegram and friends) that nobody
 *    configured reported "delivered". The notification then went nowhere, silently, which
 *    is worse than saying the channel is not set up.
 *
 * Credentials stay Console-owned (§23.4). Nothing here knows a token; a channel is either
 * configured or it is not, and that single bit is all the client needs.
 */
import type {
  FoundationNotification,
  NotificationChannel,
  NotificationChannelPreference,
  NotificationPreferences,
  NotificationSeverity,
  NotificationType,
  QuietHours,
} from "./contracts.js";
import { NOTIFICATION_CHANNELS } from "./contracts.js";

/**
 * Per-type channel defaults — SoT §23.1.
 *
 * The rule behind the table: **in-app is always on**, because the inbox is where a user
 * goes to look and a type that cannot reach it is invisible. Everything that interrupts —
 * email, push, desktop, a connected chat — is off unless the type is one a person is
 * expected to act on.
 *
 * Defaults are deliberately quiet. A platform whose default is "notify on everything"
 * teaches its users to turn notifications off entirely, and then the outage alert does not
 * arrive either.
 */
export const NOTIFICATION_TYPE_DEFAULTS: Readonly<
  Record<NotificationType, readonly NotificationChannel[]>
> = {
  // Ambient. The inbox only.
  info: ["in_app"],
  success: ["in_app"],
  maintenance: ["in_app"],
  billing: ["in_app"],
  warning: ["in_app"],
  // Someone is waiting on this person specifically.
  action_required: ["in_app", "email"],
  approval: ["in_app", "email"],
  mention: ["in_app", "email"],
  assignment: ["in_app", "email"],
  // Something is broken. Reaches a device, not just a tab that may be closed.
  failure: ["in_app", "email", "push"],
  integration_health: ["in_app", "email"],
};

/** Types the platform knows. An unknown type falls back to the quietest sensible default. */
const UNKNOWN_TYPE_DEFAULT: readonly NotificationChannel[] = ["in_app"];

export function defaultChannelsForType(type: string): readonly NotificationChannel[] {
  return NOTIFICATION_TYPE_DEFAULTS[type as NotificationType] ?? UNKNOWN_TYPE_DEFAULT;
}

/**
 * Whether a channel is enabled for a type, honouring the default when the user has not
 * expressed a preference.
 *
 * This is the function the contract's "falls back to the type default" was describing.
 */
export function isChannelEnabled(
  type: string,
  channel: NotificationChannel,
  preferences: NotificationPreferences,
): boolean {
  const explicit = preferences.types[type]?.find((entry) => entry.channel === channel);
  if (explicit) return explicit.enabled;
  return defaultChannelsForType(type).includes(channel);
}

/**
 * The full per-type matrix a preferences UI renders — SoT §23.4.
 *
 * Every type gets a row and every channel a column, with `source` saying whether the value
 * came from the user or the default. A UI that cannot tell them apart cannot offer "reset
 * to default", and the user cannot see which switches they actually changed.
 */
export interface ChannelSetting {
  channel: NotificationChannel;
  enabled: boolean;
  source: "user" | "default";
  /** Set when the channel cannot deliver regardless of the switch. */
  unavailableReason?: string;
}

export interface TypePreferenceRow {
  type: string;
  channels: readonly ChannelSetting[];
  /** True when the user has overridden at least one channel on this row. */
  customized: boolean;
}

/** Which delivery channels this company/user has actually set up (§23.4). */
export interface ChannelAvailability {
  /** Channels that can deliver. A channel absent from this set is not configured. */
  configured: readonly NotificationChannel[];
  /** Per-channel explanation, shown instead of a switch that would do nothing. */
  reasons?: Readonly<Partial<Record<NotificationChannel, string>>>;
}

export const ALL_CHANNELS_AVAILABLE: ChannelAvailability = {
  configured: NOTIFICATION_CHANNELS,
};

export function buildPreferenceMatrix(
  types: readonly string[],
  preferences: NotificationPreferences,
  availability: ChannelAvailability = ALL_CHANNELS_AVAILABLE,
): readonly TypePreferenceRow[] {
  return types.map((type) => {
    const explicit = preferences.types[type] ?? [];
    const channels = NOTIFICATION_CHANNELS.map((channel): ChannelSetting => {
      const override = explicit.find((entry) => entry.channel === channel);
      const configured = availability.configured.includes(channel);
      const reason = availability.reasons?.[channel];

      const setting: ChannelSetting = {
        channel,
        enabled: override ? override.enabled : defaultChannelsForType(type).includes(channel),
        source: override ? "user" : "default",
      };
      if (!configured) {
        setting.unavailableReason = reason ?? `${channelLabel(channel)} is not set up for this company.`;
      }
      return setting;
    });

    return { type, channels, customized: explicit.length > 0 };
  });
}

function channelLabel(channel: NotificationChannel): string {
  switch (channel) {
    case "in_app":
      return "In-app";
    case "email":
      return "Email";
    case "push":
      return "Push";
    case "desktop":
      return "Desktop";
    case "connected":
      return "Connected delivery";
  }
}

/**
 * Applies a single switch, and drops the entry again when it returns to the default.
 *
 * Storing a preference that equals the default looks harmless and is not: the value then
 * stops following the default when the platform changes it, so a type whose default gains a
 * channel silently keeps the old behaviour for everyone who once toggled it.
 */
export function setChannelPreference(
  preferences: NotificationPreferences,
  type: string,
  channel: NotificationChannel,
  enabled: boolean,
): NotificationPreferences {
  const isDefault = defaultChannelsForType(type).includes(channel) === enabled;
  const existing = preferences.types[type] ?? [];
  const without = existing.filter((entry) => entry.channel !== channel);

  const next: NotificationChannelPreference[] = isDefault
    ? without
    : [...without, { channel, enabled }];

  const types = { ...preferences.types };
  if (next.length === 0) delete types[type];
  else types[type] = next.sort((a, b) => a.channel.localeCompare(b.channel));

  return { ...preferences, types };
}

/** Clears every override on a type, returning it to the platform default. */
export function resetTypePreference(
  preferences: NotificationPreferences,
  type: string,
): NotificationPreferences {
  if (!preferences.types[type]) return preferences;
  const types = { ...preferences.types };
  delete types[type];
  return { ...preferences, types };
}

// --- Timezone-aware clock (SoT §23.4) ----------------------------------------------------

export interface LocalClock {
  hour: number;
  minute: number;
  /** 0-6, Sunday = 0 — matching `QuietHours.days`. */
  day: number;
}

const WEEKDAY_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/**
 * The wall-clock time in an IANA timezone.
 *
 * Quiet hours are stored in the *user's* timezone, not the device's. Reading
 * `Date.getHours()` is right only when those coincide — and wrong exactly for the
 * travelling user, whose 22:00 quiet window would start at whatever 22:00 means where the
 * laptop currently is.
 *
 * Falls back to the device clock when the runtime rejects the timezone, because a bad
 * timezone string must not make quiet hours stop working altogether.
 */
export function localClock(timezone: string, instant: Date = new Date()): LocalClock {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      weekday: "short",
      hourCycle: "h23",
    }).formatToParts(instant);

    const lookup = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
    const hour = Number(lookup("hour"));
    const minute = Number(lookup("minute"));
    const day = WEEKDAY_INDEX[lookup("weekday")];

    if (Number.isNaN(hour) || Number.isNaN(minute) || day === undefined) {
      return deviceClock(instant);
    }
    return { hour, minute, day };
  } catch {
    return deviceClock(instant);
  }
}

function deviceClock(instant: Date): LocalClock {
  return { hour: instant.getHours(), minute: instant.getMinutes(), day: instant.getDay() };
}

/**
 * When the current quiet-hours window ends, as a local clock time.
 *
 * A UI that says "quiet hours are active" without saying until when leaves the user
 * guessing whether to keep checking. Returns null when quiet hours are not active.
 */
export function quietHoursEndingAt(quietHours: QuietHours, now: LocalClock): string | null {
  if (!isInQuietHours(quietHours, now)) return null;
  return quietHours.end;
}

/**
 * Whether the quiet-hours window is open at this local time.
 *
 * One implementation, used by delivery, the digest planner and the UI alike — this lived in
 * two places while `shouldDeliver` had its own copy of the delivery rules.
 */
export function isInQuietHours(quietHours: QuietHours, now: LocalClock): boolean {
  if (!quietHours.enabled) return false;
  if (quietHours.days.length > 0 && !quietHours.days.includes(now.day)) return false;

  const start = parseHHmm(quietHours.start);
  const end = parseHHmm(quietHours.end);
  if (start === null || end === null) return false;

  const current = now.hour * 60 + now.minute;
  if (start <= end) return current >= start && current < end;
  return current >= start || current < end;
}

export function parseHHmm(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

// --- Digest (SoT §23.4) ------------------------------------------------------------------

/**
 * A digest queue.
 *
 * `shouldDeliver` could already return `digest_batched`, but nothing batched anything: the
 * decision deferred a notification into a queue that did not exist, which in practice meant
 * dropping it. This is that queue, and the reason it belongs in the Foundation rather than
 * in each product is that "what a digest contains" must not differ between them.
 */
export interface DigestEntry {
  notification: Pick<
    FoundationNotification,
    "notificationId" | "type" | "severity" | "titleKey" | "createdAt" | "productId"
  >;
  channel: NotificationChannel;
  /** Why it was held: batching, or the quiet window. */
  reason: "digest_batched" | "quiet_hours";
}

export interface DigestPlan {
  entries: readonly DigestEntry[];
  /** Counts by severity, for the summary line. */
  bySeverity: Readonly<Record<NotificationSeverity, number>>;
  /** Ordered highest severity first — a digest that buries the failure is a failed digest. */
  ordered: readonly DigestEntry[];
  /** ISO-8601 of the next send, or null when the digest is off. */
  nextSendAt: string | null;
}

const SEVERITY_RANK: Readonly<Record<NotificationSeverity, number>> = {
  critical: 0,
  danger: 1,
  warning: 2,
  info: 3,
  success: 4,
};

/**
 * When the next digest goes out.
 *
 * Daily digests are sent at `sendHour` in the user's timezone; weekly ones on `sendDay`.
 * Returning an instant rather than "in 6 hours" matters because the UI has to say *when*,
 * and a relative string computed at render time is stale by the time it is read.
 */
export function nextDigestAt(
  digest: NotificationPreferences["digest"],
  options: { timezone: string; sendHour?: number; sendDay?: number; from?: Date } = { timezone: "UTC" },
): string | null {
  if (digest === "off") return null;

  const from = options.from ?? new Date();
  const sendHour = options.sendHour ?? 8;
  const sendDay = options.sendDay ?? 1;
  const now = localClock(options.timezone, from);

  // Minutes from now until the send time. Working in an offset from a real instant, rather
  // than constructing a zoned Date, keeps this correct across a DST shift: the instant
  // already knows about the shift, and the offset is simply added to it.
  let minutes = (sendHour - now.hour) * 60 - now.minute;
  let dayOffset = 0;
  if (minutes <= 0) {
    // Today's send time has passed, so the next one is tomorrow.
    minutes += 24 * 60;
    dayOffset = 1;
  }

  if (digest === "weekly") {
    const landingDay = (now.day + dayOffset) % 7;
    const daysAhead = (sendDay - landingDay + 7) % 7;
    minutes += daysAhead * 24 * 60;
  }

  return new Date(from.getTime() + minutes * 60_000).toISOString();
}

/** Builds the digest from everything delivery held back. */
export function planDigest(
  entries: readonly DigestEntry[],
  digest: NotificationPreferences["digest"],
  options: { timezone: string; sendHour?: number; sendDay?: number; from?: Date } = { timezone: "UTC" },
): DigestPlan {
  const bySeverity: Record<NotificationSeverity, number> = {
    critical: 0,
    danger: 0,
    warning: 0,
    info: 0,
    success: 0,
  };
  for (const entry of entries) bySeverity[entry.notification.severity] += 1;

  const ordered = [...entries].sort((a, b) => {
    const rank = SEVERITY_RANK[a.notification.severity] - SEVERITY_RANK[b.notification.severity];
    if (rank !== 0) return rank;
    return b.notification.createdAt.localeCompare(a.notification.createdAt);
  });

  return { entries, bySeverity, ordered, nextSendAt: nextDigestAt(digest, options) };
}

/**
 * Runs the full delivery decision for one notification across every channel.
 *
 * A preferences UI needs this rather than a per-channel call, because what a user wants to
 * see is "where does this actually go" — and the answer involves the type default, the
 * channel's availability, quiet hours and the digest all at once.
 */
export interface DeliveryPlan {
  channel: NotificationChannel;
  deliver: boolean;
  reason: "delivered" | "channel_disabled" | "channel_unavailable" | "quiet_hours" | "digest_batched";
}

export function planDelivery(
  notification: Pick<FoundationNotification, "type" | "severity">,
  preferences: NotificationPreferences,
  now: LocalClock,
  availability: ChannelAvailability = ALL_CHANNELS_AVAILABLE,
): readonly DeliveryPlan[] {
  return NOTIFICATION_CHANNELS.map((channel): DeliveryPlan => {
    // Availability first: a channel nobody configured cannot deliver, and reporting
    // "delivered" for it would send the notification nowhere without saying so.
    if (!availability.configured.includes(channel)) {
      return { channel, deliver: false, reason: "channel_unavailable" };
    }
    if (!isChannelEnabled(notification.type, channel, preferences)) {
      return { channel, deliver: false, reason: "channel_disabled" };
    }

    const isCritical = notification.severity === "critical";
    if (isCritical && preferences.criticalOverride) {
      return { channel, deliver: true, reason: "delivered" };
    }
    if (isInQuietHours(preferences.quietHours, now)) {
      return { channel, deliver: false, reason: "quiet_hours" };
    }
    // In-app is never batched: the inbox is where the user goes to look.
    if (preferences.digest !== "off" && channel !== "in_app") {
      return { channel, deliver: false, reason: "digest_batched" };
    }
    return { channel, deliver: true, reason: "delivered" };
  });
}
