const FIRST_RETRY_DELAY_MS = 1_000;
const MAX_RETRY_DELAY_MS = 10_000;
const EVENT_SOURCE_CLOSED = 2;

/**
 * An EventSource that outlives a Hub restart. Browsers retry a dropped connection, but an HTTP
 * error closes the stream for good, and the proxies in front of the Hub answer 5xx while it is down.
 */
export class ReconnectingEventSource {
  onerror: (() => void) | null = null;
  private source!: EventSource;
  private readonly listeners: Array<[type: string, listener: (event: MessageEvent) => void]> = [];
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retries = 0;
  private closed = false;

  constructor(private readonly url: string) {
    this.open();
  }

  addEventListener(type: string, listener: (event: MessageEvent) => void): void {
    this.listeners.push([type, listener]);
    this.source.addEventListener(type, listener as EventListener);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.source.close();
  }

  private open(): void {
    const source = new window.EventSource(this.url);
    this.source = source;
    source.onopen = () => { this.retries = 0; };
    source.onerror = () => {
      if (this.closed || this.source !== source) return;
      if (source.readyState === EVENT_SOURCE_CLOSED) this.scheduleRetry();
      this.onerror?.();
    };
    for (const [type, listener] of this.listeners) source.addEventListener(type, listener as EventListener);
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    const delay = Math.min(MAX_RETRY_DELAY_MS, FIRST_RETRY_DELAY_MS * 2 ** Math.min(this.retries++, 10));
    this.retryTimer = setTimeout(() => this.open(), delay);
  }
}
