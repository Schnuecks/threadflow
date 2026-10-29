# ThreadFlow

**Your Thread network in 3D.** ThreadFlow shows every router, border router and end device of your Thread mesh as a live 3D graph: who hears whom, how well, and which links are weak.

[Deutsch](README.de.md)

## What you see

- **Hung devices:** when the Thread mesh says a device is on the radio but Matter gets no answer – the classic hung session after a power cut – ThreadFlow says so and reconnects it with one click, or on its own
- **Diagnosis that explains:** ThreadFlow checks the mesh as a whole and over time – restarting devices, interference (good signal, many lost packets), devices that lose frames with every neighbour, bottleneck routers, a single border router, splits, changing OMR prefixes, Wi-Fi channel overlap, weak parents, duplicate names, outdated firmware, full controller slots and more. Every finding says what it means and what to do, and the affected devices pulse in the mesh. A health score sums it up; one device can only cost so much, so a single broken lamp does not look like a broken mesh. A device you already know about (say, it will be replaced) can be marked as a known problem, and after a busy day the findings can be acknowledged to start counting afresh.
- **Built to impress:** glowing devices and links, a starfield, holographic rings for the layers, and an *Explode* button (or `E`) that blasts the mesh apart so every single link can be seen. Effects can be switched off for slower devices; dragged devices stay where you drop them
- **The mesh in layers:** border routers on top, the router backbone in the middle, end devices and sleepy sensors below
- **Link quality at a glance:** green, amber and red links from the Thread route tables, with the signal strength (dBm) and frame error rate the Matter devices report
- **Every device:** role, extended address, RLOC16, Matter node, vendor and error counters in the side panel
- **Before and after:** charts of frame errors, signal and data flow for every device and link; mark a change ("moved the border router") and ThreadFlow compares the mesh before and after it. Channel and prefix changes are marked by themselves.
- **Data flow:** particles on busy links run faster and denser, scaled to the busiest link of your mesh, from the routers' packet counters (Thread counts per device, so a link shows the rate of its quieter end)
- **Focus:** double-click a device (or *Focus* in its panel) to hide everything more than 1, 2 or 3 hops away
- **The weakest links** of the whole network in one list
- **Device actions:** identify a device (it blinks or beeps), set the name stored in the device, re-interview it, ping it. See which controllers (fabrics) a device belongs to, share it with another controller via setup code and QR code, or remove a controller. The Matter server's own fabric cannot be removed, and removing one asks you to type the device name. Every action asks first and shows up in the device's history.
- **Live updates** as devices come and go
- **The network as a whole:** click the network name for channel, PAN IDs and mesh-local prefix (never the keys), router count, partitions, OMR prefixes, all border routers and other Thread networks nearby, with plain-language findings such as a split mesh
- **Add devices:** type or paste the setup code, or scan the QR code with the camera. ThreadFlow checks the code first, tells you what it needs (a button press, the vendor's app, Bluetooth), hands the Thread network credentials from the border router to the Matter server when they are missing, and names the device right away.

## Requirements

- The [matter.js server](https://github.com/matter-js/matterjs-server) with a Thread network. It provides the Thread diagnostics; with the older python-matter-server ThreadFlow only sees the Matter devices, not the routers between them.
- Optional: the REST API of an **OpenThread border router** (port 8081)
- To add brand-new devices: Bluetooth on the Matter server (matter.js server: `BLUETOOTH_ADAPTER`). Devices shared from another app (Apple Home, Google Home, …) are added over the network without it.
- Scanning QR codes needs HTTPS (or localhost), as browsers only allow the camera there

## Quick start

```sh
docker run -d --name threadflow --network host -v threadflow-data:/data ghcr.io/schnuecks/threadflow:latest
```

Open `http://<host>:8080`. ThreadFlow looks for the Matter server on its usual addresses and for the border router via the Matter server. If it does not find them, set the addresses yourself:

| Variable | Default | Meaning |
| --- | --- | --- |
| `MATTER_SERVER_URL` | found automatically | WebSocket address of the Matter server, e.g. `ws://192.168.1.10:5580/ws` |
| `OTBR_URL` | found automatically | REST API of the OpenThread border router, e.g. `http://192.168.1.10:8081` |
| `DIAG_REFRESH_SECONDS` | `300` | How often to query the Thread diagnostics over the radio |
| `PORT` | `8080` | Port of the web interface |
| `DATA_DIR` | `/data` | Where the history for the diagnosis is kept (SQLite); mount a volume here |
| `READ_ONLY` | `false` | `true` turns off all device actions |
| `THREADFLOW_LANG` | `en` | Language of Home Assistant entity names and notifications (`de`, `en`) |
| `PUBLIC_URL` | – | Address of ThreadFlow, linked from the Home Assistant device page |
| `AUTO_REVIVE` | `false` | `true` re-interviews devices whose Matter connection hangs (radio alive, Matter silent), at most once an hour each |

### Home Assistant

With `MQTT_URL` ThreadFlow appears in Home Assistant through MQTT discovery as the device *ThreadFlow*: health score (findings as attributes), mesh frame error rate, routers, devices, unreachable devices, warnings, channel, and a problem sensor for automations.

| Variable | Meaning |
| --- | --- |
| `MQTT_URL` | e.g. `mqtt://192.168.1.10:1883` or `mqtts://…:8883` |
| `MQTT_USER`, `MQTT_PASSWORD` / `MQTT_PASSWORD_FILE` | broker credentials |
| `MQTT_DISCOVERY_PREFIX` | default `homeassistant` |

Device names you gave in Home Assistant often exist only there; the device itself keeps its factory name. With `HA_URL` and a long-lived access token (HA profile → Security) ThreadFlow shows the Home Assistant name and room of every Matter device that HA and ThreadFlow share through the same Matter server, and picks up renames within ten minutes.

| Variable | Meaning |
| --- | --- |
| `HA_URL` | e.g. `http://192.168.1.10:8123` |
| `HA_TOKEN` / `HA_TOKEN_FILE` | long-lived access token |

### Notifications

New warnings and critical findings are sent once they have lasted two minutes, and a short "resolved" message once they have been gone for five. Whatever exists when ThreadFlow starts is taken as known.

| Variable | Meaning |
| --- | --- |
| `PUSHOVER_TOKEN`, `PUSHOVER_USER` (or `_FILE`) | Pushover |
| `NTFY_URL`, `NTFY_TOKEN` (or `_FILE`) | ntfy topic, e.g. `https://ntfy.sh/my-thread` |
| `WEBHOOK_URL` | POSTs `{source, title, message, severity}` as JSON |
| `NOTIFY_LEVEL` | `warning` (default) or `critical` |

A Compose example is in [compose.example.yml](compose.example.yml).

ThreadFlow has no login of its own. Run it in your home network or behind a reverse proxy with authentication, or set `READ_ONLY=true`.

## Spectrum (optional)

ThreadFlow can show how noisy every Thread channel is, measured by your OpenThread border router's own radio. ThreadFlow cannot run commands in the border router's container, so a small script on the host does the scanning: `tools/otbr-spectrum.sh` appends a few energy scans to `spectrum.jsonl` in ThreadFlow's data directory. Run it every five minutes, e.g. with cron:

```
*/5 * * * * /path/to/otbr-spectrum.sh /path/to/threadflow-data/spectrum.jsonl
```

Each scan takes the border router off its channel for about half a second. After a day ThreadFlow knows which channels are quiet and tells you when another allowed channel is clearly quieter than yours.

## How it works

Apart from the actions you start yourself, ThreadFlow only reads. The Matter server's Thread diagnostics give the routers and their links, the Matter devices give names, availability and their neighbor tables. To keep radio traffic low, fresh diagnostics are only requested every five minutes, and sleepy devices are never polled.

## Development

```sh
npm install
npm run dev    # server on :8080 and the client with hot reload on :5173
npm test
npm run check  # type check
```

Node 26 runs the TypeScript sources of the server directly.

## License

[AGPL-3.0](LICENSE)

If ThreadFlow is useful to you, you can [buy me a coffee on Ko-fi](https://ko-fi.com/schnuecks).
