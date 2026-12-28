// Live data from the server (server-sent events), and whether it still comes in.

/** The server sends a ping every 25 seconds; without any of them the connection is dead */
const SILENCE = 70_000;
/** A reconnect within this time is not worth a word */
const GRACE = 3_000;

/**
 * Listen to the server's events. `state` hears when the page is cut off and when it is back; the
 * browser reconnects after a broken connection, but gives up after an HTTP error (a proxy without a
 * server behind it, an expired login), and does not notice a connection that silently died.
 */
export function listen(url: string, handlers: Record<string, (data: any) => void>, state: (online: boolean) => void) {
  let source: EventSource;
  let heard = Date.now();
  let wait = 2_000;
  let grace: ReturnType<typeof setTimeout> | undefined;

  const lost = () => {
    grace ??= setTimeout(() => state(false), GRACE);
  };
  const again = () => {
    source.close();
    setTimeout(open, wait);
    wait = Math.min(wait * 2, 30_000);
  };
  function open() {
    source = new EventSource(url);
    heard = Date.now();
    source.onopen = () => {
      heard = Date.now();
      wait = 2_000;
      clearTimeout(grace);
      grace = undefined;
      state(true);
    };
    source.onerror = () => {
      lost();
      if (source.readyState === EventSource.CLOSED) again();
    };
    for (const [type, fn] of Object.entries({ ping: (_: unknown) => {}, ...handlers }))
      source.addEventListener(type, (e) => {
        heard = Date.now();
        fn(JSON.parse((e as MessageEvent).data));
      });
  }
  open();
  setInterval(() => {
    if (source.readyState === EventSource.CLOSED || Date.now() - heard < SILENCE) return;
    lost();
    again();
  }, 5_000);
}
