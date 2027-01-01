/**
 * Notification inbox controller — SoT §23.
 *
 * Binds the pure inbox model in `inbox.ts` to the canonical Foundation notifications backend.
 * Before this existed, the model, the transport and the UI were all real and there was nothing
 * behind them: `@ottili/foundation-notifications` shipped a complete frontend against no
 * endpoints at all.
 *
 * WHY A CONTROLLER RATHER THAN FETCH CALLS IN THE COMPONENT
 * --------------------------------------------------------
 * Three behaviours have to be shared by every consumer, and each is a bug when a product
 * reimplements it:
 *
 *   - **Optimistic updates with rollback.** Marking a notification read must feel instant, and
 *     must visibly come back if the server refused. The model already returns a `rollback`
 *     closure; the controller is what actually calls it on failure.
 *   - **A badge that agrees with its list.** The server returns `unread_count` with every page,
 *     so the count and the rows it labels come from one query. A separately-fetched count is how
 *     "3 unread" ends up over an empty inbox.
 *   - **Honest degraded state.** When the request fails, the inbox says so and keeps the last
 *     good data (SoT §32.4). It does not render an empty inbox, which reads as "nothing to do".
 *
 * The controller is framework-free and synchronously observable, so it is testable without a DOM
 * and usable from a React hook, a Workbench panel or a desktop tray equally.
 */
import type { FoundationNotification, NotificationInboxPage } from "./contracts.js";

import { EMPTY_INBOX, appendPage, applyIncoming, markAllRead, markRead, type InboxState } from "./inbox.js";

/**
 * The subset of `FoundationClient` this controller needs.
 *
 * Declared as a port rather than importing the class so tests inject a fake without a transport,
 * and so a host with its own client (the Lab, an extension) can satisfy it.
 */
export interface NotificationBackend {
  fetchNotifications<T>(
    companySlug: string,
    productId: string,
    options?: {
      limit?: number;
      cursor?: string;
      unreadOnly?: boolean;
      includeArchived?: boolean;
      scope?: "company" | "product";
      signal?: AbortSignal;
    },
  ): Promise<T>;
  markNotificationsRead<T>(
    companySlug: string,
    productId: string,
    notificationIds: readonly string[],
    read?: boolean,
  ): Promise<T>;
  markAllNotificationsRead<T>(
    companySlug: string,
    productId: string,
    scope?: "company" | "product",
  ): Promise<T>;
  archiveNotifications<T>(
    companySlug: string,
    productId: string,
    notificationIds: readonly string[],
    archived?: boolean,
  ): Promise<T>;
}

/** What the UI renders. `error` is set *alongside* the last good data, never instead of it. */
export interface InboxSnapshot extends InboxState {
  loading: boolean;
  /** Safe message from the failed request. Present means "this data may be stale". */
  error: string | null;
  /** True once a first load has completed, so an empty inbox reads as empty and not as loading. */
  loaded: boolean;
}

export interface NotificationControllerOptions {
  backend: NotificationBackend;
  companySlug: string;
  productId: string;
  scope?: "company" | "product";
  pageSize?: number;
  /** Called on every state change. */
  onChange?: (snapshot: InboxSnapshot) => void;
  /** Injected so tests are not clock-dependent. */
  now?: () => Date;
}

interface MarkResult {
  updated: number;
  skipped?: number;
  unread_count: number;
}

const DEFAULT_PAGE_SIZE = 25;

function safeMessage(error: unknown): string {
  // Never the raw exception: a transport error's message can carry a URL, and SoT §10.5 keeps
  // internal detail out of anything a user reads. The typed Foundation error is preferred when
  // the backend supplied one.
  if (typeof error === "object" && error !== null) {
    const body = (error as { body?: { error?: { safe_message?: string } } }).body;
    if (body?.error?.safe_message) return body.error.safe_message;
  }
  return "Notifications could not be loaded.";
}

export class NotificationInboxController {
  private state: InboxState = EMPTY_INBOX;
  private loading = false;
  private error: string | null = null;
  private loaded = false;
  private inflight: AbortController | null = null;

  constructor(private readonly options: NotificationControllerOptions) {}

  snapshot(): InboxSnapshot {
    return { ...this.state, loading: this.loading, error: this.error, loaded: this.loaded };
  }

  private emit(): void {
    this.options.onChange?.(this.snapshot());
  }

  private get now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /**
   * Loads the first page, replacing whatever is there.
   *
   * On failure the previous items stay on screen with `error` set. Clearing them would tell the
   * user their inbox is empty because one request failed.
   */
  async refresh(): Promise<void> {
    this.inflight?.abort();
    const controller = new AbortController();
    this.inflight = controller;

    this.loading = true;
    this.error = null;
    this.emit();

    try {
      const fetchOptions: {
        limit: number;
        scope?: 'company' | 'product';
        signal: AbortSignal;
      } = { limit: this.options.pageSize ?? DEFAULT_PAGE_SIZE, signal: controller.signal };
      if (this.options.scope !== undefined) fetchOptions.scope = this.options.scope;
      const page = await this.options.backend.fetchNotifications<NotificationInboxPage>(
        this.options.companySlug,
        this.options.productId,
        fetchOptions,
      );
      if (controller.signal.aborted) return;
      this.state = {
        items: page.items,
        unreadCount: page.unread_count,
        nextCursor: page.next_cursor,
        hasMore: page.has_more,
      };
      this.loaded = true;
    } catch (error) {
      if (controller.signal.aborted) return;
      this.error = safeMessage(error);
    } finally {
      if (!controller.signal.aborted) {
        this.loading = false;
        this.inflight = null;
        this.emit();
      }
    }
  }

  /** Appends the next page. A no-op when there is nothing more or a load is already running. */
  async loadMore(): Promise<void> {
    if (!this.state.hasMore || this.state.nextCursor === null || this.loading) return;

    this.loading = true;
    this.error = null;
    this.emit();

    try {
      const fetchOptions: {
        limit: number;
        cursor: string;
        scope?: 'company' | 'product';
      } = { limit: this.options.pageSize ?? DEFAULT_PAGE_SIZE, cursor: this.state.nextCursor };
      if (this.options.scope !== undefined) fetchOptions.scope = this.options.scope;
      const page = await this.options.backend.fetchNotifications<NotificationInboxPage>(
        this.options.companySlug,
        this.options.productId,
        fetchOptions,
      );
      // `appendPage` takes the server's `unread_count` from the page itself, so the badge and the
      // rows it labels always come from the same query — a locally-maintained count is exactly
      // the disagreement this avoids.
      this.state = appendPage(this.state, page);
    } catch (error) {
      this.error = safeMessage(error);
    } finally {
      this.loading = false;
      this.emit();
    }
  }

  /**
   * Marks one notification read, optimistically.
   *
   * Rolls back and surfaces the failure if the server refused, so the row does not sit there
   * looking read while the badge says otherwise on the next reload.
   */
  async markRead(notificationId: string): Promise<void> {
    const { next, rollback } = markRead(this.state, notificationId, this.now.toISOString());
    if (next === this.state) return; // already read, or not in this page
    this.state = next;
    this.error = null;
    this.emit();

    try {
      const result = await this.options.backend.markNotificationsRead<MarkResult>(
        this.options.companySlug,
        this.options.productId,
        [notificationId],
      );
      // Trust the server's count over the optimistic decrement: it also knows about unread
      // notifications on pages this client has not loaded.
      this.state = { ...this.state, unreadCount: result.unread_count };
    } catch (error) {
      this.state = rollback();
      this.error = safeMessage(error);
    } finally {
      this.emit();
    }
  }

  async markAllRead(): Promise<void> {
    const { next, rollback } = markAllRead(this.state, this.now.toISOString());
    this.state = next;
    this.error = null;
    this.emit();

    try {
      const result = await this.options.backend.markAllNotificationsRead<MarkResult>(
        this.options.companySlug,
        this.options.productId,
        this.options.scope,
      );
      this.state = { ...this.state, unreadCount: result.unread_count };
    } catch (error) {
      this.state = rollback();
      this.error = safeMessage(error);
    } finally {
      this.emit();
    }
  }

  /**
   * Archives a notification, removing it from this view optimistically.
   *
   * Archiving is per-user and never deletes: the row stays for colleagues who share a
   * company-wide notice, and for an audit question later.
   */
  async archive(notificationId: string): Promise<void> {
    const previous = this.state;
    const removed = previous.items.find((item) => item.notificationId === notificationId);
    if (!removed) return;

    this.state = {
      ...previous,
      items: previous.items.filter((item) => item.notificationId !== notificationId),
      unreadCount: removed.readAt ? previous.unreadCount : Math.max(0, previous.unreadCount - 1),
    };
    this.error = null;
    this.emit();

    try {
      const result = await this.options.backend.archiveNotifications<MarkResult>(
        this.options.companySlug,
        this.options.productId,
        [notificationId],
      );
      this.state = { ...this.state, unreadCount: result.unread_count };
    } catch (error) {
      this.state = previous;
      this.error = safeMessage(error);
    } finally {
      this.emit();
    }
  }

  /**
   * Applies a notification that arrived over the realtime transport.
   *
   * The transport has already verified the event's company (SoT §23.3), but this is a second
   * check at the point of use: a notification for another company must never enter the state,
   * whatever path delivered it.
   */
  applyRealtime(notification: FoundationNotification, expectedCompanyId?: string): void {
    if (expectedCompanyId !== undefined && notification.companyId !== expectedCompanyId) return;
    this.state = applyIncoming(this.state, notification);
    this.emit();
  }

  /** Called by the transport's polling fallback. */
  poll = async (): Promise<void> => {
    await this.refresh();
  };

  dispose(): void {
    this.inflight?.abort();
    this.inflight = null;
  }
}
