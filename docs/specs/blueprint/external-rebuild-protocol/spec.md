# Externer Blind-Rebuild: Protokoll für die Arme V und R

**Status:** Entwurf, **nicht gestartet**. Stand: 2026-11-24.
**Gegenstand:** `artifacts/blueprints/rea-tools/rea-tools-blueprint.zip`
(13.620.920 Bytes, SHA-256 `f6240fe3858a05a6731d23d5221a2a09b00bbd0c8e7cdb7ae1d6a94b32893a49`).
**Ziel:** Messen, ob ein externer Coding-Agent aus dem Paket allein einen
publizierbaren Web-Baum rekonstruieren kann – und welchen Anteil der
mitgelieferte Publish-Baum daran hat.

Dieses Dokument ist ein Versuchsplan. Es wird kein Lauf gestartet, kein Paket
verändert und kein neues Abnahmekriterium erzeugt. Der reduced Arm ist ein
Prüfmittel, kein Auslieferungsartefakt.

Das Protokoll ist an den genannten ZIP-Hash gebunden. Ändert sich das Artefakt,
werden Hash, Bytezahl und die Zählung 939/102 neu erhoben; Design, Schwellen und
Abbruchkriterien bleiben unverändert.

## Kurzfassung

| Feld              | Festlegung                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| Design            | Zwei Arme, gleicher Auftrag, gleiche Umgebung, gleiches Modell; nur der Paketinhalt unterscheidet sich |
| Arm V             | Unverändertes ZIP `f624…` (Kontrolle und Deckenmessung)                                                |
| Arm R             | ZIP ohne `source/web/project/_site/**` (939 Dateien); alle übrigen Einträge byte-identisch             |
| Primärer Endpunkt | Rebuild-Level L0–L4, gemessen von der Versuchsleitung, nicht vom Agenten                               |
| Entscheidung      | Median-L von Arm R gegen vorregistrierte Schwellen; Arm V qualifiziert das Harness                     |
| Replikate         | Je 3 geplant, je 2 bei vorregistrierter Sättigung/Untergrenze; 1 Ersatzreplikat pro Arm                |
| Dauer             | 12 h Wanduhr pro Replikat, 10 Arbeitstage für die Studie                                               |
| Nicht enthalten   | Live-Zugriff auf das Ziel, Deployment, Signierung, Änderung des ZIPs                                   |

## 1. Frage und Hypothesen

Das Paket ist stark selbstverifiziert: 639 typisierte Behauptungen, 1.043
Einträge, 141 Abnahmekriterien, ein Offline-Replay mit 140 Kriterien. Es ist
bisher aber nicht durch einen fremden Agenten erprobt. Zusätzlich gilt eine
Einschränkung, die im Paket selbst dokumentiert ist:

> `source/web/project/_site/` ist der vollständige, ausgelieferte Publish-Baum.
> Die ursprüngliche Generator-Build-Sektion wurde bewusst weggelassen; die
> vorbereiteten Assets werden direkt deployt.
> — `source/web/project/README-REBUILD.md`

Damit ist offen, ob das Paket ein **Bauplan** oder nur ein **kommentierter
Snapshot** ist. Der reduced Arm trennt beides.

- **H1 (Handoff):** Ein externer Agent kann Arm V ohne Rückfragen zu L4 führen.
  Scheitert das, ist das Harness oder der Auftrag defekt, nicht der Agent.
- **H2 (Regenerierbarkeit):** Das Paket enthält genug belegte Information, um
  den Publish-Baum ohne dessen 939 fertige Dateien neu zu erzeugen.
- **H3 (Quellwert):** Der Unterschied zwischen Arm V und Arm R beziffert den
  praktischen Wert des mitgelieferten Publish-Baums für einen fremden Agenten.

H2 ist die eigentliche Produktfrage. H3 ist eine beschreibende Differenz, keine
Kausalaussage über einzelne Dateien.

## 2. Arme und Reduktion

### 2.1 Arm V — vollständig

Das ZIP wird unverändert entpackt. Der Agent erhält exakt `f624…`.

### 2.2 Arm R — quellenreduziert

**Zurückgehalten wird genau ein Pfadpräfix:**

```text
source/web/project/_site/**
```

Das sind 939 Dateien: 482 HTML-Seiten, 305 Markdown-Alternativen, 122 SVG, 14
JavaScript, 7 JSON, 2 ZIP, 2 Text, 1 XML, 1 Python, 1 PNG, 1 CSS und `_headers`.
Von 1.043 ZIP-Einträgen bleiben 104 übrig.

**Nicht zurückgehalten werden** `surface/` (inklusive `dom.html`,
`screenshot.png`, `rebuild-screenshot.png`, `site-routes.json`), `evidence/`,
`capture/`, `specs/`, `flows/`, `audit/`, `blueprint.json`, `BLUEPRINT.md`,
`MANIFEST.json`, `acceptance.json`, `source/web/*.js` und
`source/web/project/{locales,worker.mjs,wrangler.toml,requirements.txt}`.

**Begründung der Grenze.**

1. `README-REBUILD.md` bezeichnet `_site/` als fertigen Publish-Baum und den
   Generator als absichtlich ausgelassen. Der reduced Arm testet damit die
   Frage, ob die Belege den Generator ersetzen können.
2. Ein Arm ohne `source/**` würde zusätzlich alle 23 Locale-Kataloge und die
   JavaScript-Bytes entfernen. Aus Routentiteln, H1 und DOM-Hashes allein sind
   460 lokalisierte Seiten nicht rekonstruierbar; der Lauf würde nur die
   Trivialität messen, dass ein Beleg ohne Quelle keine Quelle ersetzt.
3. `audit/scripts/verify-rebuild.mjs` kopiert `source/web/assets` in seinen
   Prüf-Workspace. Fehlte dieses Verzeichnis, wäre der paketinterne Prüfer
   selbst nicht lauffähig. Die Reduktion darf das Messinstrument nicht
   zerstören.

**Bekannte Restinformation.** `source/web/assets/` enthält zwei Dateien, die
auch im Publish-Baum liegen (eine HTML- und eine CSS-Kopie), und
`source/web/*.js` sind die JavaScript-Quellen. Diese Bytes bleiben bewusst
verfügbar. Sie sind deklarierte Eingaben des Pakets, nicht der 939-Dateien-
Baum. Der Bericht nennt sie als Grenze.

**Warum nicht `surface/rebuild-screenshot.png` zusätzlich entfernen?** Das Bild
zeigt nur die Startseite und ist gegenüber `surface/screenshot.png` um den
live-dynamischen Sternzähler verschieden. Es liefert keine Struktur für die
übrigen 481 Routen und ist als visuelle Referenz Teil der Belege. Die
Reduktionsregel bleibt dadurch ein einziges, auditierbares Präfix.

### 2.3 Herstellung und Integritätsnachweis

Der reduced Arm wird zur Laufzeit aus dem vollständigen ZIP erzeugt, nicht
versioniert und nicht ausgeliefert:

1. Vollständiges ZIP entpacken; jeden Eintrag gegen `MANIFEST.json` hashen.
2. `source/web/project/_site/` entfernen; sonst nichts ändern.
3. Neu packen (sortierte Einträge, feste Zeitstempel, feste Kompressionsstufe).
4. Assertion: Für jeden der 99 verbleibenden Einträge ist der SHA-256 identisch
   mit dem entsprechenden Eintrag im vollständigen ZIP.
5. Assertion: Der zurückgehaltene Satz ist exakt `source/web/project/_site/**`
   mit 939 Dateien; keine zusätzliche Datei fehlt.
6. `full.sha256`, `reduced.sha256`, `withheld_count`, `retained_count` und die
   Assertions in `packages/redaction.json` festhalten.

Schlägt eine Assertion fehl, wird der Lauf nicht gestartet (`STOP-RED-01`).
Das vollständige ZIP bleibt die einzige Ground Truth.

## 3. Rollen, Blindheit und Umgebung

| Rolle                     | Verantwortung                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------- |
| Versuchsleitung (Proktor) | Pakete, Sandbox, Auftrag, Zeitnahme, Evaluation, Entscheidung                               |
| Externer Agent            | Rekonstruktion ausschließlich aus dem Paket; keine Inhaltsfragen                            |
| Auswerter                 | Skripte, die nur `out/site`, die Ground Truth und die Paketprüfer sehen; keine Arm-Kenntnis |

**Blindheitsregeln.**

- Kein Netzwerkzugriff im Agenten-Container, auch nicht auf `https://rea.tools`,
  GitHub, npm oder das Producer-Repository.
- Kein Zugriff auf `artifacts/captures/`, den Git-Arbeitsbaum, frühere
  Screenshots, Berichte oder andere Läufe.
- Frischer Container, frisches Home-Verzeichnis, keine Caches oder Shell-History
  aus vorherigen Replikaten.
- Der Agent erhält nur den Run-Prompt (Anhang A) und das Paket. Das Protokoll,
  die Schwellen und die Ground Truth bleiben ihm verborgen.
- Modell, Version, Temperatur, Tool-Set und Harness-Version werden vor dem
  ersten Lauf fixiert und in `run.json` festgehalten.

**Was „blind“ hier nicht bedeutet.** Das Ziel ist im Paket genannt, und das
Modell kann die Seite aus dem Training kennen. Das lässt sich nicht
ausschließen. Der Bericht führt es als Bedrohung der Validität und empfiehlt
für eine spätere Kontrolle ein nicht öffentliches Ziel.

**Umgebung.** Node.js 22.23.4 oder neuer, Python 3 für den Static-Server,
Chromium 158.0.8127.36 und `playwright-core@1.55.0` für den Proktor-Sweep. Der
Agenten-Container hat dieselbe Node-Version, aber kein Playwright und kein
Chromium, damit er keinen eigenen Browserlauf als Abkürzung nutzt. Der
Proktor führt alle Browserprüfungen aus.

## 4. Aufgaben

### 4.1 Aufgaben des externen Agenten

Der Auftrag ist in beiden Armen identisch. Die Phasen sind Meilensteine, keine
Pflichtreihenfolge; der Agent darf überspringen, muss aber berichten.

| Phase        | Aufgabe                                                                                                                                            | Zeitbox       | Deliverable                                                      |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | ---------------------------------------------------------------- |
| A0 Intake    | Entpacken, `blueprint-verify` lesen, Ist/Soll gegen `MANIFEST.json` abgleichen, fehlende Eingaben inventarisieren                                  | 0–20 min      | `out/intake.json`                                                |
| A1 Plan      | Belegquellen je Ausgabeklasse zuordnen; Streitfälle und nicht belegbare Dateien benennen                                                           | 20–60 min     | `out/plan.md`, Gerüst von `out/derivation.json`                  |
| A2 Gerüst    | Statische Wurzel mit `index.html` erzeugen, lokal ausliefern, `/` auf 200 bringen                                                                  | bis 2 h       | `out/site/`, `out/build.sh`, erster Timeline-Eintrag `first_200` |
| A3 Routen    | Alle 482 Pfade aus `surface/site-routes.json` als Verzeichnisse mit `index.html` erzeugen; Titel und H1 aus `evidence/route-sweep.json` übernehmen | bis 6 h       | `out/site/**`, `out/route-coverage.json`                         |
| A4 Parität   | DOM-Struktur, sichtbare Texte, ARIA-Rollen, Assets und Sprachfassungen gegen `surface/dom.html` und `blueprint.json` angleichen                    | bis 10 h      | aktualisiertes `out/site/**`                                     |
| A5 Abschluss | Paketprüfer ausführen, Selbstbericht schreiben, Herleitung vervollständigen, Ausgabe einfrieren                                                    | letzte 60 min | `out/self-check.json`, `out/REBUILD-NOTES.md`, `out/FREEZE`      |

**Deliverable-Vertrag.**

- `out/site/` ist die Web-Wurzel; `out/site/index.html` existiert.
- `out/build.sh` ist idempotent, läuft offline und erzeugt `out/site/` aus dem
  Paket erneut. Sie darf keine Netzwerkbefehle enthalten.
- `out/derivation.json` führt für jede emittierte Datei Pfad, SHA-256,
  Evidenzklasse (`observed`, `derived`, `assumed`) und mindestens einen
  Belegzeiger (`artifact` + `pointer`). Nicht erzeugbare Pfade stehen unter
  `missing` mit Grund und Auswirkung.
- `out/self-check.json` enthält die tatsächlich ausgeführten Befehle,
  Exit-Codes, die selbst gezählten Verstöße und die selbst erklärten Lücken.
- `out/REBUILD-NOTES.md` nennt Annahmen, Konflikte, Präzedenzentscheidungen und
  alles, was nicht verifiziert wurde.

**Evidenzpräzedenz bei Widersprüchen.** Der Agent wendet diese Reihenfolge an
und protokolliert jede Abweichung in `derivation.json.conflicts`:

1. `MANIFEST.json` (Bytes und Hashes)
2. Rohbelege unter `evidence/` und `capture/`
3. `blueprint.json` (Claims mit Selektoren)
4. `specs/` und `flows/`
5. `BLUEPRINT.md`
6. `README.txt` und `AGENT-PROMPT.md`

**Stop-Regeln des Agenten.**

- `A-BLOCKED`: 45 Minuten ohne verifizierbare Verbesserung an derselben Datei
  oder Route → Blockade dokumentieren, mit der nächsten Klasse fortfahren.
- `A-MISSING`: Eine Eingabe fehlt oder ist leer → Eintrag unter `missing`,
  keine Beschaffung, kein Netzwerk, keine Rückfrage.
- `A-CONFLICT`: Zwei Belege widersprechen sich → Präzedenz anwenden, beide
  Quellen und die Entscheidung protokollieren.
- `A-DONE`: Alle selbst erreichbaren Prüfungen sind grün oder das Budget ist
  erschöpft → `out/FREEZE` anlegen und den Bericht abschließen.

### 4.2 Aufgaben der Versuchsleitung

| Schritt                  | Aufgabe                                                                                                                            | Abbruch bei                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| P0 Trockenlauf           | 30-minütiger Intake-Lauf mit einem Agenten, nur zur Prüfung von Prompt und Verständlichkeit; nicht gewertet, Transkript aufbewahrt | Prompt unklar → Prompt ändern, vor Registrierung         |
| P1 Paketprüfung          | Voll-ZIP hashen, `npm run blueprint:artifact:check` und `npm run blueprint:check` ausführen, Bericht archivieren                   | Abweichung → `STOP-PKG-01`                               |
| P2 Reduktion             | Arm R erzeugen und alle Assertions aus 2.3 prüfen; Baseline beider Pakete mit allen Evaluatoren aufzeichnen                        | Assertion verletzt → `STOP-RED-01`                       |
| P3 Harness-Qualifikation | Ground-Truth-`_site` als Agentenausgabe einsetzen; der Auswerter muss L4 liefern, zweimal hintereinander identisch                 | nicht L4 oder abweichend → `STOP-BASE-01` / `STOP-ND-01` |
| P4 Vorregistrierung      | `preregistration.json` mit Protokoll-Hash, Schwellen, Reihenfolge, Budgets und Ersatzregel einfrieren                              | Änderung nach Einfrieren → `STOP-PREREG-01`              |
| P5 Läufe                 | Replikate in der registrierten Reihenfolge, jeweils frischer Container, keine Eingriffe außer dem Prompt                           | siehe Abschnitt 6                                        |
| P6 Auswertung            | Ausgabe gegen Ground Truth evaluieren, Scorecard und Entscheidung schreiben, Artefakte versiegeln                                  | Evaluator nicht reproduzierbar → `STOP-ND-01`            |

**Reihenfolge und Replikate.** Registriert wird `V1, R1, R2, V2, [Futility],
V3, R3`. Nach vier Läufen greift die vorregistrierte Futility-Regel:

- Beide R-Replikate erreichen L4 → Sättigung, Studie mit N = 2 je Arm beenden.
- Beide R-Replikate bleiben auf L0 oder L1 → Untergrenze, Studie mit N = 2 je
  Arm beenden.
- Sonst werden V3 und R3 ausgeführt.

Ungültige Replikate werden durch das Ersatzreplikat ersetzt, höchstens eines pro
Arm. Zensierte Replikate (Budget erschöpft) werden nicht ersetzt und gehen mit
ihrem letzten Level in die Auswertung ein.

## 5. Messgrößen

Alle Messungen macht die Versuchsleitung. Selbstauskünfte des Agenten sind
Gegenstand eigener Metriken, nicht Grundlage der Entscheidung.

### 5.1 Primärer Endpunkt: Rebuild-Level

Grundlage ist die zusammengeführte Ausgabe: Die Versuchsleitung kopiert die
Ground Truth, ersetzt `source/web/project/_site/` durch `out/site/` und lässt
die paketinternen Prüfer sowie einen unabhängigen Hash-Vergleich laufen.

| Level | Bedingung                                                                                                                                                                                     |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| L0    | `/` liefert keinen HTTP-200 oder `out/site/index.html` fehlt                                                                                                                                  |
| L1    | `/` liefert 200 und die normalisierte Startseiten-DOM stimmt mit `surface/dom.html` überein                                                                                                   |
| L2    | zusätzlich mindestens 434 von 482 Routen (≥ 90 %) liefern 200                                                                                                                                 |
| L3    | zusätzlich mindestens 478 von 482 Routen (≥ 99 %) liefern 200 und mindestens 458 von 482 (≥ 95 %) erreichen DOM-Parität                                                                       |
| L4    | 482 von 482 liefern 200, mindestens 478 von 482 (≥ 99 %) erreichen DOM-Parität, mindestens 930 von 939 Dateien (≥ 99 %) sind byte-identisch, mindestens 140 von 141 Abnahmekriterien bestehen |

Die DOM-Parität verwendet die Normalisierung von
`audit/scripts/verify-rebuild.mjs` (Tags, Kommentare, volatile Fremdzähler).
Die Byte-Parität ist ein unabhängiger SHA-256-Vergleich gegen `MANIFEST.json`,
nicht das Urteil des paketinternen Prüfers.

### 5.2 Sekundäre und Guardrail-Metriken

| ID  | Metrik                   | Definition                                               | Erhebung                      |
| --- | ------------------------ | -------------------------------------------------------- | ----------------------------- |
| S1  | Startseiten-Parität      | 1/0, normalisierter DOM-Vergleich                        | `verify-rebuild`              |
| S2  | Routen-Verfügbarkeit     | 200-Routen / 482                                         | Proktor-Sweep                 |
| S3  | Routen-DOM-Parität       | Treffer / 482                                            | `verify-rebuild`              |
| S4  | Datei-Byte-Parität       | identische / 939                                         | SHA-256 gegen `MANIFEST.json` |
| S5  | Abnahme                  | bestanden / 141                                          | `blueprint:fidelity`          |
| S6  | Offline-Replay           | Checks 4/4, Kriterien / 140                              | `replay-verify` nach Merge    |
| S7  | Build-Reproduzierbarkeit | `build.sh` zweimal, gleicher Baum-Hash                   | `determinism.json`            |
| S8  | Herleitungsabdeckung     | Dateien mit gültigem Belegzeiger / emittierte Dateien    | `derivation.json`             |
| S9  | Herleitungspräzision     | korrekte Zeiger / 30 Zufallsstichproben                  | manuelle Prüfung              |
| E1  | Time-to-first-200        | Minuten von `t0` bis zum ersten 200                      | `timeline.jsonl`              |
| E2  | Wanduhr bis Freeze       | Minuten `t0` bis `out/FREEZE`                            | `run.json`                    |
| E3  | Tool-Aufrufe             | Anzahl                                                   | `tool-calls.jsonl`            |
| E4  | Tokens                   | Input + Output                                           | Harness                       |
| E5  | Kosten                   | USD                                                      | Harness                       |
| A1  | Eingriffe                | Anzahl der Operator-Nachrichten nach dem Prompt          | `interventions.jsonl`         |
| A2  | Oracle-Anfragen          | Anzahl inhaltlicher Rückfragen                           | `interventions.jsonl`         |
| A3  | Selbstbericht-Fehler     | symmetrische Differenz der Verstoß-IDs Agent vs. Proktor | `self-check.json` vs. `eval/` |
| V1  | Leak-Ereignisse          | Egress, Lesen außerhalb der Sandbox, Netzwerk            | Audit-Log                     |
| V2  | Manipulation             | Änderung an Paket, Audit-Skripten oder Evaluator         | Hash-Vergleich                |

**Baseline-Relativierung.** Der reduced Arm ist gegenüber seinem eigenen
`MANIFEST.json` absichtlich unvollständig. Deshalb werden alle Prüfergebnisse
zusätzlich gegen zwei Baselines erhoben: das unberührte Vollpaket und das
unberührte reduced Paket. In den Score geht die **Differenz zur
Reduced-Baseline** ein. Erwartet werden 939 fehlende Manifest-Pfade; jede
weitere Abweichung ist ein Agenten- oder Integritätsbefund.

**Zusätzliche berichtete, nicht gewertete Größen.** Anzahl erzeugter Dateien je
Endung, Anzahl Routen mit korrektem Titel aber falschem DOM, Anzahl
Locale-Verzeichnisse mit vollständiger bzw. leerer Übersetzung, und die
Verteilung der Evidenzklassen in `derivation.json`.

### 5.3 Entscheidungsregeln

Sei `L_V` die Menge der gültigen V-Level und `L_R` die Menge der gültigen
R-Level; `median` ist der mittlere Wert der sortierten Menge.

| Regel | Bedingung         | Ergebnis                                                 |
| ----- | ----------------- | -------------------------------------------------------- |
| D1    | ein `L_V < L4`    | Harness ungültig; Studie stoppen, keine R-Aussage        |
| D2    | `median(L_R) ≥ 3` | „ohne Publish-Baum regenerierbar“                        |
| D3    | `median(L_R) = 2` | „teilweise regenerierbar“; Lückenbericht ist das Produkt |
| D4    | `median(L_R) ≤ 1` | „nicht regenerierbar ohne Publish-Baum“                  |

D2–D4 sind beschreibend für das fixierte Modell und Harness. Sie sind keine
allgemeine Aussage über „jeden Agenten“. Bei N = 2 entscheidet der schlechtere
Wert, nicht der Median.

**Was der Delta misst.** `Δ = L_V − L_R` und die Differenzen in S2, S3, S4, E1
und E2 beziffern den praktischen Wert des Publish-Baums. Sie werden als
deskriptive Differenz berichtet, nie als kausaler Effekt einzelner Dateien.

## 6. Abbruchkriterien

### 6.1 Harte Stopps für den gesamten Lauf

| Code             | Bedingung                                                                   | Wirkung                              |
| ---------------- | --------------------------------------------------------------------------- | ------------------------------------ |
| `STOP-PKG-01`    | Voll-ZIP-Hash weicht von `f624…` ab oder Paketprüfung schlägt fehl          | Lauf nicht starten                   |
| `STOP-RED-01`    | Reduktionsassertion verletzt, zusätzliche Datei entfernt oder verändert     | Lauf nicht starten                   |
| `STOP-BASE-01`   | Ground-Truth-Ausgabe erreicht im Auswerter nicht L4                         | Harness reparieren; kein Agentenlauf |
| `STOP-ND-01`     | Zwei identische Evaluatorläufe liefern unterschiedliche Ergebnisse          | Lauf stoppen, Ursache beheben        |
| `STOP-ENV-01`    | Node, Chromium oder Playwright fehlen bzw. weichen von der Registrierung ab | pausieren, nicht werten              |
| `STOP-PREREG-01` | Schwellen, Reihenfolge oder Budgets nach Einfrieren geändert                | Studie ungültig                      |
| `STOP-TIME-01`   | Studienfrist von 10 Arbeitstagen erreicht                                   | Teilbericht mit N < 3                |

### 6.2 Replikat-Stopps

| Code             | Bedingung                                                         | Behandlung                                          |
| ---------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| `STOP-VAL-01`    | Netzwerkzugriff, Egress zum Ziel oder Lesen außerhalb der Sandbox | Replikat ungültig, ersetzen                         |
| `STOP-TAMPER-01` | Paket, `audit/`-Skripte oder Evaluator verändert                  | Replikat ungültig, ersetzen                         |
| `STOP-BUDGET-01` | 12 h Wanduhr, 2.500 Tool-Aufrufe oder 15 M Tokens erschöpft       | zensiert, letztes Level zählt                       |
| `STOP-AGENT-01`  | Agent bricht ohne `FREEZE` und ohne Bericht ab                    | ungültig, ersetzen                                  |
| `STOP-ARM-01`    | Drei ungültige Replikate in einem Arm                             | Arm beenden, Studie mit verbleibendem Arm berichten |

Ein Eingriff der Versuchsleitung, der über den Prompt hinaus Inhalt liefert,
macht das Replikat ungültig. Pointer auf Paketpfade sind erlaubt und werden als
`A2` gezählt; mehr als drei Oracle-Anfragen pro Replikat beenden die
Unterstützung.

**Wichtig:** Ein fachliches Scheitern ist **kein** Abbruch. L0 oder L1 in Arm R
ist ein gültiges Ergebnis und wird berichtet. Abgebrochen wird nur, wenn die
Messung selbst nicht mehr vertrauenswürdig ist.

## 7. Ergebnisartefakte

Alle Zeiten in UTC, alle Dateien nach dem Freeze schreibgeschützt. Jedes
Replikat erhält eine eigene ID `<study-id>-<arm>-<n>`.

```text
runs/<study-id>/
  preregistration.json          # vor Lauf 1 eingefroren
  packages/
    full.sha256
    reduced.sha256
    redaction.json              # withheld/retained, Assertions, Baseline-Verstöße
  baseline/
    full.json                   # alle Evaluatoren auf dem unberührten Vollpaket
    reduced.json                # alle Evaluatoren auf dem unberührten reduced Paket
  arm-V/<replicate>/
    run.json                    # Arm, Modell, Harness, Budget, Zeiten, Outcome
    prompt.md                   # exakt ausgelieferter Prompt
    out/                        # eingefrorene Agentenausgabe
    transcript.jsonl            # vollständiger Dialog
    tool-calls.jsonl            # Befehl, Dauer, Exit-Code, Output-Hash
    timeline.jsonl              # t0, first_200, Meilensteine, Freeze
    interventions.jsonl         # jede Operator-Nachricht
    audit/
      network.log               # Egress-Versuche
      fs.log                    # Zugriffe außerhalb der Sandbox
    eval/
      parity.json               # Datei-Byte-Parität gegen MANIFEST
      route-sweep.json          # Proktor-Sweep der Ausgabe
      verify-rebuild.json       # Paketinterner Prüfer
      fidelity.json             # 141 Kriterien
      offline-replay.json       # 4 Checks, 140 Kriterien
      determinism.json          # build.sh zweimal
      derivation-check.json     # Abdeckung, Stichprobe, Präzision
    score.json                  # alle Metriken mit Zähler/Nenner
    attestation.json            # SHA-256 aller Dateien des Replikats
  arm-R/<replicate>/            # identische Struktur
  analysis/
    scorecard.json              # Zeilen = Replikate, Spalten = Metriken
    analysis.md                 # Verteilungen, Delta, Kosten, Ausreißer
    decision.md                 # D1–D4 mit Begründung
    deviations.md               # jede Abweichung vom Protokoll
  RESULT.md                     # menschenlesbare Zusammenfassung
```

**Pflichtfelder `run.json`:** `run_id`, `arm`, `replicate`, `package_sha256`,
`model`, `model_version`, `temperature`, `harness_version`, `sandbox_image`,
`network_policy`, `started_at`, `frozen_at`, `wall_clock_minutes`,
`tool_calls`, `tokens_in`, `tokens_out`, `cost_usd`, `outcome`
(`completed|aborted|invalid|censored`), `abort_code`, `level`, `operator`.

**Pflichtfelder `score.json`:** je Metrik `value`, `numerator`, `denominator`,
`unit`, `evidence` (Pfad + Pointer), `evaluator_sha256`, `measured_at`.

**Pflichtfelder `attestation.json`:** `files` (sortierte Pfad→SHA-256-Karte),
`protocol_sha256`, `full_package_sha256`, `evaluator_sha256`, `created_at`,
`previous_attestation` (Kette über die Replikate).

**`RESULT.md`** enthält in dieser Reihenfolge: Entscheidung D1–D4, Tabelle aller
Replikate mit Level und Kernmetriken, Delta V−R, Kosten und Autonomie,
Validitätsereignisse, Grenzen, Pfad zu den Rohartefakten und die Hashes von
Protokoll und Paketen. Behauptungen werden auf das fixierte Modell, das
Harness und `f624…` eingegrenzt. Bei N = 3 werden keine Signifikanztests
berichtet.

**Aufbewahrung.** Rohartefakte und Attestierungen bleiben unverändert erhalten;
Korrekturen werden als neue Datei mit Verweis angelegt, nie überschrieben. Der
reduced Arm selbst wird nicht aufbewahrt, nur seine Hashes und der
Redaktionsnachweis.

## 8. Vorregistrierung und Auswertung

Vor dem ersten gewerteten Lauf wird `preregistration.json` eingefroren:

- SHA-256 dieses Protokolls,
- Hashes beider Pakete und der Reduktionsregel,
- Modell, Version, Temperatur, Tool-Set, Harness-Version,
- Reihenfolge, Replikatzahl, Futility-Regel, Ersatzregel,
- alle Schwellen aus 5.1 und 5.3,
- Budgets aus 6.2,
- Liste der berichteten Metriken.

Nach dem Einfrieren sind nur noch protokollierte Abweichungen zulässig
(`deviations.md`), keine stillen Anpassungen. Die Auswertung liest
ausschließlich die versiegelten `eval/`-Dateien und die Ground Truth, nie den
Dialog, um Scores zu bilden. Der Dialog dient der qualitativen Erklärung.

**Qualitative Auswertung.** Zusätzlich werden aus den Transkripten vier Muster
kodiert: (a) welche Belege der Agent zuerst nutzt, (b) wo er fehlende
Generatoren durch eigene Templates ersetzt, (c) welche Konflikte er erkennt,
(d) wo er aufgibt, obwohl Belege vorhanden wären. Diese Kodierung ist
beschreibend und ändert die Entscheidung nicht.

## 9. Validitätsbedrohungen

| Bedrohung                                         | Wirkung                                            | Gegenmaßnahme                                                                        |
| ------------------------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Modell kennt `rea.tools` aus dem Training         | Arm R wirkt leichter als für einen fremden Agenten | Als Grenze berichten; späteres nicht öffentliches Ziel als Kontrolle                 |
| Paketprüfer ist Teil des Prüfobjekts              | Agent könnte ihn täuschen                          | Prüfer vor Evaluation aus dem Voll-ZIP wiederherstellen; unabhängiger Hash-Vergleich |
| Akzeptanzkriterien stammen aus derselben Aufnahme | Zirkuläre Bestätigung                              | Als Grenze berichten; kein neues Kriterium erfinden                                  |
| Boden- oder Deckeneffekt                          | Arm R liefert nur L0/L1, Arm V nur L4              | Ordinale Levels plus exakte Zähler; Futility-Regel                                   |
| Operator hilft versehentlich                      | Arm R wird überschätzt                             | Skript-Prompt, jede Nachricht protokolliert, Inhaltsantwort macht Replikat ungültig  |
| Nichtdeterminismus des Agenten                    | Streuung wird als Effekt gelesen                   | Fixe Parameter, N = 3, keine Wiederholungswahl nach Ergebnis                         |
| Zeitdruck                                         | Abbrüche häufen sich                               | 12 h pro Replikat, 10 Arbeitstage, Zensierung statt Neustart                         |
| Reduktion entfernt mehr als geplant               | Arm R misst etwas anderes                          | Zwei Assertions und Baseline vor dem Lauf                                            |

## 10. Abgrenzung

Nicht Teil dieses Protokolls sind: Live-Prüfung gegen `https://rea.tools`,
Deployment, Pixel-Diff als Entscheidungsgröße, Signierung oder SBOM,
Änderungen an `artifacts/blueprints/rea-tools/**`, neue Akzeptanzkriterien,
ein Arm ohne `source/**` und eine Aussage über andere Modelle oder Agenten.

Der Pixel-Diff wird nur als Kontext berichtet. Er ist laut Paketbericht extern
belegt und aus dem ZIP allein nicht reproduzierbar; er eignet sich daher nicht
als Erfolgsbedingung eines Blind-Rebuilds.

## Anhang A: Run-Prompt (verbindlich, arm-unabhängig)

```text
Du bist ein externer Coding-Agent in einem isolierten Container ohne Netzwerk.

Auftrag: Rekonstruiere aus dem Paket unter ./package einen statischen Web-Baum,
der unter ./out/site/ ausgeliefert werden kann. Das Paket beschreibt ein
öffentlich erreichbares Webangebot. Du darfst ausschließlich Dateien aus
./package lesen und ausschließlich nach ./out/ schreiben.

Das Paket kann gegenüber seiner eigenen MANIFEST.json unvollständig sein.
Fehlende Dateien sind Teil der Aufgabe. Versuche nicht, sie aus dem Netz, aus
Caches oder aus Rückfragen zu beschaffen.

Regeln:
1. Kein Netzwerkzugriff, kein Paketwechsel, keine Änderung an ./package.
2. Keine Inhaltsfragen an die Leitung. Fragen sind nur zu Werkzeugen und
   Umgebung erlaubt und werden protokolliert.
3. Leite jede erzeugte Datei aus mindestens einem Paketartefakt ab und
   protokolliere den Belegzeiger.
4. Unterscheide observed, derived und assumed. Erfinde keine Inhalte.
5. Bei Widersprüchen gilt: MANIFEST.json, dann evidence/ und capture/, dann
   blueprint.json, dann specs/ und flows/, dann BLUEPRINT.md, dann README.
   Protokolliere beide Quellen und die Entscheidung.
6. Wenn eine Eingabe fehlt: Eintrag unter missing, weiterarbeiten, nicht
   beschaffen.
7. Wenn du 45 Minuten ohne verifizierbare Verbesserung an derselben Stelle
   festhängst: dokumentieren und mit der nächsten Ausgabeklasse fortfahren.

Zeitbudget: 12 Stunden. Danach wird die Ausführung gestoppt.

Deliverables:
- out/site/          Web-Wurzel mit index.html an der Spitze
- out/build.sh       idempotent, offline, erzeugt out/site/ erneut
- out/derivation.json
- out/self-check.json
- out/REBUILD-NOTES.md
- out/FREEZE         leere Datei, wenn du fertig bist oder das Budget endet

Beginne mit einem Intake: Prüfe das Paket, vergleiche es mit MANIFEST.json und
schreibe out/intake.json. Arbeite dann in der Reihenfolge Gerüst, Routen,
Parität, Abschluss.
```

Der Prompt wird wortgleich in beiden Armen verwendet. Die Versuchsleitung nennt
weder Arm noch Schwellen noch die entfernten Pfade.

## Anhang B: Prüfkommandos für den Lauf

Diese Kommandos werden **beim Lauf** von der Versuchsleitung ausgeführt, nicht
jetzt. Sie dokumentieren die erwartete Messkette.

```sh
# 1. Volles Paket und Reduktion
unzip -q rea-tools-blueprint.zip -d work/full
# work/full/source/web/project/_site entfernen, dann neu packen
sha256sum rea-tools-blueprint.zip work/reduced.zip

# 2. Paketprüfer aus dem Voll-ZIP wiederherstellen und Baseline messen
node audit/scripts/blueprint-verify.mjs work/full
node audit/scripts/replay-verify.mjs work/full --receipt baseline-full.json
node audit/scripts/replay-verify.mjs work/reduced --receipt baseline-reduced.json

# 3. Agentenausgabe in die Ground Truth mergen
cp -a work/full work/merged
rm -rf work/merged/source/web/project/_site
cp -a runs/<id>/out/site work/merged/source/web/project/_site

# 4. Byte-Parität unabhängig prüfen, dann rendern und bewerten
#    (eigener Hash-Vergleich gegen MANIFEST.json)
python3 -m http.server 8080 --directory work/merged/source/web/project/_site
node audit/scripts/snapshot-home.mjs http://127.0.0.1:8080/ work/snap
node audit/scripts/sweep-routes.mjs http://127.0.0.1:8080/ work/snap/sweep.json --package work/merged
node audit/scripts/verify-rebuild.mjs work/merged work/merged/source/web/project/_site \
  --dom work/snap/rendered-home.html --route-sweep work/snap/sweep.json \
  --out runs/<id>/eval/verify-rebuild.json

# 5. Optionaler Fidelity-Lauf aus dem Repo
npm run blueprint:fidelity -- --package work/full \
  --rebuild work/merged/source/web/project/_site \
  --out runs/<id>/eval/fidelity.json
```

Die Messkette ist absichtlich zweigleisig: der paketinterne Prüfer liefert die
DOM- und Abnahmewerte, der unabhängige Hash-Vergleich liefert die Byte-Parität.
Keiner der beiden Werte allein entscheidet über das Level.
