/**
 * Notification realtime transport — SoT §23.3, §31.3, §32.4.
 *
 *   SSE for standard notifications and status
 *   → polling fallback
 *   → reconnect with backoff
 *   → context validation, no cross-company leakage
 *
 * The transport state is surfaced honestly (§32.4 "Notifications down → Polling"): the UI
 * shows "checking periodically" rather than pretending live updates still work.
 */
import type { NotificationTransportState } from "./contracts.js";

export interface EventSourceLike {
  addEventListener(type: string, listener: (event: { data?: string }) => void): void;
  close(): void;
}

export interface TransportOptions {
  /** Builds the company-scoped SSE URL. Company scope is in the URL, never a cookie. */
  streamUrl: string;
  companyId: string;
  createEventSource?: (url: string) => EventSourceLike;
  /** Called on every inbound notification event, after company validation. */
  onEvent: (payload: unknown) => void;
  onStateChange?: (state: NotificationTransportState) => void;
  /** Invoked by the polling fallback. */
  poll: () => Promise<void>;
  pollIntervalMs?: number;
  maxReconnectAttempts?: number;
  scheduler?: {
    setTimeout(handler: () => void, ms: number): unknown;
    clearTimeout(handle: unknown): void;
  };
}

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const DEFAULT_MAX_RECONNECT_ATTEMPTS = 5;

/** SoT §31.3 — exponential backoff, capped, so a dead stream does not hammer the gateway. */
export function reconnectDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** Math.max(0, attempt - 1));
}

export class NotificationTransport {
  private source: EventSourceLike | null = null;
  private pollHandle: unknown = null;
  private reconnectHandle: unknown = null;
  private attempt = 0;
  private closed = false;
  private state: NotificationTransportState = {
    transport: "none",
    state: "disconnected",
    reason: "not started",
  };

  constructor(private readonly options: TransportOptions) {}

  getState(): NotificationTransportState {
    return this.state;
  }

  start(): void {
    this.closed = false;
    this.connect();
  }

  private setState(state: NotificationTransportState): void {
    this.state = state;
    this.options.onStateChange?.(state);
  }

  private get scheduler() {
    return (
      this.options.scheduler ?? {
        setTimeout: (handler: () => void, ms: number) => globalThis.setTimeout(handler, ms),
        clearTimeout: (handle: unknown) => globalThis.clearTimeout(handle as never),
      }
    );
  }

  private connect(): void {
    if (this.closed) return;

    const create =
      this.options.createEventSource ??
      ((url: string) => {
        const ctor = (globalThis as { EventSource?: new (url: string) => EventSourceLike }).EventSource;
        if (!ctor) throw new Error("EventSource unavailable");
        return new ctor(url);
      });

    try {
      this.attempt += 1;
      this.setState({ transport: "sse", state: "connecting", attempt: this.attempt });

      const source = create(this.options.streamUrl);
      this.source = source;

      source.addEventListener("open", () => {
        this.attempt = 0;
        this.stopPolling();
        this.setState({ transport: "sse", state: "connected" });
      });

      source.addEventListener("message", (event) => {
        const payload = this.parse(event.data);
        if (payload !== null) this.options.onEvent(payload);
      });

      source.addEventListener("error", () => this.handleFailure("stream error"));
    } catch (error) {
      this.handleFailure(error instanceof Error ? error.message : "stream unavailable");
    }
  }

  /**
   * Validates that an event belongs to this company before it reaches the UI.
   *
   * SoT §23.3 "keine Cross-Company Leakage" — a misrouted event must be dropped, not shown.
   *
   * This **fails closed**. The previous version only rejected an event whose `company_id`
   * was a string that did not match, which meant an event with the field missing, null, or
   * any non-string type sailed through the check entirely — and a stream bug that dropped
   * the field would have turned the one control protecting tenant isolation into a no-op.
   * An event that cannot prove which company it belongs to is not shown to anyone.
   */
  private parse(data: string | undefined): unknown | null {
    if (!data) return null;
    let payload: unknown;
    try {
      payload = JSON.parse(data);
    } catch {
      return null;
    }
    if (typeof payload !== "object" || payload === null) return null;

    const companyId = (payload as { company_id?: unknown }).company_id;
    if (typeof companyId !== "string" || companyId !== this.options.companyId) return null;

    return payload;
  }

  private handleFailure(reason: string): void {
    this.source?.close();
    this.source = null;
    if (this.closed) return;

    const maxAttempts = this.options.maxReconnectAttempts ?? DEFAULT_MAX_RECONNECT_ATTEMPTS;
    if (this.attempt >= maxAttempts) {
      // Stop pretending live updates are coming back and say so in the UI.
      this.startPolling(reason);
      return;
    }

    this.reconnectHandle = this.scheduler.setTimeout(() => this.connect(), reconnectDelayMs(this.attempt));
  }

  private startPolling(reason: string): void {
    if (this.pollHandle !== null) return;
    const intervalMs = this.options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.setState({ transport: "polling", state: "connected", intervalMs, reason });

    const tick = () => {
      if (this.closed) return;
      void this.options.poll().finally(() => {
        if (!this.closed) this.pollHandle = this.scheduler.setTimeout(tick, intervalMs);
      });
    };
    this.pollHandle = this.scheduler.setTimeout(tick, intervalMs);
  }

  private stopPolling(): void {
    if (this.pollHandle !== null) {
      this.scheduler.clearTimeout(this.pollHandle);
      this.pollHandle = null;
    }
  }

  close(): void {
    this.closed = true;
    this.source?.close();
    this.source = null;
    this.stopPolling();
    if (this.reconnectHandle !== null) {
      this.scheduler.clearTimeout(this.reconnectHandle);
      this.reconnectHandle = null;
    }
    this.setState({ transport: "none", state: "disconnected", reason: "closed" });
  }
}
