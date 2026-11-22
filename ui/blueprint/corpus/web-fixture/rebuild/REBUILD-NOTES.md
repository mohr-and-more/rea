# Rebuild-Notizen — Shop

Dieses Verzeichnis ist der Rebuild, der **ausschließlich** aus dem Blaupausen-Paket
abgeleitet wurde: `BLUEPRINT.md` (Abschnitt 1, verbindliche Reihenfolge),
`AGENT-PROMPT.md`, `specs/ui.md`, `specs/logic.md`, `flows/flows.json`,
`acceptance.json`, `surface/dom.html`, `surface/storage.json` und
`evidence/web-capture.json`.

## Zugang zum Original

Das Original-Artefakt (`https://shop.test/`) war **nicht** zugänglich: kein Netz,
kein laufender Zielserver, kein Quelltext. Der Rebuild stützt sich allein auf die
Bytes im Paket. Das ist keine Einschränkung des Ergebnisses, sondern die
Voraussetzung des Beweises — mit Zugang zum Original wäre der Lauf kein Beleg
dafür, dass die Dokumentation allein trägt.

Offen gelegt: Beim Inspizieren des Repositories war der Platzhalter
`rebuild/surface/dom.html` sichtbar, der eine einzelne Zeile mit demselben DOM
enthielt, das `surface/dom.html` im Paket ohnehin ausliefert. Es wurde daraus
keine Information übernommen, die nicht im Paket steht.

## Reihenfolge und Ergebnis

| Schritt         | Ergebnis im Rebuild                                                     | Beleg im Paket                                 |
| --------------- | ----------------------------------------------------------------------- | ---------------------------------------------- |
| 1 Gerüst        | `package.json`, `server.mjs`, lokaler HTTP-Server                       | `specs/logic.md`, `flows/flows.json`           |
| 2 Oberfläche    | `index.html`, `styles.css`; `main`, `h1`, `#buy`, `a[href="/orders"]`   | `surface/dom.html`, `specs/ui.md`              |
| 3 Routen        | `GET /`, `GET /orders`                                                  | `flows/flows.json` (nur `/` belegt), DOM-Link  |
| 4 API           | `GET /api/orders` → 200                                                 | `specs/logic.md`, `evidence/web-capture.json`  |
| 5 Interaktion   | Klick auf `#buy` ruft `GET /api/orders`                                 | Request im Beleg; **Bindung nicht beobachtet** |
| 6 Statisches JS | **übersprungen**                                                        | keine statische Evidenz im Paket               |
| 7 Abgleich      | `surface/dom.html`, `surface/storage.json`, `evidence/web-capture.json` | `acceptance.json`                              |

## Annahmen (nicht observed)

- **A1 — Seiteninhalt von `/orders`.** Der DOM-Link belegt das Ziel, nicht den
  Inhalt. Die Seite übernimmt den beobachteten Linktext „Bestellungen" als
  Überschrift. Auflösung: Aufnahme der Route mit DOM.
- **A2 — Antwortkörper von `GET /api/orders`.** Belegt sind Methode, Pfad,
  Status 200 und Typ `fetch`, nicht die Nutzlast. Der Rebuild antwortet mit `[]`.
  Auflösung: Antwortkörper in der Aufnahme erfassen.
- **A3 — Klickbindung.** Dass `#buy` den beobachteten Request auslöst, ist nicht
  aufgezeichnet; der Rebuild verbindet Button und Request. Auflösung: Aufnahme
  mit Klick und Request-Korrelation.
- **A4 — Gestaltung.** Kein Screenshot, kein Stylesheet im Paket (O1). Das
  Stylesheet hält die Seite nur lesbar; es bildet das Original nicht nach.
  Auflösung: Aufnahme mit Screenshot und Stylesheet-Assets.

## Offene Punkte aus dem Paket

- **O1** kein Screenshot → visuelle Gestaltung nicht belegt.
- **O2** keine statische JavaScript-Evidenz → Schritt 6 bleibt offen; es wurden
  keine Funktionen erfunden.
- **O3** kein Serverquellpfad → Handler-Logik hinter `/api/orders` nicht belegt.

## Ausführung

```sh
node server.mjs                              # http://127.0.0.1:3000/
node audit/scripts/blueprint-verify.mjs .    # Paketprüfung
node audit/scripts/reproduce-fidelity.mjs .  # Fidelity-Bericht reproduzieren
```

Beide Prüfungen laufen im entpackten Paket mit `node` allein; dieses Verzeichnis
liegt dort unter `audit/rebuild/`.
