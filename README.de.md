# ThreadFlow

**Dein Thread-Netz in 3D.** ThreadFlow zeigt alle Router, Border Router und Endgeräte deines Thread-Netzes als lebendigen 3D-Graphen: wer wen hört, wie gut, und welche Verbindungen schwach sind.

[English](README.md)

## Was du siehst

- **Hängende Geräte:** Sagt das Thread-Netz, dass ein Gerät funkt, Matter aber keine Antwort bekommt – die typische hängende Sitzung nach einem Stromausfall –, meldet ThreadFlow das und verbindet es per Klick neu, oder von selbst
- **Diagnose, die erklärt:** ThreadFlow prüft das Netz als Ganzes und über die Zeit – Geräte, die ständig neu starten, Funkstörungen (guter Pegel, viele verlorene Pakete), Geräte, die mit allen Nachbarn Pakete verlieren, Router als Nadelöhr, nur ein Border Router, Netzspaltung, wechselnde OMR-Präfixe, Überlappung mit WLAN-Kanälen, schwache Elternrouter, doppelte Namen, veraltete Firmware, volle Controller-Plätze und mehr. Jeder Befund sagt, was er bedeutet und was zu tun ist, und die betroffenen Geräte pulsieren im Netz. Ein Gesundheitswert fasst alles zusammen; ein einzelnes Gerät kann nur begrenzt Punkte kosten, damit eine kaputte Lampe nicht wie ein kaputtes Netz aussieht. Ein Gerät, um das du dich schon kümmerst (etwa weil es ersetzt wird), lässt sich als bekanntes Problem markieren, und nach einem unruhigen Tag lässt sich die Diagnose bestätigen, um neu zu zählen.
- **Zum Staunen gebaut:** leuchtende Geräte und Verbindungen, ein Sternenfeld, holografische Ringe für die Ebenen und ein Knopf *Auseinander* (oder `E`), der das Netz auseinandersprengt, damit jede einzelne Verbindung sichtbar wird. Die Effekte lassen sich für langsame Geräte abschalten; gezogene Geräte bleiben, wo du sie loslässt
- **Das Netz in Ebenen:** Border Router oben, das Router-Rückgrat in der Mitte, Endgeräte und schlafende Sensoren unten
- **Linkqualität auf einen Blick:** grüne, gelbe und rote Verbindungen aus den Thread-Routingtabellen, dazu Signalstärke (dBm) und Fehlerrate, die die Matter-Geräte melden
- **Jedes Gerät:** Rolle, erweiterte Adresse, RLOC16, Matter-Knoten, Hersteller und Fehlerzähler im Seitenfeld
- **Vorher und nachher:** Kurven für Fehlerquote, Signal und Datenfluss zu jedem Gerät und jeder Verbindung; markiere eine Änderung („Border Router versetzt“), und ThreadFlow vergleicht das Netz davor und danach. Kanal- und Präfixwechsel werden von selbst markiert.
- **Datenfluss:** Auf belebten Verbindungen laufen die Partikel schneller und dichter, gemessen an der aktivsten Verbindung deines Netzes, berechnet aus den Paketzählern der Router (Thread zählt pro Gerät, deshalb zeigt eine Verbindung die Rate ihres ruhigeren Endes)
- **Fokus:** Doppelklick auf ein Gerät (oder *Fokus* im Seitenfeld) blendet alles aus, was mehr als 1, 2 oder 3 Funksprünge entfernt ist
- **Die schwächsten Verbindungen** des ganzen Netzes in einer Liste
- **Geräte-Aktionen:** Gerät identifizieren (es blinkt oder piept), den im Gerät gespeicherten Namen setzen, neu interviewen, anpingen. Sehen, welche Controller (Fabrics) ein Gerät steuern, es per Code und QR-Code mit einem weiteren Controller teilen oder einen Controller entfernen. Den Fabric des Matter-Servers selbst kann man nicht entfernen, und beim Entfernen muss man den Gerätenamen eintippen. Jede Aktion fragt vorher nach und erscheint im Verlauf des Geräts.
- **Live:** Änderungen erscheinen sofort
- **Das ganze Netz:** Ein Klick auf den Netznamen zeigt Kanal, PAN-IDs und Mesh-Local-Präfix (nie die Schlüssel), Zahl der Router, Partitionen, OMR-Präfixe, alle Border Router und andere Thread-Netze in der Nähe, mit verständlichen Hinweisen, etwa wenn das Netz zerfallen ist
- **Geräte koppeln:** Kopplungscode eintippen oder einfügen, oder den QR-Code mit der Kamera scannen. ThreadFlow prüft den Code vorher, sagt dir, was nötig ist (Tastendruck, Hersteller-App, Bluetooth), gibt dem Matter-Server bei Bedarf die Thread-Zugangsdaten vom Border Router und benennt das Gerät gleich.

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
| `DIAG_REFRESH_SECONDS` | `300` | Wie oft die Thread-Diagnose über Funk abgefragt wird |
| `PORT` | `8080` | Port der Weboberfläche |
| `DATA_DIR` | `/data` | Wo der Verlauf für die Diagnose liegt (SQLite); hier ein Volume einhängen |
| `READ_ONLY` | `false` | `true` schaltet alle Geräte-Aktionen ab |
| `THREADFLOW_LANG` | `en` | Sprache der Entitätsnamen in Home Assistant und der Benachrichtigungen (`de`, `en`) |
| `PUBLIC_URL` | – | Adresse von ThreadFlow, verlinkt auf der Geräteseite in Home Assistant |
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

ThreadFlow hat keine eigene Anmeldung. Betreibe es im Heimnetz oder hinter einem Reverse Proxy mit Anmeldung, oder setze `READ_ONLY=true`.

## Spektrum (optional)

ThreadFlow kann zeigen, wie verrauscht jeder Thread-Kanal ist, gemessen mit dem Funkmodul deines OpenThread Border Routers. ThreadFlow kann im Container des Border Routers keine Befehle ausführen, deshalb misst ein kleines Skript auf dem Host: `tools/otbr-spectrum.sh` hängt ein paar Energiescans an `spectrum.jsonl` im Datenordner von ThreadFlow an. Lass es alle fünf Minuten laufen, zum Beispiel per cron:

```
*/5 * * * * /pfad/zu/otbr-spectrum.sh /pfad/zu/threadflow-daten/spectrum.jsonl
```

Jeder Scan nimmt den Border Router etwa eine halbe Sekunde von seinem Kanal. Nach einem Tag weiß ThreadFlow, welche Kanäle ruhig sind, und meldet, wenn ein anderer erlaubter Kanal deutlich ruhiger ist als deiner.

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

## Lizenz

[AGPL-3.0](LICENSE)

Wenn dir ThreadFlow hilft, kannst du mir [auf Ko-fi einen Kaffee ausgeben](https://ko-fi.com/schnuecks).
