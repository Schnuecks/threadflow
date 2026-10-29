// Client for the WebSocket API of the Matter server (matter.js server, compatible with the
// Open Home Foundation's python-matter-server). Requests carry a message_id; answers with the same
// id resolve them, everything else is an event.

export interface ServerInfo {
  sdk_version?: string;
  schema_version?: number;
  thread_credentials_set?: boolean;
  bluetooth_enabled?: boolean;
  ble_proxy_enabled?: boolean;
  compressed_fabric_id?: number | bigint;
}

type EventHandler = (event: string, data: unknown) => void;

/** JSON.parse that keeps integers beyond 2^53 (Thread extended addresses) exact as BigInt */
export function parseLossless(text: string): any {
  return JSON.parse(text, (_key, value, ctx?: { source?: string }) =>
    typeof value === "number" && Number.isInteger(value) && !Number.isSafeInteger(value) && ctx?.source
      ? BigInt(ctx.source)
      : value,
  );
}

export class MatterClient {
  info: ServerInfo | undefined;
  private ws: WebSocket | undefined;
  private seq = 0;
  private pending = new Map<string, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private connecting: Promise<void> | undefined;

  readonly url: string;
  private onEvent: EventHandler;
  private onClose: () => void;

  constructor(url: string, onEvent: EventHandler = () => {}, onClose: () => void = () => {}) {
    this.url = url;
    this.onEvent = onEvent;
    this.onClose = onClose;
  }

  get connected() {
    return this.ws?.readyState === WebSocket.OPEN && this.info !== undefined;
  }

  connect(timeout = 10_000): Promise<void> {
    if (this.connected) return Promise.resolve();
    this.connecting ??= new Promise<void>((resolve, reject) => {
      const sock = new WebSocket(this.url);
      const fail = (e: Error) => {
        clearTimeout(timer);
        this.connecting = undefined;
        sock.close();
        reject(e);
      };
      const timer = setTimeout(() => fail(new Error(`no answer from ${this.url}`)), timeout);
      sock.onerror = () => fail(new Error(`cannot connect to ${this.url}`));
      sock.onclose = () => {
        if (this.ws !== sock) return;
        this.ws = undefined;
        this.info = undefined;
        for (const p of this.pending.values()) p.reject(new Error("connection to the Matter server closed"));
        this.pending.clear();
        this.onClose();
      };
      sock.onmessage = (m) => {
        let msg: any;
        try {
          msg = parseLossless(String(m.data));
        } catch {
          return;
        }
        // The first message after connecting is the server info
        if (!this.info && msg.sdk_version !== undefined) {
          this.info = msg;
          this.ws = sock;
          clearTimeout(timer);
          this.connecting = undefined;
          resolve();
          return;
        }
        if (msg.event) return this.onEvent(msg.event, msg.data);
        const p = msg.message_id !== undefined && this.pending.get(msg.message_id);
        if (!p) return;
        this.pending.delete(msg.message_id);
        if (msg.error_code !== undefined)
          p.reject(Object.assign(new Error(`${msg.error_code}: ${msg.details ?? "error"}`), { reason: msg.reason as string | undefined }));
        else p.resolve(msg.result);
      };
    });
    return this.connecting;
  }

  async command<T = any>(command: string, args: Record<string, unknown> = {}, timeout = 60_000): Promise<T> {
    await this.connect();
    const id = `tf${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${command}: no answer within ${timeout / 1000} s`));
      }, timeout);
      this.pending.set(id, {
        resolve: (v) => (clearTimeout(timer), resolve(v)),
        reject: (e) => (clearTimeout(timer), reject(e)),
      });
      this.ws!.send(JSON.stringify({ message_id: id, command, args }));
    });
  }

  close() {
    this.ws?.close();
  }
}
