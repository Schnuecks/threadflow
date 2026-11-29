// Minimal MQTT 3.1.1 client: connect (with credentials and a last will), publish with QoS 0 and
// retain, keep alive, reconnect. Enough for Home Assistant discovery without a dependency.

import net from "node:net";
import tls from "node:tls";

export interface MqttOptions {
  /** mqtt://host:1883 or mqtts://host:8883 */
  url: string;
  username?: string;
  password?: string;
  clientId: string;
  /** Published by the broker when the connection drops */
  will?: { topic: string; payload: string; retain: boolean };
  log: (...a: unknown[]) => void;
}

const KEEPALIVE = 60;

/** MQTT remaining length: 7 bits per byte, high bit = more follows */
export function encodeLength(n: number): Buffer {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}

const str = (s: string) => {
  const b = Buffer.from(s, "utf8");
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 0xff]), b]);
};

export function connectPacket(o: Pick<MqttOptions, "clientId" | "username" | "password" | "will">): Buffer {
  let flags = 0x02; // clean session
  if (o.will) flags |= 0x04 | (o.will.retain ? 0x20 : 0);
  if (o.username) flags |= 0x80;
  if (o.password) flags |= 0x40;
  const variable = Buffer.concat([str("MQTT"), Buffer.from([4, flags, KEEPALIVE >> 8, KEEPALIVE & 0xff])]);
  const parts = [str(o.clientId)];
  if (o.will) parts.push(str(o.will.topic), str(o.will.payload));
  if (o.username) parts.push(str(o.username));
  if (o.password) parts.push(str(o.password));
  const body = Buffer.concat([variable, ...parts]);
  return Buffer.concat([Buffer.from([0x10]), encodeLength(body.length), body]);
}

export function publishPacket(topic: string, payload: string, retain: boolean): Buffer {
  const body = Buffer.concat([str(topic), Buffer.from(payload, "utf8")]);
  return Buffer.concat([Buffer.from([0x30 | (retain ? 1 : 0)]), encodeLength(body.length), body]);
}

export class Mqtt {
  private sock: net.Socket | undefined;
  private connected = false;
  private ping: NodeJS.Timeout | undefined;
  private retry: NodeJS.Timeout | undefined;
  private backoff = 2_000;
  private stopped = false;
  private o: MqttOptions;
  /** Called after every (re)connect, e.g. to publish discovery and state again */
  onConnect: () => void = () => {};

  constructor(o: MqttOptions) {
    this.o = o;
  }

  get isConnected() {
    return this.connected;
  }

  start() {
    const u = new URL(this.o.url);
    const secure = u.protocol === "mqtts:";
    const port = Number(u.port) || (secure ? 8883 : 1883);
    const sock = secure ? tls.connect({ host: u.hostname, port, servername: u.hostname }) : net.connect({ host: u.hostname, port });
    this.sock = sock;
    sock.once(secure ? "secureConnect" : "connect", () => sock.write(connectPacket(this.o)));
    sock.on("data", (d) => {
      // CONNACK: 0x20 0x02 <flags> <return code>
      if (!this.connected && d.length >= 4 && d[0] === 0x20) {
        if (d[3] !== 0) {
          this.o.log(`MQTT: broker refused the connection (code ${d[3]}${d[3] === 5 ? ", wrong user or password" : ""})`);
          sock.destroy();
          return;
        }
        this.connected = true;
        this.backoff = 2_000;
        this.o.log(`MQTT: connected to ${u.host}`);
        this.ping = setInterval(() => sock.write(Buffer.from([0xc0, 0x00])), (KEEPALIVE / 2) * 1000);
        this.onConnect();
      }
    });
    const down = (why: string) => {
      if (this.sock !== sock || this.stopped) return;
      if (this.connected) this.o.log(`MQTT: connection lost (${why})`);
      this.connected = false;
      clearInterval(this.ping);
      this.sock = undefined;
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.start(), this.backoff);
      this.backoff = Math.min(this.backoff * 2, 60_000);
    };
    sock.on("error", (e) => down(e.message));
    sock.on("close", () => down("closed"));
  }

  publish(topic: string, payload: string, retain = true) {
    if (this.connected) this.sock?.write(publishPacket(topic, payload, retain));
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retry);
    clearInterval(this.ping);
    if (this.connected) this.sock?.write(Buffer.from([0xe0, 0x00])); // DISCONNECT
    this.sock?.destroy();
  }
}
