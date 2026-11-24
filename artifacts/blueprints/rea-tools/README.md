# Blaupause: REA-Website (`https://rea.tools/`)

Dieses Verzeichnis enthält den geprüften Lauf gegen ein echtes, öffentlich
erreichbares Ziel. Das ZIP ist die einzige Quelle für den Nachbau; der Rebuild
wurde ausschließlich daraus materialisiert und gegen die im ZIP aufgezeichneten
Zielbelege verglichen.

## Ergebnis

| Feld                    | Wert                                                                    |
| ----------------------- | ----------------------------------------------------------------------- |
| Ziel                    | `https://rea.tools/` — „REA: Reverse Engineering for Your Coding Agent“ |
| Blueprint-ID            | `bp-94e93f72e140935d`                                                   |
| Einstieg                | `START-HERE.md` + `agent-index.json`; `BLUEPRINT.md` nur gezielt        |
| Paket                   | `rea-tools-blueprint.zip`                                               |
| Größe                   | 13.620.920 Bytes                                                        |
| SHA-256                 | `f6240fe3858a05a6731d23d5221a2a09b00bbd0c8e7cdb7ae1d6a94b32893a49`      |
| Gate                    | `ok=true`, Status `complete`, 0 Violations, Coverage 1.0                |
| Ledger                  | 639 von 639 Einheiten belegt, 0 Gaps                                    |
| Behauptungen            | 639 gesamt — 630 observed, 9 derived, 0 assumed                         |
| Vollständigkeitsprüfung | 25 von 25 Pflichtprüfungen, Score 100, 0 Gaps                           |
| Offline-Replay          | 4 von 4 Checks; 140 von 140 Transkript-/DOM-/Quellkriterien             |
| Abnahmeprüfungen        | 141 von 141 im aktuellen Browser-Rebuild gegen f624…                    |
| Rebuild                 | 482 von 482 Routen im aktuellen Browser-Rebuild; Fidelity 141 von 141   |
| Reproduzierbarkeit      | Zwei Builds SHA-gleich; SHA-256 wie oben                                |

## Was im Lauf erfasst wurde

- **Live-Publish-Baum**: 939 Dateien unter `source/web/project/_site/`
  (einschließlich `_headers` als Host-Konfiguration), darunter 482 HTML-Seiten,
  305 Markdown-Alternativen, 14 JavaScript-Dateien, CSS, 122 SVG-Assets,
  Screenshots, `.well-known`, `sitemap.xml` und zwei ZIP-Beispiele.
- **Routen und Sprachen**: 482 HTML-Routen in 24 Sprachfassungen. Alle 482
  Routen wurden live und im Rebuild gerendert; jede Route trägt HTTP-Status,
  DOM-Hash und Render-Beleg.
- **Frische Live-Aufnahme der Startseite**: 18 Schritte, 57 Events (0
  verworfen), 11 Requests, DOM (53.571 Bytes), Accessibility-Baum, Screenshot
  (`5316115b…`, 104.651 Bytes), Navigationsverlauf und Speicherzustand.
  `completeness` ist **complete**; `missing_sections` ist leer.
- **Statische JavaScript-Analyse**: 15 Dateien, 34.658 Bytes, 44 Funktionen,
  155 Aufrufstellen, 37 Event-Bindings und 3 Fehler-/Statuspfade.
- **Dienstkommunikation**: 31 Quellen und 29 ausführbare Skripte (324.608 Bytes)
  wurden gescannt. Drei Fetch-Aufrufstellen stehen im Quellcode; die einzige
  externe Gegenstelle ist GitHub:
  - `GET https://api.github.com/repos/morluto/rea` — live beobachtet (Status 200) und als Quellaufruf in `_site/assets/main.js:145` belegt. Das
    Service-Inventar führt drei Call-Records (network, outbound, source) auf
    denselben Provider.
  - `GET ../showcase/aegis/test-vectors.json` — same-origin, aus
    `_site/assets/aegis-demo.js:64`.
  - `GET ./notes.json` — same-origin, aus
    `_site/examples/notes-web/export.js:4`.
- **Begrenzte KI-Abwesenheit (Homepage-Aufnahme)**: Weder die 57 beobachteten
  Events noch die 29 gescannten Skripte enthalten einen Aufruf zu OpenAI,
  Anthropic, Gemini oder einem anderen KI-Textdienst.
  ChatGPT und Claude erscheinen ausschließlich als Installationsanleitung für
  Coding-Agenten. Das ist eine begrenzte Negativaussage der Homepage-Aufnahme —
  **kein vollständiger KI-Nachweis** für andere Seiten, spätere Navigationen
  oder serverseitige Provider-Aufrufe; der Claim `service-absence:ai` ist für
  diesen Scope **covered**, nicht mehr assumed.

## Warum der frühere `events`-Gap ein Producer-Fehler war

Die alte Aufnahme meldete `incomplete` mit `missing_sections: ["events"]`,
obwohl 56 Events und alle 11 Response-Bodies vorhanden waren. Die Ursache lag
im Netzwerk-Collector, nicht in der Capture-Datenlage:

- Jede GET-Anfrage hat keinen Request-Body. Playwright liefert dafür
  `postDataBuffer() = null`, was als `not_exposed` gespeichert wird.
- Der Collector behandelte **jedes** `not_exposed` als fehlenden ausgewählten
  Inhalt — auch diesen erwartbar leeren Request-Body — und setzte damit einen
  Netzwerk-Gap. Der globale Completeness-Code übersetzte diesen Gap in
  `missing_sections: ["events"]`.
- Die 11 Response-Bodies waren dagegen vollständig als `captured` vorhanden;
  es fehlte kein Response-Inhalt. Es gab keine echte Capture-Lücke.

Die Korrektur sitzt an der erzeugenden Stelle in
`src/browser/network/PlaywrightScenarioNetwork.ts`: Ein `not_exposed`-Body
zählt nur noch in der **Response-Phase** als fehlender ausgewählter Inhalt;
ein leerer Request-Body einer GET-Anfrage ist kein Verlust. Ein Regressionstest
in `PlaywrightScenarioNetwork.test.ts` hält die Unterscheidung fest. Der damalige
frische Lauf ergab danach `completeness = complete`, 56/56 Events, 11/11
Response-Bodies und `service-absence:ai.confirmed = true`; die aktuelle
Auslieferung enthält 18 Schritte, 57 Events und 11/11 Response-Bodies.

## Live verifizierte Funktionen (O1) und Pixel-Evidenz (O2)

- **O1 — Cloudflare-Worker-Markdown-Aushandlung: geschlossen.** Acht frische
  Live-Proben: Markdown `GET`/`HEAD`, HTML `GET`, `text/html;q=0.9`, `*/*`,
  bedingter `304`, `Range` und HTML-Fallback über `/index.html`. Belegt sind
  Status, `Content-Type`, `Vary: Accept`, `Link`-Header, ETag, Body-Hash und
  Bytes; Evidenz: `evidence/worker-negotiation.json`.
- **O2 — pixelweise visuelle Gleichheit: extern belegt, nicht aus dem ZIP
  reproduzierbar.** Der Pixel-Diff vergleicht die **externe** Referenz
  `artifacts/captures/rea-tools/screenshot.png` (SHA-256
  `53960daaa1ddfb1f21e1d24652f6ed7e7775ff29c69d66b3e780ae1410fd3c49`,
  104.917 Bytes) mit dem Rebuild-Screenshot (SHA-256
  `bf248f0dc94f01a613b850cc8e836ee8f46d779fa5e3a12dd7fa2588b2c0bc35`,
  104.911 Bytes). Das ausgelieferte ZIP enthält unter `surface/screenshot.png`
  dagegen die frische Capture
  `5316115bfbb9b4cceca1ee8b8478f38193ff9834669a5f355ae666d7d666bbe1`
  (104.651 Bytes). Die beiden Bilder sind **nicht byte-identisch**: Der frische
  Lauf zeigt live den GitHub-Stand `474.004`, der Rebuild-Snapshot ist auf
  `473.945` fixiert. Außerhalb der aus dem DOM gemessenen `.nav-github`-Maske
  (2 px Padding, 5.136 Pixel) gibt es 0 abweichende Pixel; innerhalb der Maske
  301 Pixel; Evidenz: `evidence/pixel-diff.json`. **Diese 0 Pixel gelten für
  die externe Referenz, nicht für das Paketbild.** Eine paketinterne
  O2-Reproduktion würde einen neuen Build mit übereinstimmender Referenz
  erfordern; die ZIP-Inhalte dieser Auslieferung bleiben unverändert.

### Screenshot-Provenienz

| Datei                                         | SHA-256     |   Bytes | Im ZIP | Rolle                                                        |
| --------------------------------------------- | ----------- | ------: | ------ | ------------------------------------------------------------ |
| `surface/screenshot.png`                      | `5316115b…` | 104.651 | ja     | Screenshot der frischen Capture (`capture/raw-capture.json`) |
| `surface/rebuild-screenshot.png`              | `bf248f…`   | 104.911 | ja     | Rebuild-Screenshot                                           |
| `artifacts/captures/rea-tools/screenshot.png` | `53960d…`   | 104.917 | nein   | Referenz des Pixel-Diffs                                     |

`blueprint.json` führt beide Rollen getrennt: `surface.screenshot` ist
`5316115b…`, `internals.visual.pixel_diff.reference` ist `53960d…`. Die
eingebettete `evidence/pixel-diff.json` ist die Aufzeichnung des externen
Vergleichs; sie beschreibt nicht das Paketbild. `MANIFEST.json`,
`capture/raw-capture.json`, `evidence/web-capture.json` und `BLUEPRINT.md`
führen konsistent `5316115b…` (104.651 Bytes). Die Pfadangabe
`internals.visual.pixel_diff.reference.path` im ZIP lautet
`surface/screenshot.png`; der zugehörige SHA-256 `53960d…` gehört aber zur
externen Referenz, während die Paketdatei unter diesem Pfad `5316115b…` ist.
Diese Pfad-/Hash-Diskrepanz ist ohne Änderung der ZIP-Bytes nicht korrigierbar.

## Rebuild-Beweis

Der Rebuild wurde in einem frischen temporären Verzeichnis ausschließlich aus
dem ZIP erzeugt:

1. ZIP entpacken.
2. `source/web/project/_site/` als Web-Wurzel ausliefern
   (`python3 -m http.server 8932 --bind 127.0.0.1`).
3. Alle 482 Routen mit Chromium rendern; nach jeder Navigation 1,5 s settlen.
4. Dateien, Routen, DOM, Netzwerk, Speicher, O1/O2-Belege und die
   Fidelity-Lane vergleichen.

Ergebnis des damaligen Paketstands:

| Prüfung                | Ergebnis                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Archiv und Manifest    | 1.029 ZIP-Einträge, 1.028 Manifest-Dateien, 980 Source-Dateien, 8 Evidence-Dateien                                                             |
| Blueprint-Verifikation | 35.453 / 35.453 Referenzen, 1.114 Claim-Hashes, 0 Abweichungen, Gate `pass`, Status `complete`, Coverage 1.0                                   |
| Dateiparität über HTTP | 938 / 938 live gehashte Dateien byte-gleich; `_headers` ist Host-Konfiguration                                                                 |
| HTML-Routen über HTTP  | 482 / 482 Status 200 und SHA-256-gleich                                                                                                        |
| Gerenderte Routen      | 482 / 482 im Rebuild gerendert, 0 fehlgeschlagen                                                                                               |
| Startseiten-DOM        | 53.606 Bytes, nach Normalisierung des live abgerufenen GitHub-Sternezählers exakt gleich                                                       |
| Netzwerk               | 11 / 11 Requests in Methode, Pfad, Typ und Status gleich                                                                                       |
| Speicherzustand        | Cookies, Local Storage und Session Storage gleich (leer)                                                                                       |
| O1                     | 8 / 8 Live-Proben bestanden                                                                                                                    |
| O2 (historisch)        | 0 abweichende Pixel außerhalb der Maske, 301 innerhalb der live-dynamischen Maske; externe Referenz `53960d…`; Screenshot nicht byte-identisch |
| Fidelity-Lane          | 141 / 141 bestanden, 0 fehlgeschlagen, 0 skipped, 0 unexecutable                                                                               |
| Tests                  | `npm run test:blueprint-evidence`: 245 / 245 in 29 Dateien; fokussierte Capture-Tests 75 / 75                                                  |
| Schnelle Abnahme       | `npm run check:fast`: grün (Typecheck, Lint, Architektur-Guards, Evidence- und UI-Runtime-Tests)                                               |

### Binärer Geltungsbereich

Die beiden losen Capture-PNGs sind absichtlich nicht in Git getrackt. Der
Rebuild-Screenshot liegt byte-gleich im ausgelieferten Blueprint-ZIP als
`surface/rebuild-screenshot.png`; das ZIP enthält außerdem die frische
Capture-Aufnahme als `surface/screenshot.png` (`5316115b…`, 104.651 Bytes).
Beide sind im `MANIFEST.json` mit Pfad, Größe und SHA-256 geführt. Die
Pixel-Diff-Referenz `53960d…` (104.917 Bytes) bleibt als lokale Kopie unter
`artifacts/captures/rea-tools/screenshot.png` außerhalb des ZIPs; sie ist
**nicht** die Paketdatei `surface/screenshot.png`. Die versionierten
Textberichte und Szenarien nennen beide Rollen getrennt. Die fünf bestehenden Upstream-Medien unter `assets/`,
`docs/assets/` und `website/` liegen außerhalb dieses Blueprint-Geltungsbereichs
und bleiben unverändert getrackt; Herkunft und Zweck stehen in `AGENTS.md`.

### Frischer Build und Repo-ZIP

Das ausgelieferte ZIP wurde nach dem letzten Quellstand zweimal mit
`scripts/blueprint-build-target.mjs` gebaut. Beide Builds sind SHA-gleich
zum Repo-Artefakt: **13.620.920 Bytes, SHA-256 `f6240fe3858a05a6731d23d5221a2a09b00bbd0c8e7cdb7ae1d6a94b32893a49`**.
Die gleiche SHA bedeutet hier **Determinismus bei unveränderten ZIP-Inputs**, nicht
eine neue unabhängige Live-Aufnahme. Der Rebuild-Screenshot liegt byte-gleich
im ZIP unter `surface/rebuild-screenshot.png`; `surface/screenshot.png` ist die
frische Capture `5316115b…` (104.651 Bytes). Beide sind im `MANIFEST.json`
geführt. Die Pixel-Diff-Referenz `53960d…` bleibt unter
`artifacts/captures/rea-tools/screenshot.png` ungetrackt und außerhalb des ZIPs. Die übrigen
Capture-/Sweep-/Worker-/Pixel-Belege liegen unter
`artifacts/captures/rea-tools/`; die Zielquelle und Analyse liegen im ZIP.

Der Agent-Prompt und die Paketdokumentation nennen jetzt getrennt den
Offline-Replay, den Browser-Rebuild und die frische Live-Aufnahme. Der
Replay-Runner `audit/scripts/replay-verify.mjs` startet standardmäßig offline
und lädt Playwright nur für `--rebuild` oder `--live`. Dienste (31 Quellen/29
Skripte/3 Call-Records), Lücken (0), Ledger (639/639) und Geschäftslogik
(44 Funktionen/155 Aufrufe/37 Events/3 Fehlerpfade) bleiben unverändert.

### Externer Blindlauf (früherer Paketstand)

Dieser Abschnitt dokumentiert den Blindlauf des vorherigen Paketstands. Für die
aktuelle Auslieferung gelten die Paketprüfzahlen im Abschnitt „Paket prüfen“;
Offline-Replay, Browser-Rebuild und Fidelity wurden gegen das aktuelle ZIP
erneut ausgeführt.

Der damalige Beweis lief in `/tmp/rea-selfproof-20261122-56` — ohne
Repository, ohne Originalquelle und ohne Env-Dateien. Die ZIP-eigenen Skripte
`audit/scripts/blueprint-verify.mjs`, `snapshot-home.mjs`, `sweep-routes.mjs`
und `verify-rebuild.mjs` wurden dort aus dem entpackten Paket ausgeführt:

- **Paketprüfung:** 1.029 Dateien, 35.453/35.453 Referenzen, 1.114 Hashes,
  Gate `pass`, Status `complete`, 0 Violations.
- **Capture-/Ledger-Audit im ZIP:** 56 Events, 2 Schritte, 6/6 Endartefakte
  `captured`, `completeness = complete`, `missing_sections = []`; Service-
  Inventar `absence.confirmed = true`, `ai_calls = 0`, `service_calls = 3`,
  `scripts_scanned = 17`; Ledger-Eintrag `service-absence:ai` = `covered`.
- **Lokale Instanz:** `python3 -m http.server 8932` mit
  `source/web/project/_site`; Startseite HTTP 200.
- **Routen:** 482/482 gerendert, 0 fehlgeschlagen.
- **DOM:** im Browser gerendert (nicht rohes HTML); 140/140 Basiskriterien
  bestanden.
- **Fidelity:** 141/141 bestanden, 0 failed/skipped/unexecutable.
- **Screenshot:** 0 abweichende Pixel außerhalb der gemessenen Maske, 301 innerhalb der Maske. Die
  SHA-256-Werte unterscheiden sich, weil die frische Aufnahme live `474.004`
  Sterne zeigt und der Rebuild-Snapshot auf `473.945` fixiert ist
  (damaliges `surface/screenshot.png` `53960d…`, `surface/rebuild-screenshot.png`
  `bf248f…`); kein Pixel außerhalb der Referenz.
- **Abhängigkeit:** `playwright-core@1.55.0` und `/snap/bin/chromium` sind
  Prüfwerkzeuge; sie sind in `README-REBUILD.md` deklariert. Die statische
  Instanz braucht sie nicht.

Drei Differenzen sind erklärt und keine Blaupausen-Defekte:

- **GitHub-Sternezähler**: Die frische Aufnahme zeigt live 474.004, der
  Rebuild-Snapshot ist auf 473.945 fixiert. Der Wert kommt aus der live
  abgerufenen GitHub-API; Quelle, Request, Antwortvertrag und Fallback stehen
  im ZIP. Für den Pixel-Vergleich wurde 473.945 als Fixture gesetzt und die
  gemessene Maske angewendet. Ein eingefrorener Wert wäre sonst falsch.
- **Origin**: live `https://rea.tools`, Rebuild `http://127.0.0.1:8932`.
  Alle Pfade, Typen und Status sind gleich; absolute Links im HTML bleiben
  `rea.tools`.
- **Cloudflare-Header und `_headers`**: der lokale Static-Server wendet
  `_site/_headers` nicht an und hat keine Edge-Header. Live antwortet
  `https://rea.tools/_headers` mit 404; lokal wird die Datei als gewöhnliche
  Datei mit 200 ausgeliefert. Die Datei und `wrangler.toml` sind im ZIP; der
  Vergleich prüft die ausgelieferten Bytes und Routen. Damit sind 938
  Live-Dateien byte-gleich, nicht 939.

## Die drei Pflicht-Inhaltsklassen

Der externe Blindlauf hat nicht nur Dateien verglichen, sondern die drei vom
Auftrag geforderten Inhaltsklassen an ihren Paketstellen geprüft:

1. **Business-Logik und Workflow:** `flows/flows.json` enthält die belegten
   Workflow-Schritte und Verzweigungen; `specs/logic.md` beschreibt Regeln,
   Fehlerpfade und Statusübergänge. Die 639 Ledger-Einheiten und 140
   Abnahmekriterien binden sie an Bytes und ausführbare Prüfungen.
   Die 15 analysierten JavaScript-Dateien liefern 44 Funktionen, 155 Aufrufe,
   37 Event-Bindings und 3 Fehlerpfade; alle Source-Hashes sind im Manifest.
2. **Genutzte Funktionen:** `blueprint.json` und `BLUEPRINT.md` führen die
   Funktions-/Aufruf-Inventur mit Datei, Zeile, Signatur und Evidenz;
   `flows/flows.json` verbindet die Funktionen mit den Workflow-Schritten.
   Die Quellbytes liegen unter `source/web/project/`; der Rebuild rendert die
   daraus gebaute Web-Wurzel.
3. **KI-/Dienstkommunikation:** das Service-Inventar enthält drei
   Call-Records zum einzigen Provider GitHub, jeweils mit Quelle, Request,
   Status und Antwortbeleg. Die Homepage-Aufnahme und der Skript-Scan enthalten
   **keinen** KI-Textaufruf; `service-absence:ai.confirmed=true` und
   `missing_sections=[]` belegen nur diese begrenzte Negativaussage, **keinen
   vollständigen KI-Nachweis** für andere Seiten oder serverseitige Pfade.
   Same-origin-Aufrufe zu `test-vectors.json` und `notes.json` sind getrennt als
   solche ausgewiesen.

Alle drei Klassen lösen im Paketverzeichnis auf (35.645/35.645 Referenzen) und
sind mit den 141 externen Fidelity-Prüfungen bzw. 639/639 Ledger-Einheiten
abgedeckt. Der externe Prüfer braucht dafür keine Datei außerhalb des ZIPs;
ausgenommen ist die Pixel-Diff-Referenz `53960d…`, die ausdrücklich extern
liegt und nicht das Paketbild ist.

## Ledger-Abgleich

Der Ledger ist aus derselben Capture abgeleitet wie die Berichte. Der Eintrag
`capture-completeness:capture completeness` zeigt auf
`evidence/web-capture.json#/normalized_result/completeness`; der Eintrag
`service-absence:ai` zeigt auf
`evidence/service-inventory.json#/absence` und ist mit `covered` geschlossen.
Die Aufnahme enthält 18 Schritte, 57 Events, 11 Requests und 11/11 erfasste
Response-Bodies; es gibt keinen Ledger- oder Report-Eintrag aus einem anderen
Capture-Lauf.

## Keine offenen Gaps

`completeness.status = "complete"`, `missing_sections = []`, Ledger
`639/639`, `service-absence:ai` covered. Damit enthält das Paket keine
blockierende Lücke mehr; die KI-Abwesenheit bleibt ausdrücklich eine begrenzte
Negativaussage der Homepage-Aufnahme und kein vollständiger KI-Nachweis. Die
einzigen verbleibenden Aussagen sind die
dokumentierten Grenzen: Der statische Rebuild führt `worker.mjs` nicht erneut
aus, ein Static-Server wendet keine Cloudflare-Edge-Konfiguration an, und der
Pixel-Diff belegt die externe Referenz `53960d…`, nicht das Paketbild
`5316115b…`. O2 ist daher extern belegt, aber nicht aus dem ZIP allein
reproduzierbar.

## Paket prüfen

```sh
unzip rea-tools-blueprint.zip -d rea-tools-blueprint
cd rea-tools-blueprint
node audit/scripts/blueprint-verify.mjs .
```

Erwartet: 1.043 ZIP-Einträge (1.042 Manifest-Dateien), 35.645 von 35.645
Referenzen, 1.114 Claim-Prüfsummen ohne Abweichung, Gate `pass` mit `ok=true`,
Status `complete`, Coverage 1.0 und 0 Gaps.

### Offline-Replay (ohne Browser)

```sh
node audit/scripts/replay-verify.mjs .
```

Erwartet `mode: offline`, Exit 0 und vier bestandene Checks:
`package.integrity`, `capture.raw`, `route-sweep.complete` (482/482) und
`transcript.acceptance` (140/140). Der Lauf braucht kein Netzwerk, keinen
Browser und kein Playwright. Er prüft die aufgezeichneten Requests/Antworten,
die gespeicherte Oberfläche, die Quellstruktur und den mitgelieferten
Routen-Sweep — **nicht** den heutigen Live-Zustand und keinen neu gerenderten
Rebuild.

### Browser-Rebuild und Live-Aufnahme

Für einen neu gerenderten Rebuild:

```sh
node audit/scripts/replay-verify.mjs . --rebuild source/web/project/_site --route-sweep evidence/route-sweep.json
```

Für den heutigen Zielzustand (kontaktiert das Ziel):

```sh
node audit/scripts/replay-verify.mjs . --live https://rea.tools/
```

Beide Läufe brauchen `playwright-core` und Chromium. Der Rebuild-Lauf wurde
gegen das ausgelieferte ZIP `f624…` mit 482/482 Routen und 141/141 Kriterien
bestanden; der Rebuild-Screenshot ist byte-gleich `bf248f…`. Der Live-Lauf
wurde für diese Auslieferung nicht erneut ausgeführt; ein früherer Live-Abgleich
liegt in `replay-live-receipt.json` und ist kein Beleg für einen späteren
Zeitpunkt.

Der Rebuild-Bericht mit allen Einzelprüfungen liegt in
`REBUILD-REPORT.json`; `REBUILD-FIDELITY.json` ist der vollständige aktuelle
141-Kriterien-Bericht, `REBUILD-FIDELITY.c79c.json` der archivierte historische
Lauf. `BUILD-REPORT.json` hält Build-, Paket- und Reproduzierbarkeitszahlen
fest. `capture-scenario.json` ist die für den
Startseiten-Capture verwendete Browser-Sequenz.

## Nachbau durch einen externen Coding-Agenten

Im ZIP zuerst `source/web/project/README-REBUILD.md` und `BLUEPRINT.md` lesen.
Die Web-Wurzel ist `source/web/project/_site/`; die ausgelieferten
Sprachfassungen liegen bereits vollständig darunter. Für Cloudflare gehören
`worker.mjs` und `wrangler.toml` zusammen. Die 23 Kataloge unter `locales/`
dienen der Pflege, nicht als Ersatz für den Publish-Baum.
