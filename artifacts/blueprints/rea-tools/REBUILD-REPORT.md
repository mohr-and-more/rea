# Rebuild-Bericht: REA-Website aus `rea-tools-blueprint.zip`

**Ergebnis: 0 unerklärte Abweichungen, 482/482 Routen, 141/141 Fidelity —
eine ausdrücklich offene, blockierende Service-Lücke.** Der Nachbau wurde in
einem frischen temporären Verzeichnis ausschließlich aus dem gelieferten ZIP
erzeugt. Das Original-Repository und Sitzungswissen wurden dafür nicht gelesen.

## Vorgehen

1. `rea-tools-blueprint.zip` entpackt (SHA-256
   `fdbe792297f28e953eb403341d26ab86120addcaa402b8e83e8f33dd0612c990`,
   12.823.075 Bytes).
2. `source/web/project/_site/` als Web-Wurzel materialisiert.
3. Mit `python3 -m http.server 8902 --bind 127.0.0.1` ausgeliefert.
4. Alle 482 Routen mit derselben Chromium-Szene wie die Aufnahme gerendert;
   nach jeder Navigation 1,5 s gewartet.
5. Gegen die im ZIP gespeicherten Belege (`evidence/`, `surface/`) verglichen
   und die paketierte Fidelity-Lane ausgeführt.

## Prüfungen

| Prüfung                 | Soll                                                                | Ergebnis                                                           |
| ----------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Archiv und Manifest     | 1.024 ZIP-Einträge, 1.023 Manifest-Dateien, 35.418 Referenzen       | bestanden, 0 Abweichungen                                          |
| Dateiparität über HTTP  | 938 live gehashte Dateien                                           | 938 / 938 byte-gleich; `_headers` Host-Konfiguration               |
| HTML-Routen über HTTP   | 482 Routen                                                          | 482 / 482 Status 200, SHA-256-gleich                               |
| Übersetzungen           | 24 Sprachen, 460 nicht-englische HTML-Dateien, 305 Markdown-Dateien | vollständig gehasht und byte-gleich                                |
| Startseiten-DOM         | 53.606 Bytes                                                        | nach GitHub-Normalisierung exakt gleich                            |
| Gerenderte Routen       | 482 Routen                                                          | 482 / 482 DOM exakt gleich                                         |
| Netzwerk                | 11 Requests                                                         | 11 / 11 Methode, Pfad, Typ und Status gleich                       |
| Speicher                | Cookies, Local Storage, Session Storage                             | gleich (leer)                                                      |
| Geschäftslogik          | 15 JS-Dateien, 44 Funktionen, 155 Aufrufe, 37 Events, 3 Fehlerpfade | Analyse und Hashes im Paket                                        |
| O1 — Worker-Aushandlung | 8 Live-Proben                                                       | 8 / 8 bestanden, Evidenz im ZIP                                    |
| O2 — Pixel-Diff         | 1.280×900, DPR 1, reduced motion                                    | 0 abweichende Pixel außerhalb der Maske, Screenshot byte-identisch |
| Fidelity-Lane           | 141 Kriterien                                                       | 141 / 141 bestanden, 0 fehlgeschlagen, 0 skipped, 0 unexecutable   |
| Blueprint-Verifikation  | 1.024 Dateien, 35.418 / 35.418 Referenzen, 1.114 Claim-Hashes       | Gate `pass`, Status `partial`, Coverage 0.9984                     |
| Tests                   | `npm run test:blueprint-evidence`                                   | 243 / 243 in 29 Dateien                                            |

## Erklärte Differenzen (keine Blaupausen-Defekte)

### 1. GitHub-Sternezähler (externe Live-Daten)

Die Startseitenaufnahme zeigt `473.797`, die Pixel-Probe `473.914`, der
Routen-Sweep im Rebuild `473.818`. Der Wert stammt aus
`GET https://api.github.com/repos/morluto/rea` und ändert sich serverseitig.
Das ZIP enthält Quelle (`_site/assets/main.js:145`), Request, Antwortvertrag
und Fallback. Für den DOM-Vergleich wird ausschließlich dieser Wert
normalisiert. Für den Pixel-Vergleich wird der im Referenz-Screenshot belegte
Wert `473.797` als Fixture gesetzt und die aus dem DOM gemessene
`.nav-github`-Maske (2 px Padding, 5.136 Pixel) angewendet; außerhalb der Maske
gibt es 0 abweichende Pixel. Ein eingefrorener Wert wäre keine korrekte
Blaupause.

### 2. Origin des lokalen Servers (Umgebung)

Live: `https://rea.tools`, Rebuild: `http://127.0.0.1:8902`. Alle 11 Requests
haben denselben Pfad, Typ und Status; absolute Links und Canonical-URLs im HTML
zeigen weiterhin auf `rea.tools`.

### 3. Cloudflare-Header und `_headers` (Umgebung/Tool)

Der lokale Python-Server wendet `_site/_headers` nicht an und erzeugt keine
Cloudflare-Edge-Header. Live antwortet `https://rea.tools/_headers` mit 404;
lokal wird die Datei als gewöhnliche Datei mit 200 ausgeliefert. `_site/_headers`
und `wrangler.toml` sind im ZIP. Der Vergleich prüft die ausgelieferten Dateien
und Routen, nicht die Host-Konfiguration. Daher sind 938 Live-Dateien
byte-gleich, nicht 939.

## Die eine offene, blockierende Lücke

`service-absence:ai` ist im Paket selbst als offen markiert — als
`assumed`-Claim, als Ledger-Eintrag mit Status `gap` und `blocking: true`,
sowie in `blueprint.json#/completeness/gaps`, `BLUEPRINT.md` und
`AGENT-PROMPT.md`.

Die Aufnahme meldet `completeness.status = "incomplete"` mit
`missing_sections: ["events"]`, obwohl 56 Events aufbewahrt wurden. Aus dieser
unvollständigen Aufnahme ist keine Abwesenheit ableitbar. Gefunden wurden:

- 17 ausführbare Skripte (152.963 Bytes) und 19 Quellen,
- 11 beobachtete Requests,
- **0** KI-Anbieter-Aufrufe,
- genau ein externer Provider: GitHub (`api.github.com`, drei Call-Records auf
  denselben `GET https://api.github.com/repos/morluto/rea`),
- zwei same-origin-Fetches (`../showcase/aegis/test-vectors.json`,
  `./notes.json`).

Das ist **kein unentdeckter KI-Aufruf**, aber auch kein bewiesenes „es gibt
keinen“. Für einen Abschluss muss die Aufnahme vollständig wiederholt und das
Dienst-Inventar neu erzeugt werden. Bis dahin bleibt das Paket bewusst
`partial`.

## O1 und O2 sind geschlossen

- **O1:** Acht Live-Proben (Markdown `GET`/`HEAD`, HTML `GET`, `q`-Wert,
  Wildcard, bedingter `304`, `Range`, HTML-Fallback) belegen Status,
  `Content-Type`, `Vary: Accept`, `Link`, ETag, Body-Hash und Bytes.
  Evidenz: `evidence/worker-negotiation.json`.
- **O2:** Referenz- und Rebuild-Screenshot haben dieselbe SHA-256
  (`10e01f19…`); 0 abweichende Pixel außerhalb der Maske, 5.136 maskierte
  Pixel. Evidenz: `evidence/pixel-diff.json`.

## Reproduzierbarkeit und Tests

- Zwei Builds des finalen Pakets sind byte-identisch:
  `fdbe792297f28e953eb403341d26ab86120addcaa402b8e83e8f33dd0612c990`
  (12.823.075 Bytes).
- `node audit/scripts/blueprint-verify.mjs .`: 1.024 Dateien, 35.418 / 35.418
  Referenzen, 1.114 Claim-Hashes, Gate `pass` mit `ok=true`, Status `partial`,
  Coverage 0.9984; die eine Lücke ist `service-absence:ai`.
- `npm run test:blueprint-evidence`: 243 / 243 Tests bestanden.
- `npm run check:fast`: grün.
- `npm run blueprint:check`: identisch
  (`53e1a976a0f0ed047460f97fcfb75e47eb13c32205d4e25a504e48da0588ce5e`).
- Der vollständige Fidelity-Bericht liegt als `REBUILD-FIDELITY.json` daneben.
