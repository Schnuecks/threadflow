<p align="center"><img src="docs/logo.svg" width="96" alt="ThreadFlow"></p>

# ThreadFlow

[English](README.md) · **Deutsch**

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-26-5FA04E?logo=nodedotjs&logoColor=white" alt="Node.js 26">
  <a href="https://github.com/Schnuecks/threadflow/pkgs/container/threadflow"><img src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white" alt="Docker ready"></a>
  <img src="https://img.shields.io/badge/platform-amd64%20%7C%20arm64-E4572E" alt="Platform amd64 und arm64">
  <img src="https://img.shields.io/badge/Matter-matter.js%20server-8B7BFF" alt="Matter: matter.js server">
  <a href="https://github.com/Schnuecks/threadflow/actions/workflows/ci.yml"><img src="https://github.com/Schnuecks/threadflow/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-4C9A2A" alt="License AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/maintained-yes-4C9A2A" alt="Maintained">
</p>

**Dein Thread-Netz in 3D – und was damit los ist.** ThreadFlow zeigt alle Router, Border Router und Endgeräte deines Thread-Netzes als lebendigen 3D-Graphen: wer wen hört, wie gut, wo Daten fließen. Und es sagt dir verständlich, was nicht stimmt und was du dagegen tun kannst.

![Das Netz in 3D](docs/screenshots/mesh.png)

## Funktionen

### Das Netz sehen

- **Live-3D-Graph in Ebenen:** Border Router oben, das Router-Rückgrat in der Mitte, Endgeräte und schlafende Sensoren unten. Änderungen erscheinen sofort.
- **Verbindungsqualität auf einen Blick:** grüne, gelbe und rote Verbindungen aus den Thread-Routentabellen, mit Signalstärke (dBm) und Fehlerrate aus den Nachbartabellen der Geräte
- **Datenfluss:** Partikel auf viel genutzten Verbindungen laufen schneller und dichter, berechnet aus den Paketzählern der Router
- **Explosion** (oder `E`) sprengt das Netz auseinander, sodass jede einzelne Verbindung zu sehen ist; **Fokus** (Doppelklick) blendet alles aus, was mehr als 1, 2 oder 3 Sprünge entfernt ist; verschobene Geräte bleiben, wo du sie ablegst
- **Das ganze Netz:** Kanal, PAN-IDs, Mesh-Local-Präfix (nie die Schlüssel), Partitionen, OMR-Präfixe, alle Border Router und andere Thread-Netze in der Nähe
- **Spektrum:** wie verrauscht jeder Thread-Kanal ist, gemessen mit dem Funkmodul deines Border Routers, und ob ein anderer Kanal deutlich ruhiger wäre
- **Firmware-Updates:** für jedes Gerät, ob im Matter-Verzeichnis (DCL) eine neuere Firmware veröffentlicht ist und welche Betas im Testnetz warten, mit Release Notes, wo der Hersteller welche bereitstellt
- **Namen aus Home Assistant:** die Namen und Räume, die du dort vergeben hast, statt der Werksnamen

### Verstehen, was los ist

- **Eine Diagnose, die erklärt:** Geräte, die ständig neu starten, ein Leader, der verstummt oder Pakete verliert, Funkstörungen (guter Pegel, viele verlorene Pakete), Geräte, die mit allen Nachbarn Pakete verlieren, Router als Nadelöhr, nur ein Border Router, ein gespaltenes Netz, wechselnde OMR-Präfixe, Überlappung mit WLAN-Kanälen, schwache Elternrouter, hängende Matter-Sitzungen, doppelte Namen, veraltete Firmware, volle Controller-Plätze und mehr. Jeder Befund sagt, was er bedeutet und was zu tun ist, und die betroffenen Geräte pulsieren im Netz.
- **Gerätetausch, von selbst erkannt:** Nimmt ein neues Gerät den Platz eines alten ein – die Entitäten sind in Home Assistant umgezogen oder es trägt einfach denselben Namen –, läuft der Verlauf im neuen Gerät weiter, und eine Markierung „wird ersetzt“ erledigt sich. Ein Fehlgriff lässt sich rückgängig machen.
- **Ein fairer Gesundheitswert:** Ein einzelnes Gerät kostet nur begrenzt Punkte, damit eine kaputte Lampe nicht wie ein kaputtes Netz aussieht. Markiere ein Gerät als **bekanntes Problem** („wird ersetzt“), dann zählt es nicht mehr; **bestätige** die Diagnose nach einem unruhigen Tag, um neu zu zählen.
- **Was wäre wenn:** ein beliebiges Gerät in einer Simulation ausschalten und sehen, welche Router abgeschnitten wären und welche Endgeräte sich einen neuen Router suchen müssten; das Netzwerk-Panel listet die Router, auf die das Netz am wenigsten verzichten kann. An die Geräte geht dabei nichts.
- **Vorher und nachher:** Verläufe von Fehlerrate, Signal und Datenfluss für jedes Gerät und jede Verbindung. Markiere eine Änderung („Border Router umgestellt“), und ThreadFlow vergleicht das Netz davor und danach; Kanal- und Präfixwechsel markiert es selbst.
- **Hängende Geräte:** Sagt das Thread-Netz, dass ein Gerät funkt, Matter aber keine Antwort bekommt – die typische hängende Sitzung nach einem Stromausfall –, meldet ThreadFlow das und verbindet es per Klick neu, oder von selbst

### Geräte verwalten

- Gerät **identifizieren** (es blinkt oder piept), **umbenennen**, **neu abfragen** oder **anpingen**
- **Controller (Fabrics):** sehen, zu welchen Controllern ein Gerät gehört, es per Kopplungscode und QR-Code mit einem weiteren teilen oder einen entfernen. Die Fabric des Matter-Servers selbst lässt sich nicht entfernen, und beim Entfernen musst du den Gerätenamen eintippen.
- **Geräte koppeln:** Kopplungscode eintippen oder einfügen, oder den QR-Code mit der Kamera scannen. ThreadFlow prüft den Code vorher, sagt dir, was nötig ist (Tastendruck, Hersteller-App, Bluetooth), gibt dem Matter-Server bei Bedarf die Thread-Zugangsdaten vom Border Router und benennt das Gerät gleich.
- Jede Aktion fragt vorher nach und erscheint im Verlauf des Geräts

### Auf dem Laufenden bleiben

- **Home Assistant:** Gesundheitswert, Fehlerrate, Router, Geräte, Warnungen und ein Problem-Sensor per MQTT-Discovery
- **Benachrichtigungen** per Pushover, ntfy oder Webhook – wenn ein Problem anhält, und noch einmal, wenn es behoben ist

| Diagnose | Ein Gerät |
| --- | --- |
| ![Diagnose mit Befunden und Ratschlägen](docs/screenshots/diagnosis.png) | ![Gerätepanel mit Aktionen und Verbindungen](docs/screenshots/device.png) |

## Voraussetzungen

- Der [matter.js-Server](https://github.com/matter-js/matterjs-server) mit Thread-Netz. Er liefert die Thread-Diagnose; mit dem älteren python-matter-server sieht ThreadFlow nur die Matter-Geräte, nicht die Router dazwischen.
- Optional: die REST-API eines **OpenThread Border Routers** (Port 8081)
- Für fabrikneue Geräte: Bluetooth am Matter-Server (matter.js-Server: `BLUETOOTH_ADAPTER`). Geräte, die eine andere App teilt (Apple Home, Google Home, …), kommen auch ohne übers Netz.
- QR-Codes scannen geht nur über HTTPS (oder localhost), weil Browser die Kamera nur dort freigeben

## Schnellstart

```sh
docker run -d --name threadflow --network host -v threadflow-data:/data ghcr.io/schnuecks/threadflow:latest
```

Dann `http://<host>:8080` öffnen. ThreadFlow sucht den Matter-Server unter den üblichen Adressen und den Border Router über den Matter-Server. Klappt das nicht, gibst du die Adressen selbst an:

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `MATTER_SERVER_URL` | automatisch | WebSocket-Adresse des Matter-Servers, z. B. `ws://192.168.1.10:5580/ws` |
| `OTBR_URL` | automatisch | REST-API des OpenThread Border Routers, z. B. `http://192.168.1.10:8081` |
| `DIAG_REFRESH_SECONDS` | `300` | Wie oft die Thread-Diagnose über Funk abgefragt wird (zufällig um bis zu ein Zehntel verschoben, höchstens 5 Minuten) |
| `PORT` | `8080` | Port der Weboberfläche |
| `DATA_DIR` | `/data` | Wo der Verlauf für die Diagnose liegt (SQLite); hier ein Volume einhängen |
| `READ_ONLY` | `false` | `true` schaltet alle Geräte-Aktionen und Änderungen in der Oberfläche ab |
| `THREADFLOW_LANG` | `en` | Sprache der Entitätsnamen in Home Assistant und der Benachrichtigungen (`de`, `en`) |
| `PUBLIC_URL` | – | Adresse von ThreadFlow, verlinkt auf der Geräteseite in Home Assistant |
| `FIRMWARE_CHECK` | `true` | Firmware-Updates in der Matter-DCL (gesendet werden nur Hersteller- und Produkt-ID) und bei Nabu-Casa-Funksticks in `otbr-info.json` auf GitHub nachschlagen; lokale Versionen aus `otbr-info.json` werden auch bei `false` angezeigt |
| `FIRMWARE_BETA` | `true` | Auch Betas aus dem Testnetz der DCL anzeigen |
| `OTBR_INFO_FILE` | `$DATA_DIR/otbr-info.json` | Von `tools/otbr-info.sh` geschriebene Versionen |
| `SNIFFER_DEVICE` | – | Serielle Schnittstelle eines Sniffer-Funkmoduls, siehe [Sniffer](#sniffer-optional) |
| `AUTO_REVIVE` | `false` | `true` verbindet Geräte, deren Matter-Verbindung hängt (Funk lebt, Matter schweigt), selbst neu – höchstens einmal pro Stunde je Gerät |

### Home Assistant

Mit `MQTT_URL` erscheint ThreadFlow per MQTT-Discovery in Home Assistant als Gerät *ThreadFlow*: Gesundheitswert (Befunde als Attribute), Fehlerquote im Netz, Router, Geräte, nicht erreichbare Geräte, Warnungen, Kanal und ein Problem-Sensor für Automationen.

| Variable | Bedeutung |
| --- | --- |
| `MQTT_URL` | z. B. `mqtt://192.168.1.10:1883` oder `mqtts://…:8883` |
| `MQTT_USER`, `MQTT_PASSWORD` / `MQTT_PASSWORD_FILE` | Zugang zum Broker |
| `MQTT_DISCOVERY_PREFIX` | Standard `homeassistant` |

Namen, die du in Home Assistant vergeben hast, stehen oft nur dort; das Gerät selbst behält seinen Werksnamen. Mit `HA_URL` und einem langlebigen Zugriffstoken (HA-Profil → Sicherheit) zeigt ThreadFlow für jedes Matter-Gerät, das HA und ThreadFlow über denselben Matter-Server teilen, den Namen und Raum aus Home Assistant und übernimmt Umbenennungen innerhalb von zehn Minuten.

| Variable | Bedeutung |
| --- | --- |
| `HA_URL` | z. B. `http://192.168.1.10:8123` |
| `HA_TOKEN` / `HA_TOKEN_FILE` | langlebiges Zugriffstoken |

### Benachrichtigungen

Neue Warnungen und kritische Befunde werden gemeldet, sobald sie zwei Minuten bestehen, und mit einem kurzen „Behoben“, wenn sie fünf Minuten weg sind. Was beim Start von ThreadFlow schon besteht, gilt als bekannt.

| Variable | Bedeutung |
| --- | --- |
| `PUSHOVER_TOKEN`, `PUSHOVER_USER` (oder `_FILE`) | Pushover |
| `NTFY_URL`, `NTFY_TOKEN` (oder `_FILE`) | ntfy-Thema, z. B. `https://ntfy.sh/mein-thread` |
| `WEBHOOK_URL` | schickt `{source, title, message, severity}` als JSON per POST |
| `NOTIFY_LEVEL` | `warning` (Standard) oder `critical` |

Ein Compose-Beispiel steht in [compose.example.yml](compose.example.yml).

ThreadFlow hat keine eigene Anmeldung. Betreibe es im Heimnetz oder hinter einem Reverse Proxy mit HTTPS und Anmeldung, oder setze `READ_ONLY=true`. Hinter einem Reverse Proxy sollte der `Host`-Header weitergereicht, das Buffering für `/api/events` (SSE) abgeschaltet und das Timeout für `/api/actions` (Geräte koppeln) auf mindestens 5 Minuten gestellt sein.

## Spektrum (optional)

ThreadFlow kann zeigen, wie verrauscht jeder Thread-Kanal ist, gemessen mit dem Funkmodul deines OpenThread Border Routers. ThreadFlow kann im Container des Border Routers keine Befehle ausführen, deshalb misst ein kleines Skript auf dem Host: `tools/otbr-spectrum.sh` hängt ein paar Energiescans an `spectrum.jsonl` im Datenordner von ThreadFlow an. Lass es alle fünf Minuten laufen, zum Beispiel per cron:

```
*/5 * * * * /pfad/zu/otbr-spectrum.sh /pfad/zu/threadflow-daten/spectrum.jsonl
```

Jeder Scan nimmt den Border Router etwa eine halbe Sekunde von seinem Kanal. Nach einem Tag weiß ThreadFlow, welche Kanäle ruhig sind, und meldet, wenn ein anderer erlaubter Kanal deutlich ruhiger ist als deiner.

## Wenn das Koppeln scheitert

ThreadFlow prüft vorher ein paar Dinge, erklärt einen Fehlschlag und was als Nächstes zu tun ist, bietet einen neuen Versuch an und weist nach zwei Fehlversuchen auf das Koppeln über die Handy-App deines Controllers hin. Die letzten Versuche werden ohne Kopplungscodes aufgehoben.

Um zu sehen, warum ein Gerät im Thread-Netz ist, aber nicht erreicht wird, starte beim Koppeln `tools/commission-trace.sh` auf dem Host des Matter-Servers. Es schreibt die Kopplungsschritte des Servers und Pings an die Adresse des Geräts als Zeitverlauf mit.

## Border-Router-Firmware (optional)

Für deinen eigenen OpenThread Border Router kann ThreadFlow die Border-Router-Software und die Firmware des Funkchips zeigen und sie bei Funksticks von Nabu Casa (ZBT-2, ZBT-1/SkyConnect) mit deren stabilen und Beta-Releases vergleichen. Wie beim Spektrum liefert ein kleines Skript auf dem Host die Versionen: `tools/otbr-info.sh` schreibt `otbr-info.json` in den Datenordner von ThreadFlow. Ein paarmal am Tag reicht:

```
0 */6 * * * /pfad/zu/otbr-info.sh /pfad/zu/threadflow-daten/otbr-info.json
```

## Sniffer (optional)

Die Thread-Diagnose zählt Pakete nur je Gerät. Mit einem Sniffer hört ThreadFlow die Funkpakete selbst und zeigt je Verbindung, wie viele Pakete erneut gesendet werden mussten, weil keine Bestätigung kam, und bei Batteriegeräten, wie oft sie aufwachen und ihren Elternknoten nach Daten fragen. Andere Netze auf demselben Kanal werden mitgezählt.

Der Sniffer ist ein ESP32-C5-, ESP32-C6- oder ESP32-H2-Board am Rechner, auf dem ThreadFlow läuft. Er hört nur zu; ThreadFlow stellt ihn auf den Kanal deines Netzes. Er liest die Kopfzeilen der Pakete, die nicht verschlüsselt sind, und braucht deshalb nie deinen Netzwerkschlüssel. Die Signalstärke wird am Standort des Sniffers gemessen, nicht beim Empfänger, und er hört nur, was bei ihm ankommt: Stell ihn möglichst zentral auf.

1. Lade `threadflow-sniffer-<chip>.bin` aus dem [neuesten Release](https://github.com/Schnuecks/threadflow/releases/latest) und flashe es an Adresse `0x0`, z. B. mit esptool:

   ```sh
   esptool write-flash 0x0 threadflow-sniffer-esp32c5.bin
   ```

   Die Firmware spricht über den eingebauten USB-Anschluss des Chips. Bei Boards mit zwei USB-Buchsen nimm die mit der Aufschrift USB, nicht UART.

2. Reiche die Schnittstelle in den Container und nenne sie in `SNIFFER_DEVICE`. Die festen Namen aus `/dev/serial/by-id/` nimmt Docker nicht direkt an, weil sie Doppelpunkte enthalten. Nimm entweder den aktuellen Namen (er kann sich nach einem Neustart oder Umstecken ändern):

   ```sh
   ls -l /dev/serial/by-id/    # z. B. usb-Espressif_USB_JTAG_serial_debug_unit_…-if00 -> ../../ttyACM1
   docker run … --device /dev/ttyACM1:/dev/sniffer --group-add dialout -e SNIFFER_DEVICE=/dev/sniffer ghcr.io/schnuecks/threadflow:latest
   ```

   oder gib ihm mit einer udev-Regel einen eigenen festen Namen (`/etc/udev/rules.d/99-threadflow-sniffer.rules`, die Seriennummer steht im `by-id`-Namen):

   ```
   SUBSYSTEM=="tty", ATTRS{idVendor}=="303a", ATTRS{serial}=="XX:XX:XX:XX:XX:XX", SYMLINK+="threadflow-sniffer"
   ```

   und übergib `--device /dev/threadflow-sniffer:/dev/sniffer`. Gehören serielle Schnittstellen auf deinem Rechner einer anderen Gruppe als `dialout`, nimm deren Nummer für `--group-add` (`stat -c %g /dev/ttyACM1`).

Batteriegeräte nennen Matter ihre Funkadresse nicht. ThreadFlow lernt sie über den Sniffer: Wenn eine Meldung eines Geräts beim Matter-Server ankommt, hat das Gerät gerade an seinen Elternknoten gesendet. Nach ein paar Meldungen stehen die Datenabfragen am Gerät.

Die Firmware ist das IEEE-802.15.4-Sniffer-Beispiel von Zephyr, gebaut von `firmware/sniffer/build.sh`.

## Wie es funktioniert

Abgesehen von den Aktionen, die du selbst startest, liest ThreadFlow nur. Die Thread-Diagnose des Matter-Servers liefert die Router und ihre Verbindungen, die Matter-Geräte liefern Namen, Erreichbarkeit und ihre Nachbartabellen. Damit wenig Funkverkehr entsteht, fragt ThreadFlow die Diagnose nur alle fünf Minuten frisch ab und weckt schlafende Geräte nie.

## Entwicklung

```sh
npm install
npm run dev    # Server auf :8080, Client mit Hot Reload auf :5173
npm test
npm run check  # Typprüfung
```

Node 26 führt die TypeScript-Quellen des Servers direkt aus.

## Feedback

Fehlermeldungen und Ideen sind als [GitHub-Issues](https://github.com/Schnuecks/threadflow/issues) willkommen.

## Lizenz

Copyright (C) 2026 Schnuecks

ThreadFlow ist freie Software unter der [GNU Affero General Public License, Version 3](LICENSE) (AGPL-3.0). Du darfst es nutzen, verändern und weitergeben. Wenn du eine veränderte Fassung weitergibst oder anderen über ein Netzwerk anbietest, musst du ihnen den Quellcode deiner Fassung unter derselben Lizenz zugänglich machen. Das Programm kommt ohne jede Gewährleistung.

Der Client enthält [three.js](https://threejs.org) und [3d-force-graph](https://github.com/vasturiano/3d-force-graph) (MIT) sowie die Schriften Inter, Space Grotesk und JetBrains Mono (SIL Open Font License). ThreadFlow liefert sie selbst aus, die Seite lädt also nichts von fremden Servern.

Wenn dir ThreadFlow hilft, kannst du mir [auf Ko-fi einen Kaffee ausgeben](https://ko-fi.com/schnuecks).
