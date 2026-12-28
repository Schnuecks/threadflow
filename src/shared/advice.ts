// What the doctor's findings mean and what to do about them, per code. German and English.
// Shared by the web client and the server (notifications).

export type Lang = "de" | "en";

type P = Record<string, string | number>;
export interface Advice {
  /** Short title with the numbers of this case */
  title: (p: P) => string;
  /** What it means and why it matters */
  why: (p: P) => string;
  /** What to do, most promising first */
  steps: (p: P) => string[];
  /** Shown in the list of passed checks */
  ok: string;
}

const de: Record<string, Advice> = {
  partition_split: {
    title: (p) => `Das Netz ist in ${p.count} Teile zerfallen`,
    why: () =>
      "Jeder Teil hat seinen eigenen Leader und weiß nichts von den anderen. Geräte in einem Teil ohne Border Router sind vom Heimnetz abgeschnitten, Befehle kommen nicht mehr an.",
    steps: () => [
      "Prüfe, ob ein Router zwischen den Teilen fehlt oder ausgefallen ist (Lampe am Wandschalter aus, Steckdose gezogen).",
      "Setze einen netzbetriebenen Thread-Router (Steckdose, Lampe) in die Lücke.",
      "Meist führen die Teile innerhalb weniger Minuten von selbst wieder zusammen, sobald sie sich hören. Bleibt die Spaltung, hilft ein Neustart des Border Routers im kleineren Teil.",
    ],
    ok: "Keine Netzspaltung",
  },
  partition_changed: {
    title: (p) => `Partition ${p.count}× gewechselt (24 h)`,
    why: () =>
      "Das Netz hat sich neu gebildet. Dabei sind Geräte für einige Sekunden bis Minuten nicht erreichbar. Häufige Wechsel deuten auf einen Leader hin, der immer wieder verschwindet.",
    steps: () => [
      "Schau in die Ereignisse, welcher Router um diese Zeit ausgefallen oder neu gestartet ist.",
      "Border Router mit wackliger Stromversorgung (USB-Netzteil, Steckdosenleiste) stabil versorgen.",
    ],
    ok: "Keine Partitionswechsel",
  },
  matter_server_down: {
    title: () => "Matter-Server nicht erreichbar",
    why: (p) =>
      `Seit ${p.minutes} Minuten antwortet der Matter-Server nicht. ThreadFlow bekommt keine neuen Daten: Alles, was du siehst, ist der Stand von vorher. Läuft der Server gar nicht, erreichen auch andere Programme, die ihn nutzen (z. B. Home Assistant), die Geräte nicht.`,
    steps: () => [
      "Prüfen, ob der Matter-Server läuft, und einen Blick in sein Protokoll werfen.",
      "Läuft er unter einer neuen Adresse: MATTER_SERVER_URL anpassen.",
      "ThreadFlow verbindet sich von selbst wieder, sobald der Server antwortet.",
    ],
    ok: "Matter-Server erreichbar",
  },
  stale_diagnostics: {
    title: (p) => `Diagnose ist ${p.minutes} Minuten alt`,
    why: () => "ThreadFlow bekommt keine frischen Daten aus dem Netz. Was du siehst, kann überholt sein.",
    steps: () => [
      "„Diagnose jetzt aktualisieren“ in der Netz-Ansicht versuchen.",
      "Prüfen, ob der Matter-Server läuft und den Border Router erreicht.",
    ],
    ok: "Diagnose aktuell",
  },
  router_limit: {
    title: (p) => `${p.routers} von ${p.max} Router-Plätzen belegt`,
    why: () =>
      "Thread erlaubt höchstens 32 aktive Router. Sind alle belegt, müssen neue netzbetriebene Geräte als Endgerät mitlaufen und verstärken das Netz nicht mehr.",
    steps: () => [
      "Kein Handlungsbedarf, solange es läuft. Thread verteilt die Router-Rollen selbst.",
      "Bei Problemen in entlegenen Ecken: dort ein Gerät platzieren, das Router werden kann, statt noch mehr in der Mitte.",
    ],
    ok: "Router-Grenze nicht in Sicht",
  },
  omr_multiple: {
    title: (p) => `${p.count} OMR-Präfixe gleichzeitig in Gebrauch`,
    why: (p) =>
      `Mehrere Border Router veröffentlichen eigene Präfixe (${p.prefixes}). Geräte bekommen dadurch mehrere Adressen, und manche Controller (oft Apple Home) verlieren dabei den Kontakt.`,
    steps: () => [
      "Einem Border Router ein festes Präfix mit höherem Vorrang geben (OpenThread: ot-ctl br omrconfig custom <präfix> med), dann setzen die anderen keins mehr.",
      "Alternativ überzählige Border Router aus dem Netz nehmen.",
    ],
    ok: "Ein einziges OMR-Präfix",
  },
  omr_changed: {
    title: (p) => `OMR-Präfix ${p.count}× gewechselt (24 h)`,
    why: () =>
      "Bei jedem Wechsel bekommen alle Geräte neue Adressen. Controller, die noch die alte Adresse kennen, erreichen die Geräte eine Weile nicht: Befehle hängen, Geräte erscheinen kurz als nicht erreichbar.",
    steps: () => [
      "Ursache ist meist ein Border Router, der kommt und geht (Neustart, WLAN-Abbruch, Energiesparen).",
      "Ein festes Präfix mit Vorrang „med“ am eigenen OpenThread Border Router verhindert, dass andere übernehmen.",
    ],
    ok: "OMR-Präfix stabil",
  },
  wifi_overlap: {
    title: (p) => `WLAN auf Kanal ${p.wifi} würde Thread-Kanal ${p.channel} stören`,
    why: (p) =>
      `Ein allgemeiner Hinweis, ThreadFlow sieht dein WLAN nicht. Thread und WLAN funken beide bei 2,4 GHz. Ein WLAN auf Kanal ${p.wifi} überlappt Thread oder liegt direkt daneben; dann gehen Thread-Pakete verloren. Funkt dein WLAN schon auf Kanal ${p.free}, ist für dich nichts zu tun. Nachbar-WLANs kannst du ohnehin nicht ändern.`,
    steps: (p) => [
      `Prüfe im Router (z. B. UniFi, Fritzbox), ob ein 2,4-GHz-WLAN auf Kanal ${p.wifi} funkt – auch auf „automatisch“ gestellte Access Points können dort landen.`,
      `Die eigenen 2,4-GHz-WLANs fest auf Kanal ${p.free} legen, nicht auf automatisch.`,
      "Die Sendeleistung auf 2,4 GHz auf „Mittel“ senken; die meisten Geräte nutzen ohnehin 5 oder 6 GHz.",
      "Den Thread-Kanal selbst zu wechseln ist aufwendig (alle Border Router müssen mitziehen) und nur der letzte Ausweg.",
    ],
    ok: "Kein Kanal-Konflikt mit WLAN",
  },
  border_router_partition: {
    title: (p) => `${p.names} kündigt eine veraltete Partition an`,
    why: () =>
      "Der Border Router meldet per mDNS eine andere Partition als das Netz. Meist ist nur seine Ankündigung veraltet, er selbst hängt richtig im Netz.",
    steps: () => [
      "Beobachten. Bleibt es dauerhaft so und das Gerät wirkt abgehängt: Border Router kurz stromlos machen.",
    ],
    ok: "Alle Border Router in derselben Partition",
  },
  border_router_api: {
    title: () => "Keine OpenThread-Border-Router-API erreichbar",
    why: () =>
      "Ohne sie fehlen ThreadFlow das Dataset (Kanal, Präfix) und der eigene Border Router in der Diagnose. Die Ansicht funktioniert, ist aber weniger genau.",
    steps: () => [
      "Bei einem OpenThread Border Router die REST-API (Port 8081) im Netz erreichbar machen.",
      "Oder OTBR_URL in ThreadFlow setzen.",
    ],
    ok: "Border-Router-API erreichbar",
  },
  single_border_router: {
    title: (p) => `Nur ein Border Router: ${p.name}`,
    why: () =>
      "Fällt er aus, ist das ganze Thread-Netz vom Heimnetz abgeschnitten. Die Geräte funken untereinander weiter, aber kein Controller erreicht sie.",
    steps: () => [
      "Einen zweiten Border Router hinzufügen (HomePod mini, Apple TV, Google Nest Hub, ein zweiter OpenThread Border Router).",
      "Alle Border Router müssen im selben Thread-Netz sein (gleiches Dataset).",
    ],
    ok: "Mehrere Border Router",
  },
  single_point: {
    title: (p) => `${p.name} ist ein Nadelöhr für ${p.count} ${Number(p.count) === 1 ? "Router" : "Router"}`,
    why: (p) =>
      `Fällt ${p.name} aus, haben ${p.names} keine Verbindung mehr zu einem Border Router. Alles, was an ihnen hängt, ist dann ebenfalls abgeschnitten.`,
    steps: (p) => [
      `Einen weiteren Router zwischen ${p.names} und dem Rest des Netzes platzieren (netzbetriebene Steckdose oder Lampe).`,
      `${p.name} nicht am Wandschalter ausschalten und an eine verlässliche Stromquelle hängen.`,
    ],
    ok: "Kein Router ist ein Nadelöhr",
  },
  offline: {
    title: (p) => `${p.name} ist nicht erreichbar`,
    why: () => "Der Matter-Server bekommt keine Antwort. Automationen und Sprachbefehle für dieses Gerät schlagen fehl.",
    steps: () => [
      "Strom prüfen: Wandschalter, Steckdosenleiste, Batterie.",
      "Schlafende Sensoren melden sich erst bei ihrer nächsten Aktivität, etwa bei Bewegung, Tür auf/zu oder nach ihrem Intervall.",
      "Kommt es nach einer Stunde nicht zurück: Gerät kurz stromlos machen.",
    ],
    ok: "Alle Geräte erreichbar",
  },
  replaced_leftover: {
    title: (p) => `Altes Gerät ${p.name} ist noch im Matter-Server`,
    why: (p) =>
      `${p.newName} hat ${p.name} ersetzt. Das alte Gerät (Knoten ${p.node}) antwortet nicht mehr, steht aber noch im Matter-Server. ThreadFlow blendet es aus. In Home Assistant bleiben seine Entitäten als „nicht verfügbar“ stehen, bis der Knoten entfernt ist.`,
    steps: () => [
      "„Alten Knoten entfernen“ drücken und mit dem Namen bestätigen. Das geht nur, solange das alte Gerät nicht antwortet.",
      "Danach verschwinden auch die verwaisten Entitäten in Home Assistant.",
      "War es kein Tausch: beim neuen Gerät „Kein Tausch“ wählen.",
    ],
    ok: "Keine alten Geräte nach einem Tausch",
  },
  matter_stuck: {
    title: (p) => (p.how === "offline" ? `${p.name} funkt, aber Matter antwortet nicht` : `${p.name} antwortet nicht mehr`),
    why: (p) =>
      p.how === "offline"
        ? "Das Gerät ist im Thread-Netz aktiv – sein Funk lebt –, aber der Matter-Server erreicht es nicht. Typisch für eine hängende Matter-Sitzung nach Neustarts, Adresswechseln oder Stromausfällen. Befehle und Statusmeldungen kommen dann nicht an, obwohl das Gerät eigentlich da ist."
        : `Der Matter-Server führt das Gerät als erreichbar, aber ${p.count} Anfragen hintereinander blieben ohne Antwort. Die Anzeige in Home Assistant kann dann veraltet sein, Befehle gehen verloren.`,
    steps: () => [
      "„Neu verbinden“ drücken: Der Matter-Server baut die Sitzung neu auf und liest das Gerät komplett neu ein. Meist ist es danach sofort wieder da.",
      "Hilft das nicht: Gerät kurz stromlos machen.",
      "Kommt es häufiger vor, auf Neustarts, schwachen Funk und wechselnde OMR-Präfixe achten (siehe andere Befunde).",
    ],
    ok: "Keine hängenden Matter-Verbindungen",
  },
  restarts: {
    title: (p) => `${p.name} ist ${p.count}× neu gestartet (24 h)`,
    why: (p) =>
      `Bei jedem Neustart ist das Gerät kurz weg, verpasst Befehle und geht je nach Einstellung wieder an.${Number(p.bootReason) > 1 ? " Letzter Startgrund: " + bootReasonText(Number(p.bootReason)) + "." : ""} Häufige Neustarts haben fast immer eine körperliche Ursache.`,
    steps: (p) => [
      Number(p.bootReason) === 2
        ? "Unterspannung: Fassung, Kabel oder Netzteil prüfen; Lampen nicht an Dimmern betreiben."
        : "Lampe oder Gerät mit einem baugleichen tauschen: Wandert das Problem mit, ist das Gerät defekt; bleibt es, liegt es an Fassung oder Stromversorgung.",
      "Startet es nur, wenn es an ist? Dann ist Wärme oder Last die Ursache (typisch für Lampen in geschlossenen Leuchten).",
      "Auf die neueste Firmware bringen.",
      "Bis zur Lösung: Einschaltverhalten auf „vorheriger Zustand“ stellen, damit es nach einem Neustart nicht von selbst angeht.",
    ],
    ok: "Keine gehäuften Neustarts",
  },
  flapping: {
    title: (p) => `${p.name} war ${p.count}× weg (24 h)`,
    why: () =>
      "Das Gerät verschwindet und kommt wieder. Für Controller sieht das wie ein Ausfall aus; Automationen laufen ins Leere.",
    steps: () => [
      "Verbindung zum Elternteil bzw. zu den Nachbarn im Seitenfeld prüfen: schwacher Pegel oder hohe Fehlerquote?",
      "Einen Router näher an das Gerät bringen.",
      "Bei Lampen: Neustarts (siehe Neustarts) als Ursache ausschließen.",
    ],
    ok: "Keine Geräte, die immer wieder verschwinden",
  },
  parent_changes: {
    title: (p) => `${p.name} hat ${p.count}× den Elternrouter gewechselt (24 h)`,
    why: () =>
      "Endgeräte hängen an einem Router. Wechseln sie oft, ist keiner richtig gut erreichbar; jeder Wechsel kostet Batterie und kann Meldungen verzögern.",
    steps: () => [
      "Einen netzbetriebenen Router in die Nähe des Geräts stellen.",
      "Metall (Gehäuse, Heizkörper, Spiegel) zwischen Gerät und Routern meiden.",
    ],
    ok: "Endgeräte bleiben bei ihrem Router",
  },
  network_faults: {
    title: (p) => `${p.name} meldet Netzfehler`,
    why: (p) => `Das Gerät selbst meldet einen aktiven Fehler (${faultText(String(p.faults))}).`,
    steps: () => ["Gerät kurz stromlos machen.", "Hält der Fehler an, Gerät neu interviewen oder neu koppeln."],
    ok: "Keine Geräte melden Netzfehler",
  },
  leader_unhealthy: {
    title: (p) => (Number(p.silent) ? `Der Leader ${p.name} antwortet nicht` : `Der Leader ${p.name} verliert viele Pakete`),
    why: (p) =>
      `Der Leader koordiniert das ganze Thread-Netz: Er vergibt die Router-Adressen und verteilt Präfixe und Routen. ${
        Number(p.silent) ? "Er beantwortet die Diagnose nicht mehr, die anderen Router kennen ihn aber noch. " : ""
      }${Number(p.count) ? `Auf seinen ${p.count} Verbindungen gehen im Schnitt ${p.fer} % der Pakete verloren. ` : ""}Solange das so ist, reagiert das ganze Netz träge, Befehle kommen verspätet oder gar nicht an.`,
    steps: () => [
      "Läuft auf dem Gerät gerade ein Update (Apple TV, HomePod, Hub)? Dann abwarten, nach dem Neustart gibt es meist einen gesunden Leader.",
      "Sonst das Gerät einmal vom Strom nehmen: Ein anderer Router übernimmt dann innerhalb von etwa zwei Minuten die Leader-Rolle.",
      "Wiederholt sich das bei demselben Gerät, dessen Firmware prüfen oder es nicht als Thread-Router nutzen.",
    ],
    ok: "Der Leader ist gesund",
  },
  device_errors: {
    title: (p) => `${p.name} verliert Pakete mit fast allen Nachbarn`,
    why: (p) =>
      `${p.count} von ${p.total} Verbindungen von ${p.name} verlieren im Schnitt ${p.fer} % der Pakete, obwohl der Pegel gut ist. Dieselben Nachbarn untereinander kommen auf nur ${p.clean} %. Eine Störung im Raum träfe alle Verbindungen dort – diese Fehler folgen dem Gerät. Meist ist sein Funk ausgelastet (z. B. Bluetooth oder WLAN im selben Chip) oder die Firmware hat ein Problem.`,
    steps: () => [
      "Firmware des Geräts aktualisieren und das Gerät einmal neu starten.",
      "Teilt sich das Gerät den Funkchip mit WLAN oder Bluetooth (Lautsprecher, TV-Boxen, Hubs), hilft es oft, es im WLAN auf 5 GHz zu halten.",
      "Gerät testweise ein Stück umstellen: Bleiben die Fehler, liegt es am Gerät, nicht am Ort.",
      "Harmlos, solange es genug andere gute Wege gibt; als Leader oder einziger Router aber spürbar langsamer.",
    ],
    ok: "Kein Gerät mit gehäuften Paketverlusten",
  },
  interference: {
    title: (p) => `Funkstörung auf ${p.count} ${Number(p.count) === 1 ? "Verbindung" : "Verbindungen"}`,
    why: (p) =>
      `Der Pegel ist gut, aber viele Pakete gehen verloren – am stärksten bei ${p.worst}: ${p.rssi} dBm, aber ${p.fer} % Fehlerrate. Das spricht für eine Störung und gegen zu große Entfernung.`,
    steps: () => [
      "WLAN auf 2,4 GHz prüfen: überlappende Kanäle (siehe Kanal-Konflikt) und viel Verkehr stören Thread am stärksten.",
      "Zigbee-Hubs mit gemeinsamem Funkchip für Zigbee und Thread (z. B. IKEA DIRIGERA) stören Thread-Geräte in der Nähe. Abstand schaffen oder Thread am Hub nicht als Router nutzen.",
      "Weitere Störer: Mikrowelle, USB-3-Geräte und -Kabel direkt neben Border Router oder Lampen, Babyphone, Funk-Lautsprecher.",
      "Border Router nicht direkt neben den WLAN-Router oder in einen Metallschrank stellen.",
    ],
    ok: "Keine Funkstörungen",
  },
  weak_parent: {
    title: (p) => `${p.name} hört seinen Router ${p.parent} nur schwach`,
    why: (p) =>
      `Signal ${p.rssi} dBm. Ab etwa −85 dBm gehen Meldungen verloren, Sensoren reagieren verzögert oder melden sich gar nicht.`,
    steps: () => [
      "Einen netzbetriebenen Router (Steckdose, Lampe) näher an das Gerät bringen.",
      "Gerät oder Router ein Stück versetzen, Metall und Wasser (Aquarium, Heizkörper) aus der Sichtlinie nehmen.",
    ],
    ok: "Alle Endgeräte gut angebunden",
  },
  lonely_router: {
    title: (p) => `${p.name} hat nur ${p.count} gute Router-Verbindung${Number(p.count) === 1 ? "" : "en"}`,
    why: () =>
      "Ein Router mit weniger als zwei guten Verbindungen hängt am Rand des Netzes. Fällt die eine Verbindung, ist er mit allem, was an ihm hängt, abgeschnitten.",
    steps: () => ["Einen weiteren Router zwischen ihn und den Rest des Netzes setzen.", "Den Router ein Stück zur Mitte der Wohnung versetzen."],
    ok: "Jeder Router hat mindestens zwei gute Verbindungen",
  },
  asymmetric: {
    title: (p) => `${p.count} einseitige Verbindung${Number(p.count) === 1 ? "" : "en"}`,
    why: () =>
      "Ein Router hört den anderen gut, umgekehrt aber kaum. Meist sendet eine Seite schwächer (Batterie, kleine Antenne) oder wird von einer Störquelle in ihrer Nähe übertönt.",
    steps: () => ["Die Umgebung der schwächeren Seite auf Störquellen prüfen.", "Unkritisch, solange die Geräte andere gute Wege haben."],
    ok: "Keine einseitigen Verbindungen",
  },
  no_label: {
    title: (p) => `${p.count} ${Number(p.count) === 1 ? "Gerät" : "Geräte"} ohne Namen`,
    why: () =>
      "Ohne Namen im Gerät erscheinen sie überall nur als Modellname. In der Netzansicht, in anderen Controllern und bei der Fehlersuche ist dann nicht zu erkennen, welches Gerät gemeint ist.",
    steps: () => ["Gerät anklicken, mit „Identifizieren“ finden und dann „Umbenennen“."],
    ok: "Alle Geräte haben einen Namen",
  },
  duplicate_label: {
    title: (p) => `${p.count} Geräte heißen „${p.label}“`,
    why: () => "Gleiche Namen machen Geräte verwechselbar, gerade bei Fehlersuche und beim Entfernen von Controllern.",
    steps: () => ["Jedes Gerät anklicken, mit „Identifizieren“ zuordnen und eindeutig umbenennen."],
    ok: "Keine doppelten Namen",
  },
  radio_firmware: {
    title: (p) => (p.channel === "beta" ? `Der Funkchip (${p.stick}) läuft mit Beta-Firmware` : `Für den Funkchip (${p.stick}) gibt es neuere Firmware`),
    why: (p) =>
      p.channel === "beta"
        ? `Auf dem ${p.stick} von ${p.name} läuft ${p.installed}, eine Beta. Die aktuelle stabile Version ist ${p.stable}. Betas bringen Neuerungen, aber auch eher Fehler – hängt der Border Router gelegentlich, ist das ein Verdächtiger.`
        : `Auf dem ${p.stick} von ${p.name} läuft ${p.installed}, die aktuelle stabile Version ist ${p.stable}.`,
    steps: (p) => [
      `Die Firmware des ${p.stick} spielst du über den Web-Flasher des Herstellers im Browser ein (Chrome oder Edge, Stick per USB am Rechner) oder in Home Assistant über die Firmware-Auswahl des Sticks.`,
      "Vorher den Border Router stoppen; nach dem Flashen den Stick wieder einstecken und den Border Router starten.",
      ...(p.channel === "beta" ? ["Läuft alles stabil, gibt es keinen Grund zum Wechseln – das ist nur ein Hinweis."] : []),
    ],
    ok: "Funkchip-Firmware aktuell",
  },
  updates_available: {
    title: (p) =>
      Number(p.count)
        ? `Für ${p.count} ${Number(p.count) === 1 ? "Gerät gibt" : "Geräte gibt"} es ein Firmware-Update${Number(p.beta) ? `, für ${p.beta} weitere eine Beta` : ""}`
        : `Für ${p.beta} ${Number(p.beta) === 1 ? "Gerät gibt" : "Geräte gibt"} es eine Beta-Firmware`,
    why: (p) =>
      `${Number(p.count) ? `Offiziell freigegeben: ${p.names}. ` : ""}${Number(p.beta) ? `Nur im Testnetz der Matter-Allianz (Beta): ${p.betaNames}. ` : ""}Die Versionen stammen aus dem Verzeichnis, in dem Hersteller jede zertifizierte Firmware veröffentlichen.`,
    steps: (p) => [
      ...(Number(p.count) ? ["Offizielle Updates installiert der Matter-Controller, in Home Assistant über die Update-Entität des Geräts."] : []),
      ...(Number(p.beta)
        ? [
            "Betas erreicht der Controller nur, wenn er das Testnetz abfragt, beim matter.js-Server mit ENABLE_TEST_NET_DCL=true. Das gilt dann für alle Geräte; Betas können neue Fehler mitbringen.",
          ]
        : []),
      "Updates einzeln einspielen und ein paar Tage beobachten, statt alle auf einmal.",
    ],
    ok: "Alle Geräte auf dem neuesten Stand",
  },
  firmware_mismatch: {
    title: (p) => `${p.model}: nicht alle auf Firmware ${p.newest}`,
    why: (p) => `Baugleiche Geräte laufen mit unterschiedlicher Firmware: ${p.names}. Neuere Firmware behebt oft Funk- und Stabilitätsprobleme.`,
    steps: () => [
      "Update über die Hersteller-App oder den Matter-Server (OTA) einspielen.",
      "Manche Geräte holen Updates nur, solange sie zusätzlich mit der Hersteller-App gekoppelt sind.",
    ],
    ok: "Baugleiche Geräte haben dieselbe Firmware",
  },
  fabrics_full: {
    title: (p) => `${p.name}: ${p.used} von ${p.max} Controller-Plätzen belegt`,
    why: () => "Jeder Controller (Home Assistant, Apple, Google, Alexa, Hersteller-App) belegt einen Platz. Ist alles voll, lässt sich das Gerät mit keinem weiteren mehr teilen.",
    steps: () => ["Im Seitenfeld unter „Controller anzeigen“ nicht mehr genutzte Controller entfernen."],
    ok: "Überall Controller-Plätze frei",
  },
  quieter_channel: {
    title: (p) => `Kanal ${p.best} ist deutlich ruhiger als dein Kanal ${p.current}`,
    why: (p) =>
      `In den Messungen der letzten 24 Stunden erreicht das Rauschen auf Kanal ${p.current} oft ${p.currentP90} dBm, auf Kanal ${p.best} nur ${p.bestP90} dBm – ${p.gain} dB weniger. Weniger Rauschen heißt weniger verlorene Pakete.`,
    steps: (p) => [
      String(p.leaderVendor).toLowerCase().startsWith("apple") || String(p.leader).toLowerCase().includes("pod")
        ? `Vorsicht: Leader deines Netzes ist ${p.leader} (Apple). Ein Kanalwechsel lässt sich dann nicht zuverlässig vom eigenen Border Router aus anstoßen; schlägt er fehl, wechselt nur dieser und das Netz zerfällt.`
        : "Ein Kanalwechsel muss vom Leader ins ganze Netz verteilt werden (Pending Dataset mit Vorlauf). Vorher das Dataset sichern und den Rückweg bereitlegen.",
      "Erst über mehrere Tage beobachten: Ein einzelner ruhiger Tag (Nachbar im Urlaub) ist kein Grund für einen Wechsel.",
      "Häufig hilft schon weniger: Störquellen in der Nähe der Border Router entfernen, eigenes 2,4-GHz-WLAN fest auf einen Kanal weit weg legen.",
    ],
    ok: "Dein Kanal ist so ruhig wie die anderen",
  },
  pending_change: {
    title: (p) => `Kanalwechsel auf ${p.channel} angekündigt`,
    why: () =>
      "Das Netz hat einen Wechsel seiner Einstellungen angekündigt. Alle Router übernehmen ihn gleichzeitig; in den Minuten danach können Geräte kurz fehlen, schlafende Sensoren folgen bei ihrer nächsten Meldung.",
    steps: () => ["Nichts tun und abwarten. Ausfälle in dieser Zeit sind erwartet.", "Danach in der Diagnose prüfen, ob alle Geräte zurück sind."],
    ok: "Kein Wechsel angekündigt",
  },
};

const en: Record<string, Advice> = {
  partition_split: {
    title: (p) => `The mesh has split into ${p.count} parts`,
    why: () => "Each part has its own leader and knows nothing of the others. Devices in a part without a border router are cut off from your home network; commands no longer arrive.",
    steps: () => [
      "Check whether a router between the parts is missing or off (lamp switched off at the wall, plug pulled).",
      "Place a mains-powered Thread router (plug, lamp) in the gap.",
      "Parts usually merge again within minutes once they hear each other. If not, restart the border router in the smaller part.",
    ],
    ok: "No split",
  },
  partition_changed: {
    title: (p) => `Partition changed ${p.count}× (24 h)`,
    why: () => "The mesh formed anew; devices are unreachable for seconds to minutes each time. Frequent changes point to a leader that keeps disappearing.",
    steps: () => ["Check the events for a router that went away or restarted at that time.", "Give border routers a stable power supply."],
    ok: "No partition changes",
  },
  matter_server_down: {
    title: () => "Matter server not reachable",
    why: (p) =>
      `The Matter server has not answered for ${p.minutes} minutes. ThreadFlow gets no new data: everything you see is from before. If the server is not running at all, other software that uses it (e.g. Home Assistant) cannot reach the devices either.`,
    steps: () => [
      "Check that the Matter server runs and look at its log.",
      "If it has a new address, change MATTER_SERVER_URL.",
      "ThreadFlow reconnects by itself as soon as the server answers.",
    ],
    ok: "Matter server reachable",
  },
  stale_diagnostics: {
    title: (p) => `Diagnostics are ${p.minutes} minutes old`,
    why: () => "ThreadFlow gets no fresh data from the mesh; what you see may be outdated.",
    steps: () => ["Try “Refresh diagnostics now” in the network view.", "Check that the Matter server runs and reaches the border router."],
    ok: "Diagnostics up to date",
  },
  router_limit: {
    title: (p) => `${p.routers} of ${p.max} router slots in use`,
    why: () => "Thread allows at most 32 active routers. When they are all taken, new mains-powered devices join as end devices and no longer strengthen the mesh.",
    steps: () => ["Nothing to do while things work; Thread assigns router roles on its own.", "For trouble in remote corners, place a router-capable device there rather than more in the middle."],
    ok: "Router limit far away",
  },
  omr_multiple: {
    title: (p) => `${p.count} OMR prefixes in use at once`,
    why: (p) => `Several border routers publish their own prefix (${p.prefixes}). Devices get several addresses, and some controllers (often Apple Home) lose track of them.`,
    steps: () => ["Give one border router a fixed prefix with higher preference (OpenThread: ot-ctl br omrconfig custom <prefix> med); the others then stop publishing.", "Or take surplus border routers out of the mesh."],
    ok: "A single OMR prefix",
  },
  omr_changed: {
    title: (p) => `OMR prefix changed ${p.count}× (24 h)`,
    why: () => "Every change gives all devices new addresses. Controllers that still know the old one cannot reach them for a while: commands hang, devices briefly show as unavailable.",
    steps: () => ["Usually a border router that comes and goes (restart, Wi-Fi drop, power saving).", "A fixed prefix with “med” preference on your own OpenThread border router keeps others from taking over."],
    ok: "OMR prefix stable",
  },
  wifi_overlap: {
    title: (p) => `Wi-Fi on channel ${p.wifi} would disturb Thread channel ${p.channel}`,
    why: (p) =>
      `A general note: ThreadFlow cannot see your Wi-Fi. Thread and Wi-Fi both use 2.4 GHz. A Wi-Fi network on channel ${p.wifi} overlaps Thread or sits right next to it, and Thread then loses packets. If your Wi-Fi is already on channel ${p.free}, there is nothing to do. You cannot change your neighbours' networks anyway.`,
    steps: (p) => [
      `Check your router whether a 2.4 GHz Wi-Fi uses channel ${p.wifi} – access points set to “auto” can end up there too.`,
      `Set your own 2.4 GHz Wi-Fi to channel ${p.free}, fixed rather than automatic.`,
      "Lower the 2.4 GHz transmit power to “medium”; most devices use 5 or 6 GHz anyway.",
      "Changing the Thread channel itself is a big step (all border routers must follow) and the last resort.",
    ],
    ok: "No channel conflict with Wi-Fi",
  },
  border_router_partition: {
    title: (p) => `${p.names} announces an outdated partition`,
    why: () => "The border router's mDNS record names another partition than the mesh. Usually only the announcement is stale; the router itself is part of the mesh.",
    steps: () => ["Keep an eye on it. If it stays and the device seems cut off, power-cycle the border router."],
    ok: "All border routers in the same partition",
  },
  border_router_api: {
    title: () => "No OpenThread border router API reachable",
    why: () => "Without it ThreadFlow lacks the dataset (channel, prefix) and its own border router in the diagnostics. The view works, but with less detail.",
    steps: () => ["Make the REST API (port 8081) of an OpenThread border router reachable.", "Or set OTBR_URL for ThreadFlow."],
    ok: "Border router API reachable",
  },
  single_border_router: {
    title: (p) => `Only one border router: ${p.name}`,
    why: () => "If it fails, the whole Thread mesh is cut off from your home network. Devices keep talking to each other, but no controller reaches them.",
    steps: () => ["Add a second border router (HomePod mini, Apple TV, Google Nest Hub, another OpenThread border router).", "All border routers must be in the same Thread network (same dataset)."],
    ok: "Several border routers",
  },
  single_point: {
    title: (p) => `${p.name} is a bottleneck for ${p.count} router${Number(p.count) === 1 ? "" : "s"}`,
    why: (p) => `If ${p.name} fails, ${p.names} lose their way to every border router, and everything attached to them goes with them.`,
    steps: (p) => [`Place another router between ${p.names} and the rest of the mesh (mains-powered plug or lamp).`, `Keep ${p.name} on a reliable power source and off wall switches.`],
    ok: "No router is a bottleneck",
  },
  offline: {
    title: (p) => `${p.name} is unreachable`,
    why: () => "The Matter server gets no answer. Automations and voice commands for this device fail.",
    steps: () => ["Check power: wall switch, power strip, battery.", "Sleepy sensors only come back with their next activity (motion, door, interval).", "If it is still gone after an hour, power-cycle the device."],
    ok: "All devices reachable",
  },
  restarts: {
    title: (p) => `${p.name} restarted ${p.count}× (24 h)`,
    why: (p) =>
      `Each restart takes the device away for a moment; it misses commands and may switch on by itself.${Number(p.bootReason) > 1 ? " Last start: " + bootReasonText(Number(p.bootReason)) + "." : ""} Frequent restarts almost always have a physical cause.`,
    steps: (p) => [
      Number(p.bootReason) === 2
        ? "Brown-out: check socket, cable or power supply; do not run lamps on dimmers."
        : "Swap the device with an identical one: if the problem moves with it, the device is faulty; if it stays, it is the socket or the supply.",
      "Does it only restart while on? Then heat or load is the cause (typical for bulbs in closed fixtures).",
      "Update to the latest firmware.",
      "Until fixed, set its power-on behaviour to “previous state” so a restart does not switch it on.",
    ],
    ok: "No repeated restarts",
  },
  flapping: {
    title: (p) => `${p.name} dropped out ${p.count}× (24 h)`,
    why: () => "The device disappears and comes back. Controllers see an outage each time; automations miss.",
    steps: () => ["Check its link to the parent or neighbours in the panel: weak signal or many errors?", "Bring a router closer.", "For lamps, rule out restarts as the cause."],
    ok: "No devices dropping in and out",
  },
  parent_changes: {
    title: (p) => `${p.name} changed its parent ${p.count}× (24 h)`,
    why: () => "End devices hang on one router. Frequent changes mean none is really good; every change costs battery and can delay reports.",
    steps: () => ["Place a mains-powered router near the device.", "Avoid metal (housings, radiators, mirrors) between device and routers."],
    ok: "End devices stay with their router",
  },
  network_faults: {
    title: (p) => `${p.name} reports network faults`,
    why: (p) => `The device itself reports an active fault (${faultText(String(p.faults))}).`,
    steps: () => ["Power-cycle the device.", "If it persists, re-interview or re-commission it."],
    ok: "No device reports network faults",
  },
  leader_unhealthy: {
    title: (p) => (Number(p.silent) ? `The leader ${p.name} does not answer` : `The leader ${p.name} loses many frames`),
    why: (p) =>
      `The leader coordinates the whole Thread network: it hands out router addresses and spreads prefixes and routes. ${
        Number(p.silent) ? "It no longer answers the diagnostics, although the other routers still know it. " : ""
      }${Number(p.count) ? `Its ${p.count} links lose ${p.fer} % of their frames on average. ` : ""}As long as this lasts, the whole mesh is sluggish and commands arrive late or not at all.`,
    steps: () => [
      "Is the device updating right now (Apple TV, HomePod, hub)? Then wait; after its restart there is usually a healthy leader.",
      "Otherwise unplug the device once: another router takes over the leader role within about two minutes.",
      "If it keeps happening with the same device, check its firmware or stop using it as a Thread router.",
    ],
    ok: "The leader is healthy",
  },
  device_errors: {
    title: (p) => `${p.name} loses frames with almost all neighbours`,
    why: (p) =>
      `${p.count} of ${p.total} links of ${p.name} lose ${p.fer} % of their frames on average despite a good signal. The same neighbours among each other lose only ${p.clean} %. Interference in a room would hit every link there – these errors follow the device. Usually its radio is busy (e.g. Bluetooth or Wi-Fi on the same chip) or its firmware has a problem.`,
    steps: () => [
      "Update the device's firmware and restart it once.",
      "If the device shares its radio with Wi-Fi or Bluetooth (speakers, TV boxes, hubs), keeping it on 5 GHz Wi-Fi often helps.",
      "Move the device a little as a test: if the errors stay, it is the device, not the place.",
      "Harmless as long as there are other good paths; as leader or only router it slows the mesh down noticeably.",
    ],
    ok: "No device with piled-up frame losses",
  },
  interference: {
    title: (p) => `Interference on ${p.count} link${Number(p.count) === 1 ? "" : "s"}`,
    why: (p) => `The signal is good, yet many packets get lost – worst on ${p.worst}: ${p.rssi} dBm but ${p.fer} % frame errors. That points to interference, not distance.`,
    steps: () => [
      "Check 2.4 GHz Wi-Fi: overlapping channels (see channel conflict) and heavy traffic hurt Thread most.",
      "Zigbee hubs that share one radio between Zigbee and Thread (e.g. IKEA DIRIGERA) disturb Thread devices nearby; add distance or do not use the hub as a Thread router.",
      "Other culprits: microwaves, USB 3 devices and cables right next to border routers or lamps, baby monitors, wireless speakers.",
      "Do not put border routers right next to the Wi-Fi router or in a metal cabinet.",
    ],
    ok: "No interference",
  },
  weak_parent: {
    title: (p) => `${p.name} barely hears its router ${p.parent}`,
    why: (p) => `Signal ${p.rssi} dBm. From about −85 dBm reports get lost; sensors react late or not at all.`,
    steps: () => ["Bring a mains-powered router (plug, lamp) closer to the device.", "Move device or router a little; keep metal and water (aquarium, radiator) out of the line of sight."],
    ok: "All end devices well connected",
  },
  lonely_router: {
    title: (p) => `${p.name} has only ${p.count} good router link${Number(p.count) === 1 ? "" : "s"}`,
    why: () => "A router with fewer than two good links sits at the edge of the mesh. If that one link fails, it is cut off with everything attached to it.",
    steps: () => ["Place another router between it and the rest of the mesh.", "Move the router a little towards the middle of your home."],
    ok: "Every router has at least two good links",
  },
  asymmetric: {
    title: (p) => `${p.count} one-sided link${Number(p.count) === 1 ? "" : "s"}`,
    why: () => "One router hears the other well, but not the other way round. Usually one side transmits weaker or is drowned out by a source of interference near it.",
    steps: () => ["Check the surroundings of the weaker side for interference.", "Harmless as long as the devices have other good paths."],
    ok: "No one-sided links",
  },
  no_label: {
    title: (p) => `${p.count} device${Number(p.count) === 1 ? "" : "s"} without a name`,
    why: () => "Without a name stored in the device it shows up everywhere as its model, so you cannot tell which one is meant in the mesh view, in other controllers or when troubleshooting.",
    steps: () => ["Click the device, find it with “Identify”, then “Rename”."],
    ok: "All devices have a name",
  },
  duplicate_label: {
    title: (p) => `${p.count} devices are called “${p.label}”`,
    why: () => "Identical names make devices easy to mix up, especially when troubleshooting or removing controllers.",
    steps: () => ["Click each device, tell them apart with “Identify” and give each a unique name."],
    ok: "No duplicate names",
  },
  radio_firmware: {
    title: (p) => (p.channel === "beta" ? `The radio (${p.stick}) runs beta firmware` : `Newer firmware is out for the radio (${p.stick})`),
    why: (p) =>
      p.channel === "beta"
        ? `The ${p.stick} of ${p.name} runs ${p.installed}, a beta. The current stable version is ${p.stable}. Betas bring new things, but also bugs more easily – if the border router hangs now and then, this is a suspect.`
        : `The ${p.stick} of ${p.name} runs ${p.installed}; the current stable version is ${p.stable}.`,
    steps: (p) => [
      `Flash the ${p.stick} with the vendor's web flasher in the browser (Chrome or Edge, stick plugged into the computer), or in Home Assistant through the stick's firmware selection.`,
      "Stop the border router first; afterwards plug the stick back in and start the border router.",
      ...(p.channel === "beta" ? ["If everything runs stable, there is no reason to switch – this is just a note."] : []),
    ],
    ok: "Radio firmware up to date",
  },
  updates_available: {
    title: (p) =>
      Number(p.count)
        ? `A firmware update is available for ${p.count} device${Number(p.count) === 1 ? "" : "s"}${Number(p.beta) ? `, a beta for ${p.beta} more` : ""}`
        : `A beta firmware is available for ${p.beta} device${Number(p.beta) === 1 ? "" : "s"}`,
    why: (p) =>
      `${Number(p.count) ? `Officially released: ${p.names}. ` : ""}${Number(p.beta) ? `Only on the Matter test net (beta): ${p.betaNames}. ` : ""}The versions come from the ledger where vendors publish every certified firmware.`,
    steps: (p) => [
      ...(Number(p.count) ? ["Official updates are installed by the Matter controller; in Home Assistant through the device's update entity."] : []),
      ...(Number(p.beta)
        ? [
            "The controller only sees betas when it queries the test net, for the matter.js server with ENABLE_TEST_NET_DCL=true. That applies to every device; betas can bring new bugs.",
          ]
        : []),
      "Install updates one at a time and watch them for a few days rather than all at once.",
    ],
    ok: "All devices up to date",
  },
  firmware_mismatch: {
    title: (p) => `${p.model}: not all on firmware ${p.newest}`,
    why: (p) => `Identical devices run different firmware: ${p.names}. Newer firmware often fixes radio and stability issues.`,
    steps: () => ["Update through the vendor app or the Matter server (OTA).", "Some devices only fetch updates while also paired with the vendor app."],
    ok: "Identical devices run the same firmware",
  },
  fabrics_full: {
    title: (p) => `${p.name}: ${p.used} of ${p.max} controller slots used`,
    why: () => "Every controller (Home Assistant, Apple, Google, Alexa, vendor app) takes a slot. When all are taken, the device cannot be shared with another.",
    steps: () => ["Remove controllers you no longer use under “Show controllers” in the device panel."],
    ok: "Controller slots free everywhere",
  },
};

const PENDING_EN: Advice = {
  title: (p) => `Switch to channel ${p.channel} announced`,
  why: () =>
    "The mesh has announced a change of its settings. All routers apply it at the same moment; devices may be missing for a few minutes afterwards, sleepy sensors follow with their next report.",
  steps: () => ["Nothing to do but wait; outages in this time are expected.", "Afterwards check in the diagnosis that all devices are back."],
  ok: "No change announced",
};
en.pending_change = PENDING_EN;
en.replaced_leftover = {
  title: (p) => `Old device ${p.name} is still on the Matter server`,
  why: (p) =>
    `${p.newName} replaced ${p.name}. The old device (node ${p.node}) no longer answers but is still on the Matter server. ThreadFlow hides it. In Home Assistant its entities stay as "unavailable" until the node is removed.`,
  steps: () => [
    "Press “Remove old node” and confirm with the name. This only works while the old device does not answer.",
    "Its orphaned entities in Home Assistant go with it.",
    "If it was not a swap, choose “Not a swap” on the new device.",
  ],
  ok: "No old devices left after a swap",
};

en.matter_stuck = {
  title: (p) => (p.how === "offline" ? `${p.name} is on the radio, but Matter does not answer` : `${p.name} stopped answering`),
  why: (p) =>
    p.how === "offline"
      ? "The device is active in the Thread mesh – its radio is alive – but the Matter server cannot reach it. Typical for a hung Matter session after restarts, address changes or power cuts. Commands and status reports get lost although the device is there."
      : `The Matter server lists the device as available, but ${p.count} requests in a row went unanswered. What Home Assistant shows may be outdated, commands get lost.`,
  steps: () => [
    "Press “Reconnect”: the Matter server rebuilds the session and reads the device anew. Usually it is back right away.",
    "If that does not help, power-cycle the device.",
    "If it happens often, look at restarts, weak signal and changing OMR prefixes (see the other findings).",
  ],
  ok: "No hung Matter connections",
};
en.quieter_channel = {
  title: (p) => `Channel ${p.best} is clearly quieter than your channel ${p.current}`,
  why: (p) =>
    `In the scans of the last 24 hours the noise on channel ${p.current} often reaches ${p.currentP90} dBm, on channel ${p.best} only ${p.bestP90} dBm – ${p.gain} dB less. Less noise means fewer lost packets.`,
  steps: (p) => [
    String(p.leaderVendor).toLowerCase().startsWith("apple") || String(p.leader).toLowerCase().includes("pod")
      ? `Careful: your mesh is led by ${p.leader} (Apple). A channel change then cannot be started reliably from your own border router; if it fails, only that one switches and the mesh splits.`
      : "A channel change has to be spread by the leader to the whole mesh (pending dataset with a delay). Back up the dataset and have the way back ready.",
    "Watch it over several days first: one quiet day (neighbours on holiday) is no reason to switch.",
    "Often less is enough: remove sources of interference near the border routers, move your own 2.4 GHz Wi-Fi to a fixed channel far away.",
  ],
  ok: "Your channel is as quiet as the others",
};

const BOOT = {
  de: ["unbekannt", "Einschalten", "Unterspannung", "Software-Watchdog", "Hardware-Watchdog", "Software-Update", "Software-Neustart"],
  en: ["unknown", "power on", "brown-out", "software watchdog", "hardware watchdog", "software update", "software reset"],
};
const FAULTS = {
  de: ["unbestimmt", "Verbindung weg", "Hardwarefehler", "Funk gestört"],
  en: ["unspecified", "link down", "hardware failure", "network jammed"],
};

let current: Lang = "en";
function bootReasonText(r: number) {
  return BOOT[current][r] ?? String(r);
}
function faultText(list: string) {
  return list
    .split(",")
    .map((f) => FAULTS[current][Number(f)] ?? f)
    .join(", ");
}

const fallback: Advice = { title: () => "?", why: () => "", steps: () => [], ok: "" };

/** Advice in one language; the texts of boot reasons and faults follow it */
export function adviceIn(lang: Lang) {
  const table = lang === "de" ? de : en;
  return (code: string): Advice => {
    current = lang;
    return table[code] ?? { ...fallback, title: () => code, ok: code };
  };
}
