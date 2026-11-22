# Rebuild-Bericht: REA (`https://rea.tools/`)

**Status:** `pass` · **Check:** Gate `complete`, Coverage 1.0 · **Offene
Punkte:** 0 · **Unerklärte Abweichungen:** 0

- **Paket:** `rea-tools-blueprint.zip`
- **Blueprint-ID:** `bp-bdb34f5353f312f3`
- **SHA-256:** `b388db5e5e3bc6c1ba94fc05c35352abe01319da12267f8753dfa5814de3e598`
- **Größe:** 12.838.990 Bytes
- **Rebuild:** ausschließlich aus dem ZIP materialisiert; Web-Wurzel
  `source/web/project/_site`, Static-Server `http://127.0.0.1:8910`

## Prüfergebnis

| Prüfung                | Ergebnis                                                                                                              |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------- |
| ZIP-Integrität         | 12.838.990 Bytes; SHA wie oben; 1.029 Einträge                                                                        |
| Blueprint-Verifikation | 1.029 Dateien, 35.456/35.456 Referenzen, 1.114 Claim-Hashes, 0 Abweichungen, Gate `pass`, `complete`, Coverage 1.0    |
| Dateiparität           | 938/938 live verfügbare Dateien byte-gleich; `_headers` ist Host-Konfiguration                                        |
| HTTP-Routen            | 482/482 Status 200 und SHA-256-gleich                                                                                 |
| Übersetzungen          | 24 Sprachen, 482 HTML-Routen, 460 lokalisierte HTML-Dateien und 305 Markdown-Dateien byte-gleich                      |
| Startseiten-DOM        | 53.606 Bytes live und im Rebuild; nach Sternzähler-Normalisierung exakt gleich                                        |
| Routen-Sweep           | 482/482 Routen im Rebuild gerendert, 0 fehlgeschlagen                                                                 |
| Netzwerk               | 11/11 Requests in Methode, Pfad, Typ und Status gleich                                                                |
| Speicherzustand        | Cookies, Local Storage und Session Storage gleich (leer)                                                              |
| Geschäftslogik         | 15 JS-Dateien, 34.658 Bytes, 44 Funktionen, 155 Aufrufe, 37 Events, 3 Fehlerpfade; alle Source-Hashes belegt          |
| Dienstkommunikation    | 19 Quellen, 17 Skripte (152.963 Bytes); einziger Provider GitHub mit 3 Call-Records; 0 KI-Aufrufe, Abwesenheit belegt |
| O1 Worker              | 8/8 frische Live-Proben; Evidenz im ZIP                                                                               |
| O2 Pixel               | 0 abweichende Pixel außerhalb von 5.136 maskierten Pixeln; Screenshot byte-identisch (`bf248f…`)                      |
| Fidelity-Lane          | 141/141 bestanden, 0 failed, 0 skipped, 0 unexecutable                                                                |
| Tests                  | 243/243 Evidence-Tests, 75/75 fokussierte Capture-Tests, `check:fast` grün                                            |

## Erklärte Abweichungen

1. **GitHub-Sternezähler:** live 473.945 in der Aufnahme bzw. 473.962 in der
   Pixel-Probe, im Rebuild 473.945. Der Wert kommt aus der live abgerufenen
   GitHub-API; Quelle, Request, Antwortvertrag und Fallback sind im ZIP. Der
   Pixel-Vergleich nutzt den Referenzwert 473.945 als Fixture und die aus dem
   DOM gemessene Maske. Das ist externe Live-Dynamik, kein Blaupausen-Defekt.
2. **Origin:** live `https://rea.tools`, Rebuild `http://127.0.0.1:8910`.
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

Die maschinenlesbare Fassung mit allen Einzelprüfungen steht in
`REBUILD-REPORT.json`; der vollständige Kriterienbericht in
`REBUILD-FIDELITY.json`.
