<p align="center"><img src="docs/logo.svg" width="96" alt="ThreadFlow"></p>

# ThreadFlow

**English** · [Deutsch](README.de.md)

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-26-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 26">
  <a href="https://github.com/Schnuecks/threadflow/pkgs/container/threadflow"><img src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white" alt="Docker ready"></a>
  <img src="https://img.shields.io/badge/platform-amd64%20%7C%20arm64-E4572E" alt="Platform amd64 and arm64">
  <img src="https://img.shields.io/badge/Matter-matter.js%20server-8B7BFF" alt="Matter: matter.js server">
  <a href="https://github.com/Schnuecks/threadflow/actions/workflows/ci.yml"><img src="https://github.com/Schnuecks/threadflow/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-4C9A2A" alt="License AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/maintained-yes-4C9A2A" alt="Maintained">
</p>

**Your Thread network in 3D – and what is wrong with it.** ThreadFlow shows every router, border router and end device of your Thread mesh as a live 3D graph: who hears whom, how well, where data flows. Then it tells you, in plain language, what is wrong and what to do about it.

![The mesh in 3D](docs/screenshots/mesh.png)

## Features

### See the mesh

- **Live 3D graph in layers:** border routers on top, the router backbone in the middle, end devices and sleepy sensors below. Changes appear as they happen.
- **Link quality at a glance:** green, amber and red links from the Thread route tables, with signal strength (dBm) and frame error rate from the devices' neighbour tables
- **Data flow:** particles on busy links run faster and denser, from the routers' packet counters
- **Explode** (or `E`) blasts the mesh apart so every single link can be seen; **focus** (double-click) hides everything more than 1, 2 or 3 hops away; dragged devices stay where you drop them
- **The network as a whole:** channel, PAN IDs, mesh-local prefix (never the keys), partitions, OMR prefixes, all border routers and other Thread networks nearby
- **Spectrum:** how noisy every Thread channel is, measured by your border router's radio, and whether another channel would be clearly quieter
- **Firmware updates:** for every device, whether a newer firmware is published in the Matter ledger (DCL), and which betas are waiting on the test net, with release notes where the vendor provides them
- **Names from Home Assistant:** the names and rooms you gave your devices there, instead of factory names

### Understand what is wrong

- **A diagnosis that explains:** restarting devices, a leader that goes quiet or loses frames, interference (good signal, many lost packets), devices that lose frames with every neighbour, bottleneck routers, a single border router, a split mesh, changing OMR prefixes, Wi-Fi channel overlap, weak parents, hung Matter sessions, duplicate names, outdated firmware, full controller slots and more. Every finding says what it means and what to do, and the affected devices pulse in the mesh.
- **Device swaps, recognised on their own:** when a new device takes an old one's place – its entities moved over in Home Assistant, or it simply carries the same name – the history continues in the new device and a "will be replaced" mark is settled. A wrong guess can be undone.
- **A fair health score:** one device can only cost so much, so a single broken lamp does not look like a broken mesh. Mark a device as a **known problem** ("will be replaced") and it stops counting; **acknowledge** the findings after a busy day to start counting afresh.
- **What if:** switch off any device in a simulation and see which routers would be cut off and which end devices would have to find a new parent; the network panel lists the routers the mesh would miss most. Nothing is sent to the devices.
- **Before and after:** charts of frame errors, signal and data flow for every device and link. Mark a change ("moved the border router") and ThreadFlow compares the mesh before and after it; channel and prefix changes are marked by themselves.
- **Hung devices:** when the Thread mesh says a device is on the radio but Matter gets no answer – the classic hung session after a power cut – ThreadFlow says so and reconnects it with one click, or on its own

### Manage devices

- **Identify** a device (it blinks or beeps), **rename** it, **re-interview** or **ping** it
- **Controllers (fabrics):** see which controllers a device belongs to, share it with another one via setup code and QR code, or remove one. The Matter server's own fabric cannot be removed, and removing one asks you to type the device name.
- **Add devices:** type or paste the setup code, or scan the QR code with the camera. ThreadFlow checks the code first, tells you what it needs (a button press, the vendor's app, Bluetooth), hands the Thread credentials from the border router to the Matter server when they are missing, and names the device right away.
- Every action asks first and shows up in the device's history

### Stay informed

- **Home Assistant:** health score, frame error rate, routers, devices, warnings and a problem sensor through MQTT discovery
- **Notifications** via Pushover, ntfy or a webhook – once a problem has lasted, and again when it is resolved

| Diagnosis | A device |
| --- | --- |
| ![Diagnosis with findings and advice](docs/screenshots/diagnosis.png) | ![Device panel with actions and links](docs/screenshots/device.png) |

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
| `DIAG_REFRESH_SECONDS` | `300` | How often to query the Thread diagnostics over the radio (shifted at random by up to a tenth, at most 5 minutes) |
| `PORT` | `8080` | Port of the web interface |
| `DATA_DIR` | `/data` | Where the history for the diagnosis is kept (SQLite); mount a volume here |
| `READ_ONLY` | `false` | `true` turns off all device actions and UI changes |
| `THREADFLOW_LANG` | `en` | Language of Home Assistant entity names and notifications (`de`, `en`) |
| `PUBLIC_URL` | – | Address of ThreadFlow, linked from the Home Assistant device page |
| `FIRMWARE_CHECK` | `true` | Look up firmware updates in the Matter DCL (only vendor and product id are sent) and, for Nabu Casa radios in `otbr-info.json`, on GitHub; local versions from `otbr-info.json` are still shown when `false` |
| `FIRMWARE_BETA` | `true` | Also show betas from the DCL test net |
| `OTBR_INFO_FILE` | `$DATA_DIR/otbr-info.json` | Versions written by `tools/otbr-info.sh` |
| `SNIFFER_DEVICE` | – | Serial port of a sniffer radio, see [Sniffer](#sniffer-optional) |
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

ThreadFlow has no login of its own. Run it in your home network or behind a reverse proxy with HTTPS and authentication, or set `READ_ONLY=true`. Behind a reverse proxy, forward the `Host` header, disable response buffering for `/api/events` (SSE), and allow at least a 5-minute timeout for `/api/actions` (adding devices).

## Spectrum (optional)

ThreadFlow can show how noisy every Thread channel is, measured by your OpenThread border router's own radio. ThreadFlow cannot run commands in the border router's container, so a small script on the host does the scanning: `tools/otbr-spectrum.sh` appends a few energy scans to `spectrum.jsonl` in ThreadFlow's data directory. Run it every five minutes, e.g. with cron:

```
*/5 * * * * /path/to/otbr-spectrum.sh /path/to/threadflow-data/spectrum.jsonl
```

Each scan takes the border router off its channel for about half a second. After a day ThreadFlow knows which channels are quiet and tells you when another allowed channel is clearly quieter than yours.

## When adding a device fails

ThreadFlow checks a few things before it starts, explains a failure and what to do next, offers a retry and, after two failed attempts, points to pairing through your controller's phone app. Recent attempts are kept without their setup codes.

To see why a device that joined the mesh cannot be reached, run `tools/commission-trace.sh` on the Matter server's host while adding it. It writes a timeline of the server's commissioning steps and of pings to the device's address.

## Border router firmware (optional)

For your own OpenThread border router, ThreadFlow can show the border router software and the firmware of its radio, and for Nabu Casa radios (ZBT-2, ZBT-1/SkyConnect) compare it with their stable and beta releases. Like the spectrum, the versions come from a small host script, `tools/otbr-info.sh`, which writes `otbr-info.json` into ThreadFlow's data directory. A few times a day is plenty:

```
0 */6 * * * /path/to/otbr-info.sh /path/to/threadflow-data/otbr-info.json
```

## Sniffer (optional)

The Thread diagnostics only count packets per device. With a sniffer, ThreadFlow hears the frames themselves and shows, per link, how many frames had to be sent again because no acknowledgement came, and for battery devices how often they wake up to ask their parent for data. Other networks on the same channel are counted as well.

The sniffer is an ESP32-C5, ESP32-C6 or ESP32-H2 board plugged into the machine that runs ThreadFlow. It only listens; ThreadFlow tunes it to your network's channel. It reads the frame headers, which are not encrypted, so it never needs your network key. Signal strength is measured where the sniffer stands, not at the receiver, and it only hears what reaches it: put it somewhere central.

1. Download `threadflow-sniffer-<chip>.bin` from the [latest release](https://github.com/Schnuecks/threadflow/releases/latest) and flash it at offset `0x0`, e.g. with esptool:

   ```sh
   esptool write-flash 0x0 threadflow-sniffer-esp32c5.bin
   ```

   The firmware talks over the chip's built-in USB port. On boards with two USB connectors, use the one labelled USB, not UART.

2. Pass the port into the container and name it in `SNIFFER_DEVICE`. Docker cannot take the stable names from `/dev/serial/by-id/` directly, because they contain colons. Either use the current name (it can change after a reboot or replugging):

   ```sh
   ls -l /dev/serial/by-id/    # e.g. usb-Espressif_USB_JTAG_serial_debug_unit_…-if00 -> ../../ttyACM1
   docker run … --device /dev/ttyACM1:/dev/sniffer --group-add dialout -e SNIFFER_DEVICE=/dev/sniffer ghcr.io/schnuecks/threadflow:latest
   ```

   or give it a stable name of your own with a udev rule (`/etc/udev/rules.d/99-threadflow-sniffer.rules`, the serial number is in the `by-id` name):

   ```
   SUBSYSTEM=="tty", ATTRS{idVendor}=="303a", ATTRS{serial}=="XX:XX:XX:XX:XX:XX", SYMLINK+="threadflow-sniffer"
   ```

   and pass `--device /dev/threadflow-sniffer:/dev/sniffer`. If serial ports on your host belong to a group other than `dialout`, use its number in `--group-add` (`stat -c %g /dev/ttyACM1`).

Battery devices do not tell Matter their radio address. ThreadFlow learns it from the sniffer: when a device's report reaches the Matter server, the device has just sent to its parent. After a few reports the data requests appear on the device.

The firmware is Zephyr's IEEE 802.15.4 sniffer sample, built by `firmware/sniffer/build.sh`.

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

## Feedback

Bug reports and ideas are welcome as [GitHub issues](https://github.com/Schnuecks/threadflow/issues).

## License

Copyright (C) 2026 Schnuecks

ThreadFlow is free software under the [GNU Affero General Public License, version 3](LICENSE) (AGPL-3.0). You may use, modify and share it. If you distribute a modified version or offer it to others over a network, you must make the source code of your version available to them under the same license. The program is provided without any warranty.

The client bundles [three.js](https://threejs.org) and [3d-force-graph](https://github.com/vasturiano/3d-force-graph) (MIT) and the Inter, Space Grotesk and JetBrains Mono fonts (SIL Open Font License). ThreadFlow serves them itself, so the page loads nothing from other servers.

If ThreadFlow is useful to you, you can [buy me a coffee on Ko-fi](https://ko-fi.com/schnuecks).
