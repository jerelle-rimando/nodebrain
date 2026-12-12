// The live event stream from the backend (/api/events): connects, reconnects,
// and says whether the backend can be reached. Plain TypeScript with no React
// or store, so it can run outside the page in tests; useLiveSync wires it up.

// A brief drop shouldn't flash the "reconnecting" banner — only surface it
// once the stream has actually been down for a couple of seconds.
export const DISCONNECT_DEBOUNCE_MS = 2500;
export const RECONNECT_DELAY_MS = 2000;
// The backend sends a heartbeat event every 15 s (backend/src/routes/events.ts).
// Nothing at all for this long means the connection is dead even though the
// browser still counts it as open, so it's closed and opened again.
export const STALL_TIMEOUT_MS = 40_000;

export interface LiveStreamOptions {
  url: string;
  // Event name -> handler, given the event's raw data.
  handlers: Record<string, (data: string) => void>;
  setConnected: (connected: boolean) => void;
  createEventSource?: (url: string) => EventSource;
  // Told each time the watchdog gives up on a silent stream.
  onStall?: () => void;
}

export function startLiveStream(opts: LiveStreamOptions): () => void {
  const create = opts.createEventSource ?? ((url: string) => new EventSource(url));
  let es: EventSource | null = null;
  let stopped = false;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let stallTimer: ReturnType<typeof setTimeout> | null = null;

  function clearStallTimer() {
    if (stallTimer !== null) { clearTimeout(stallTimer); stallTimer = null; }
  }

  // Armed from the moment a connection is attempted, so a connection that
  // neither opens nor fails is caught too; pushed back by anything arriving.
  function armStallTimer(source: EventSource) {
    clearStallTimer();
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (es !== source) return;
      opts.onStall?.();
      dropAndRetry(source);
    }, STALL_TIMEOUT_MS);
  }

  // The one way out of a connection, whether it failed or went silent.
  function dropAndRetry(source: EventSource) {
    if (es !== source) return; // this connection was already dropped
    source.close();
    es = null;
    clearStallTimer();
    if (disconnectTimer === null) {
      disconnectTimer = setTimeout(() => {
        disconnectTimer = null;
        opts.setConnected(false);
      }, DISCONNECT_DEBOUNCE_MS);
    }
    if (!stopped && reconnectTimer === null) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, RECONNECT_DELAY_MS);
    }
  }

  function connect() {
    if (stopped) return;
    const source = create(opts.url);
    es = source;
    armStallTimer(source);

    source.onopen = () => {
      if (es !== source) return;
      if (disconnectTimer !== null) { clearTimeout(disconnectTimer); disconnectTimer = null; }
      armStallTimer(source);
      opts.setConnected(true);
    };

    source.addEventListener('heartbeat', () => { if (es === source) armStallTimer(source); });
    for (const [name, handler] of Object.entries(opts.handlers)) {
      source.addEventListener(name, (e) => {
        if (es !== source) return;
        armStallTimer(source);
        handler((e as MessageEvent).data);
      });
    }

    source.onerror = () => dropAndRetry(source);
  }

  connect();

  return () => {
    stopped = true;
    if (reconnectTimer !== null) clearTimeout(reconnectTimer);
    if (disconnectTimer !== null) clearTimeout(disconnectTimer);
    clearStallTimer();
    es?.close();
    es = null;
  };
}
