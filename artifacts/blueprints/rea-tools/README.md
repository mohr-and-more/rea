# Blaupause: REA-Website (`https://rea.tools/`)

Dieses Verzeichnis enthält den geprüften Lauf gegen ein echtes, öffentlich
erreichbares Ziel. Das ZIP ist die einzige Quelle für den Nachbau; der Rebuild
wurde ausschließlich daraus materialisiert und gegen die im ZIP aufgezeichneten
Zielbelege verglichen.

## Ergebnis

| Feld                    | Wert                                                                                  |
| ----------------------- | ------------------------------------------------------------------------------------- |
| Ziel                    | `https://rea.tools/` — „REA: Reverse Engineering for Your Coding Agent“               |
| Blueprint-ID            | `bp-5706c2f9bce57e80`                                                                 |
| Paket                   | `rea-tools-blueprint.zip`                                                             |
| Größe                   | 12.823.075 Bytes                                                                      |
| SHA-256                 | `fdbe792297f28e953eb403341d26ab86120addcaa402b8e83e8f33dd0612c990`                    |
| Gate                    | `ok=true`, Status `partial`, 0 Violations, Coverage 0.9984                            |
| Ledger                  | 638 von 639 Einheiten belegt, 1 Lücke                                                 |
| Behauptungen            | 639 gesamt — 630 observed, 8 derived, 1 assumed                                       |
| Vollständigkeitsprüfung | 25 von 25 Pflichtprüfungen, Score 100; Status `partial` wegen der einen Service-Lücke |
| Abnahmeprüfungen        | 140 von 140 im Fidelity-Lauf                                                          |
| Rebuild                 | 482 von 482 Routen im Browser gerendert; Fidelity 141 von 141                         |
| Reproduzierbarkeit      | Zwei Builds byte-identisch; SHA-256 wie oben                                          |

## Was im Lauf erfasst wurde

- **Live-Publish-Baum**: 939 Dateien unter `source/web/project/_site/`
  (einschließlich `_headers` als Host-Konfiguration), darunter 482 HTML-Seiten,
  305 Markdown-Alternativen, 14 JavaScript-Dateien, CSS, 122 SVG-Assets,
  Screenshots, `.well-known`, `sitemap.xml` und zwei ZIP-Beispiele.
- **Routen und Sprachen**: 482 HTML-Routen in 24 Sprachfassungen. Alle 482
  Routen wurden im Live-Sweep und im Rebuild gerendert; jede Route trägt
  HTTP-Status, DOM-Hash und Render-Beleg.
- **Live-Aufnahme der Startseite**: zwei Schritte, 56 Events, 11 Requests, DOM
  (53.606 Bytes), Accessibility-Baum, Screenshot, Navigationsverlauf und
  Speicherzustand.
- **Statische JavaScript-Analyse**: 15 Dateien, 34.658 Bytes, 44 Funktionen,
  155 Aufrufstellen, 37 Event-Bindings und 3 Fehler-/Statuspfade.
- **Dienstkommunikation**: 19 Quellen und 17 ausführbare Skripte (152.963 Bytes)
  wurden gescannt. Drei Fetch-Aufrufstellen stehen im Quellcode; die einzige
  externe Gegenstelle ist GitHub:
  - `GET https://api.github.com/repos/morluto/rea` — live beobachtet (Status 200) und als Quellaufruf in `_site/assets/main.js:145` belegt. Das
    Service-Inventar führt dafür drei Call-Records (network, outbound, source)
    auf denselben Provider.
  - `GET ../showcase/aegis/test-vectors.json` — same-origin, aus
    `_site/assets/aegis-demo.js:64`.
  - `GET ./notes.json` — same-origin, aus
    `_site/examples/notes-web/export.js:4`.
- **Kein KI-Aufruf gefunden**: Weder die 11 beobachteten Requests noch die 17
  gescannten Skripte enthalten einen Aufruf zu OpenAI, Anthropic, Gemini oder
  einem anderen KI-Textdienst. ChatGPT und Claude erscheinen ausschließlich als
  Installationsanleitung für Coding-Agenten, nicht als Requests der Website.
  **Die Abwesenheit ist trotzdem nicht als bewiesen markiert**, weil die
  Aufnahme `incomplete` meldet (fehlender Abschnitt `events`, 56 Events
  dennoch aufbewahrt). Das ist die eine offene, blockierende Lücke.
- **Quellbaum und Übersetzungen**: der vollständige Publish-Baum plus 23
  gettext-Kataloge, `languages.json`, `worker.mjs`, `wrangler.toml`,
  `requirements.txt` und `README-REBUILD.md`.

## Live verifizierte Funktionen (O1/O2)

- **O1 — Cloudflare-Worker-Markdown-Aushandlung: geschlossen.** Acht
  Live-Proben sind vollständig belegt: Markdown `GET`/`HEAD`, HTML `GET`,
  `text/html;q=0.9`, `*/*`, bedingter `304`, `Range` und HTML-Fallback über
  `/index.html`. Belegt sind Status, `Content-Type`, `Vary: Accept`,
  `Link`-Header, ETag, Body-Hash und Bytes; Evidenz:
  `evidence/worker-negotiation.json`.
- **O2 — pixelweise visuelle Gleichheit: geschlossen.** Referenz- und
  Rebuild-Screenshot sind bei 1280×900, DPR 1, `reduce`-Bewegung und
  fixiertem GitHub-Sternzähler byte-identisch (SHA-256
  `10e01f19c86963189366d20152538fef4eaccf9c3a2e2d85cfefc83f3ea21fe9`).
  Außerhalb der aus dem DOM gemessenen `.nav-github`-Maske (2 px Padding,
  5.136 Pixel) gibt es 0 abweichende Pixel; Evidenz:
  `evidence/pixel-diff.json`.

## Rebuild-Beweis

Der Rebuild wurde in einem frischen temporären Verzeichnis ausschließlich aus
dem ZIP erzeugt:

1. ZIP entpacken.
2. `source/web/project/_site/` als Web-Wurzel ausliefern
   (`python3 -m http.server 8902 --bind 127.0.0.1`).
3. Alle 482 Routen mit Chromium rendern; nach jeder Navigation 1,5 s settlen.
4. Dateien, Routen, DOM, Netzwerk, Speicher, O1/O2-Belege und die
   Fidelity-Lane vergleichen.

Ergebnis:

| Prüfung                | Ergebnis                                                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------ |
| Archiv und Manifest    | 1.024 ZIP-Einträge, 1.023 Manifest-Dateien, 980 Source-Dateien, 8 Evidence-Dateien               |
| Blueprint-Verifikation | 35.418 / 35.418 Referenzen, 1.114 Claim-Hashes, 0 Abweichungen, Gate `pass`, Coverage 0.9984     |
| Dateiparität über HTTP | 938 / 938 live gehashte Dateien byte-gleich; `_headers` ist Host-Konfiguration                   |
| HTML-Routen über HTTP  | 482 / 482 Status 200 und SHA-256-gleich                                                          |
| Gerenderte Routen      | 482 / 482 im Rebuild gerendert, 0 fehlgeschlagen                                                 |
| Startseiten-DOM        | 53.606 Bytes, nach Normalisierung des live abgerufenen GitHub-Sternezählers exakt gleich         |
| Netzwerk               | 11 / 11 Requests in Methode, Pfad, Typ und Status gleich                                         |
| Speicherzustand        | Cookies, Local Storage und Session Storage gleich (leer)                                         |
| O1                     | 8 / 8 Live-Proben bestanden                                                                      |
| O2                     | 0 abweichende Pixel außerhalb der Maske; Screenshot byte-identisch                               |
| Fidelity-Lane          | 141 / 141 bestanden, 0 fehlgeschlagen, 0 skipped, 0 unexecutable                                 |
| Tests                  | `npm run test:blueprint-evidence`: 243 / 243 in 29 Dateien                                       |
| Schnelle Abnahme       | `npm run check:fast`: grün (Typecheck, Lint, Architektur-Guards, Evidence- und UI-Runtime-Tests) |

Drei Differenzen sind erklärt und keine Blaupausen-Defekte:

- **GitHub-Sternezähler**: live 473.797 (Startseitenaufnahme) bzw. 473.914
  (Pixel-Probe), im Rebuild 473.818. Der Wert kommt aus der live abgerufenen
  GitHub-API; Quelle, Request, Antwortvertrag und Fallback stehen im ZIP. Für
  den Pixel-Vergleich wurde der im Referenz-Screenshot belegte Wert 473.797
  als Fixture gesetzt und die gemessene Maske angewendet. Ein eingefrorener
  Wert wäre sonst falsch.
- **Origin**: live `https://rea.tools`, Rebuild `http://127.0.0.1:8902`.
  Alle Pfade, Typen und Status sind gleich; absolute Links im HTML bleiben
  `rea.tools`.
- **Cloudflare-Header und `_headers`**: der lokale Static-Server wendet
  `_site/_headers` nicht an und hat keine Edge-Header. Live antwortet
  `https://rea.tools/_headers` mit 404; lokal wird die Datei als gewöhnliche
  Datei mit 200 ausgeliefert. Die Datei und `wrangler.toml` sind im ZIP; der
  Vergleich prüft die ausgelieferten Bytes und Routen. Damit sind 938
  Live-Dateien byte-gleich, nicht 939.

## Die eine offene Lücke im Paket

Die Aufnahme meldet `completeness.status = "incomplete"` mit
`missing_sections: ["events"]`, obwohl 56 Events aufbewahrt wurden. Deshalb ist
die Abwesenheit von KI-Aufrufen **nicht** als bewiesen markiert. Das Paket
enthält dazu:

- den `assumed`-Claim zur Service-Abwesenheit,
- den Ledger-Eintrag `service-absence:ai` mit Status `gap` und
  `blocking: true`,
- die Begründung und den Reparaturschritt in `blueprint.json#/completeness/gaps`
  sowie in `BLUEPRINT.md`.

Das ist keine unentdeckte Kommunikation: 17 Skripte und alle 11 beobachteten
Requests wurden geprüft; es wurde kein KI-Aufruf gefunden. Es fehlt die
vollständige Aufnahme, um Abwesenheit zu **beweisen**. Ein externer Agent muss
diesen Punkt als offen behandeln, nicht als „kein KI-System vorhanden“
umdeuten.

## Paket prüfen

```sh
unzip rea-tools-blueprint.zip -d rea-tools-blueprint
cd rea-tools-blueprint
node audit/scripts/blueprint-verify.mjs .
```

Erwartet: 1.024 Dateien im Paketverzeichnis, 35.418 von 35.418 Referenzen,
1.114 Claim-Prüfsummen ohne Abweichung, Gate `pass` mit `ok=true`, Status
`partial`, Coverage 0.9984; die eine Lücke ist `service-absence:ai`.

Der Rebuild-Bericht mit allen Einzelprüfungen liegt in
`REBUILD-REPORT.json`; `REBUILD-FIDELITY.json` ist der vollständige
141-Kriterien-Bericht. `BUILD-REPORT.json` hält Build-, Paket- und
Reproduzierbarkeitszahlen fest. `capture-scenario.json` ist die für den
Startseiten-Rebuild verwendete Browser-Sequenz.

## Nachbau durch einen externen Coding-Agenten

Im ZIP zuerst `source/web/project/README-REBUILD.md` und `BLUEPRINT.md` lesen.
Die Web-Wurzel ist `source/web/project/_site/`; die ausgelieferten
Sprachfassungen liegen bereits vollständig darunter. Für Cloudflare gehören
`worker.mjs` und `wrangler.toml` zusammen. Die 23 Kataloge unter `locales/`
dienen der Pflege, nicht als Ersatz für den Publish-Baum. Die eine offene
Service-Lücke ist vor einem „100 % fertig“-Urteil separat zu schließen.
