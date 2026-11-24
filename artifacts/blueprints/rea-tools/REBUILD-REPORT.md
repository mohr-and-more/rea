# Rebuild-Bericht: REA (`https://rea.tools/`)

**Status:** `pass` für Paketintegrität und Offline-Replay des ausgelieferten
ZIPs · **Check:** Gate `complete`, Coverage 1.0 · **Offene Punkte:** 0 ·
**Unerklärte Abweichungen:** 0 · **Dokumentierte Grenzen:** 4

- **Paket:** `rea-tools-blueprint.zip` — 13.600.981 Bytes, SHA-256
  `e18cb1e8e9a60096a75a82c7980d6864f5ab899a9f14956302b69ed3e4fa3401`
- **Capture:** 18 Schritte · 57 Events · 11 Requests · 11/11 Response-Bodies ·
  `complete` · `missing_sections=[]` · DOM 53.571 Bytes
- **Screenshot im ZIP:** `surface/screenshot.png` `5316115b…` (104.651 Bytes);
  **Pixel-Diff-Referenz extern:** `53960d…` (104.917 Bytes), nicht die
  Paketdatei; **Rebuild:** `surface/rebuild-screenshot.png` `bf248f…`
  (104.911 Bytes)

- **Blueprint-ID:** `bp-94e93f72e140935d`
- **Rebuild:** Web-Wurzel `source/web/project/_site`; der Browser-Blindlauf mit
  482/482 Routen und 141/141 Kriterien wurde gegen den früheren Paketstand
  `c79c…` ausgeführt und für `e18c…` nicht erneut im Browser wiederholt.

## Prüfergebnis

Die Paketintegrität, die Capture-Metadaten und der Offline-Replay wurden gegen
das ausgelieferte ZIP `e18c…` geprüft. Die Browser-Prüfungen (Dateiparität,
Routen, DOM, Netzwerk, Pixel und Fidelity) stammen aus dem früheren Blindlauf
gegen `c79c…`; sie wurden für `e18c…` nicht erneut im Browser ausgeführt.

| Prüfung                | Ergebnis                                                                                                                                                                                                                                       |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture                | 18 Schritte · 57 Events · 11 Requests · 11/11 Response-Bodies · `complete` · `missing_sections=[]` · DOM 53.571 Bytes; Paket-Screenshot `5316115b…` (104.651 Bytes)                                                                            |
| ZIP-Integrität         | 13.600.981 Bytes; SHA `e18c…`; 1.038 Einträge                                                                                                                                                                                                  |
| Blueprint-Verifikation | 1.038 Dateien, 35.574/35.574 Referenzen, 1.114 Claim-Hashes, 0 Abweichungen, Gate `pass`, `complete`, Coverage 1.0                                                                                                                             |
| Dateiparität           | 938/938 live verfügbare Dateien byte-gleich; `_headers` ist Host-Konfiguration (früherer Blindlauf)                                                                                                                                            |
| HTTP-Routen            | 482/482 Status 200 und SHA-256-gleich (früherer Blindlauf)                                                                                                                                                                                     |
| Übersetzungen          | 24 Sprachen, 482 HTML-Routen, 460 lokalisierte HTML-Dateien und 305 Markdown-Dateien byte-gleich (früherer Blindlauf)                                                                                                                          |
| Startseiten-DOM        | 53.571 Bytes im Paket; der frühere Blindlauf verglich 53.606 Bytes und normalisierte den Sternzähler                                                                                                                                           |
| Routen-Sweep           | 482/482 Routen im Rebuild gerendert, 0 fehlgeschlagen (früherer Blindlauf)                                                                                                                                                                     |
| Netzwerk               | 11/11 Requests in Methode, Pfad, Typ und Status gleich (früherer Blindlauf)                                                                                                                                                                    |
| Speicherzustand        | Cookies, Local Storage und Session Storage gleich (leer; früherer Blindlauf)                                                                                                                                                                   |
| Geschäftslogik         | 15 JS-Dateien, 34.658 Bytes, 44 Funktionen, 155 Aufrufe, 37 Events, 3 Fehlerpfade; alle Source-Hashes belegt                                                                                                                                   |
| Dienstkommunikation    | 31 Quellen, 29 Skripte (324.608 Bytes); einziger Provider GitHub mit 3 Call-Records; 0 KI-Aufrufe in der Homepage-Aufnahme, begrenzte Negativaussage — kein vollständiger KI-Nachweis                                                          |
| O1 Worker              | 8/8 frische Live-Proben; Evidenz im ZIP                                                                                                                                                                                                        |
| O2 Pixel               | 0 abweichende Pixel außerhalb der 5.136 maskierten Pixel; 301 Pixel innerhalb der live-dynamischen Maske; **Referenz extern `53960d…`**, Rebuild `bf248f…`; Paketbild `5316115b…` ist **nicht** die Referenz; nicht paketintern reproduzierbar |
| Fidelity-Lane          | 141/141 im früheren Browser-Blindlauf (`c79c…`); für `e18c…` nicht erneut ausgeführt                                                                                                                                                           |
| Tests                  | 243/243 Evidence-Tests, 75/75 fokussierte Capture-Tests, `check:fast` grün (früherer Lauf)                                                                                                                                                     |

## Erklärte Abweichungen

1. **GitHub-Sternezähler:** Die frische Aufnahme zeigt live 474.004, der
   Rebuild-Snapshot ist auf 473.945 fixiert. Der Wert kommt aus der live
   abgerufenen GitHub-API; Quelle, Request, Antwortvertrag und Fallback sind im
   ZIP. Der Pixel-Vergleich nutzt 473.945 als Fixture und die aus dem DOM
   gemessene Maske. Das ist externe Live-Dynamik, kein Blaupausen-Defekt.
2. **Origin:** live `https://rea.tools`, Rebuild `http://127.0.0.1:8932`.
   Pfad, Typ und Status aller Requests sind gleich; absolute Links bleiben
   `rea.tools`.
3. **Cloudflare-Header und `_headers`:** Der Static-Server wendet die
   Cloudflare-Konfiguration nicht an. `_site/_headers` ist im ZIP; live
   antwortet `https://rea.tools/_headers` mit 404, lokal wird die Datei als
   gewöhnliche Datei mit 200 ausgeliefert. Deshalb 938 byte-gleiche
   Live-Dateien, nicht 939.

## Screenshot-Provenienz

| Datei                                         | SHA-256     |   Bytes | Im ZIP | Rolle                           |
| --------------------------------------------- | ----------- | ------: | ------ | ------------------------------- |
| `surface/screenshot.png`                      | `5316115b…` | 104.651 | ja     | Screenshot der frischen Capture |
| `surface/rebuild-screenshot.png`              | `bf248f…`   | 104.911 | ja     | Rebuild-Screenshot              |
| `artifacts/captures/rea-tools/screenshot.png` | `53960d…`   | 104.917 | nein   | Referenz des Pixel-Diffs        |

`blueprint.json` führt beide Rollen getrennt: `surface.screenshot` ist
`5316115b…`, `internals.visual.pixel_diff.reference` ist `53960d…`. Die
eingebettete `evidence/pixel-diff.json` beschreibt den externen Vergleich, nicht
das Paketbild. `MANIFEST.json`, `capture/raw-capture.json`,
`evidence/web-capture.json` und `BLUEPRINT.md` führen konsistent `5316115b…`.
Die Pfadangabe `internals.visual.pixel_diff.reference.path` im ZIP lautet
`surface/screenshot.png`; der zugehörige SHA-256 `53960d…` gehört aber zur
externen Referenz, während die Paketdatei unter diesem Pfad `5316115b…` ist.
Diese Pfad-/Hash-Diskrepanz ist ohne Änderung der ZIP-Bytes nicht korrigierbar.

## Grenzen

- O1 ist als aufgezeichnete Live-Probe vollständig (8/8); der statische Rebuild
  führt `worker.mjs` nicht erneut aus.
- Cloudflare-Edge-Header und die Anwendung von `_headers` sind nicht Teil des
  Static-Rebuilds; die Datei ist im ZIP und live als 404 belegt.
- O2 ist extern belegt: Der Pixel-Diff nutzt die Referenz `53960d…`
  (104.917 Bytes), das ausgelieferte ZIP enthält unter `surface/screenshot.png`
  aber `5316115b…` (104.651 Bytes). Der Pixel-Vergleich ist damit nicht aus dem
  Paket allein reproduzierbar.
- Der Browser-Blindlauf mit 141/141 Fidelity wurde gegen den früheren
  Paketstand `c79c…` ausgeführt und für `e18c…` nicht erneut im Browser
  wiederholt; Paketintegrität und Offline-Replay wurden gegen `e18c…` geprüft.

Es gibt **keine offene, blockierende Lücke**: `completeness.status = complete`,
`missing_sections = []`, Ledger 639/639, `service-absence:ai` covered. O2 ist
eine dokumentierte Grenze: extern belegt, nicht aus dem ZIP allein
reproduzierbar.

Der Agent-Prompt listet Lücken und offene Fragen nur einmal; bei null Lücken
bleibt der Prompt-Text unverändert.

Die maschinenlesbare Fassung mit allen Einzelprüfungen steht in
`REBUILD-REPORT.json`; der vollständige Kriterienbericht in
`REBUILD-FIDELITY.json`.
