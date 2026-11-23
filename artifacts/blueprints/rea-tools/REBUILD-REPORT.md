# Rebuild-Bericht: REA (`https://rea.tools/`)

**Status:** `pass` · **Check:** Gate `complete`, Coverage 1.0 · **Offene
Punkte:** 0 · **Unerklärte Abweichungen:** 0

- **Paket:** `rea-tools-blueprint.zip`
- **Capture:** 56 Events · 2 Schritte · 11/11 Response-Bodies · `complete` · `missing_sections=[]`; nicht byte-identisch, 0 Pixel außerhalb der Maske

- **Blueprint-ID:** `bp-1813341f4c20c478`
- **SHA-256:** `c79c484beb322659d560f8d84077c2ec955b391979ef44dc11b62767d4d1b2f2`
- **Größe:** 12.839.157 Bytes
- **Rebuild:** ausschließlich aus dem ZIP materialisiert; Web-Wurzel
  `source/web/project/_site`, Static-Server `http://127.0.0.1:8932`
- **Screenshots:** lokal `artifacts/captures/rea-tools/screenshot.png` und
  `.../rebuild-screenshot.png` (ungetrackt); byte-gleich im ZIP als
  `surface/screenshot.png` (`53960d…`, 104.917 Bytes) und
  `surface/rebuild-screenshot.png` (`bf248f…`, 104.911 Bytes), beide im
  `MANIFEST.json` geführt

## Prüfergebnis

| Prüfung                | Ergebnis                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capture                | 56 Events · 2 Schritte · 11/11 Response-Bodies · `complete` · `missing_sections=[]`; Screenshot `53960d…`, nicht byte-identisch                                                       |
| ZIP-Integrität         | 12.839.157 Bytes; SHA wie oben; 1.029 Einträge                                                                                                                                        |
| Blueprint-Verifikation | 1.029 Dateien, 35.453/35.453 Referenzen, 1.114 Claim-Hashes, 0 Abweichungen, Gate `pass`, `complete`, Coverage 1.0                                                                    |
| Dateiparität           | 938/938 live verfügbare Dateien byte-gleich; `_headers` ist Host-Konfiguration                                                                                                        |
| HTTP-Routen            | 482/482 Status 200 und SHA-256-gleich                                                                                                                                                 |
| Übersetzungen          | 24 Sprachen, 482 HTML-Routen, 460 lokalisierte HTML-Dateien und 305 Markdown-Dateien byte-gleich                                                                                      |
| Startseiten-DOM        | 53.606 Bytes in Aufnahme und Rebuild; nach Sternzähler-Normalisierung exakt gleich                                                                                                    |
| Routen-Sweep           | 482/482 Routen im Rebuild gerendert, 0 fehlgeschlagen                                                                                                                                 |
| Netzwerk               | 11/11 Requests in Methode, Pfad, Typ und Status gleich                                                                                                                                |
| Speicherzustand        | Cookies, Local Storage und Session Storage gleich (leer)                                                                                                                              |
| Geschäftslogik         | 15 JS-Dateien, 34.658 Bytes, 44 Funktionen, 155 Aufrufe, 37 Events, 3 Fehlerpfade; alle Source-Hashes belegt                                                                          |
| Dienstkommunikation    | 19 Quellen, 17 Skripte (152.963 Bytes); einziger Provider GitHub mit 3 Call-Records; 0 KI-Aufrufe in der Homepage-Aufnahme, begrenzte Negativaussage — kein vollständiger KI-Nachweis |
| O1 Worker              | 8/8 frische Live-Proben; Evidenz im ZIP                                                                                                                                               |
| O2 Pixel               | 0 abweichende Pixel außerhalb der 5.136 maskierten Pixel; 301 Pixel innerhalb der live-dynamischen Maske; Referenz `53960d…`, Rebuild `bf248f…`, nicht byte-identisch                 |
| Fidelity-Lane          | 141/141 bestanden, 0 failed, 0 skipped, 0 unexecutable                                                                                                                                |
| Tests                  | 245/245 Evidence-Tests, 75/75 fokussierte Capture-Tests, `check:fast` grün                                                                                                            |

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

## Grenzen

- O1 ist als aufgezeichnete Live-Probe vollständig (8/8); der statische Rebuild
  führt `worker.mjs` nicht erneut aus.
- Cloudflare-Edge-Header und die Anwendung von `_headers` sind nicht Teil des
  Static-Rebuilds; die Datei ist im ZIP und live als 404 belegt.

Es gibt **keine offene, blockierende Lücke**: `completeness.status = complete`,
`missing_sections = []`, Ledger 639/639, `service-absence:ai` covered.

Der Agent-Prompt listet Lücken und offene Fragen nur einmal; bei null Lücken
bleibt der Prompt-Text unverändert. Die ZIP-Differenz zum vorherigen Stand ist
auf den aktualisierten Audit-Renderer und die daraus abgeleitete `MANIFEST.json`
begrenzt.

Die maschinenlesbare Fassung mit allen Einzelprüfungen steht in
`REBUILD-REPORT.json`; der vollständige Kriterienbericht in
`REBUILD-FIDELITY.json`.
