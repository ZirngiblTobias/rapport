# Rapport – Code-Dokumentation

Dieses Dokument beschreibt Aufbau und Funktionsweise des Codes. Bedienung und Betrieb stehen im [README](../README.md).

## Überblick

```text
Browser (PWA)                                   Server (Docker)
┌─────────────────────────────┐   POST /api/sync   ┌──────────────────────┐
│ app.js                      │ ─────────────────▶ │ server.py            │
│  ├─ Zustand im Speicher     │ ◀───────────────── │  ├─ synchronize()    │
│  ├─ localStorage (Offline)  │   Serverstand      │  ├─ read_state()     │
│  └─ render*()               │                    │  └─ SQLite (WAL)     │
│ sw.js  (Cache App-Dateien)  │   GET  /*          │      /data/*.sqlite  │
└─────────────────────────────┘ ─────────────────▶ └──────────────────────┘
```

- **Ein Prozess, eine Datei:** `server.py` liefert die statischen Dateien aus, stellt die JSON-API bereit und spricht SQLite. Keine externen Pakete.
- **Offline first:** Der Browser ist bei jeder Änderung sofort fertig (localStorage). Der Server wird danach im Hintergrund abgeglichen.
- **Kein Build-Schritt:** HTML, CSS und JavaScript werden so ausgeliefert, wie sie im Repo liegen.

## Datenmodell

### Kontakt (Client und Server identisch)

```jsonc
{
  "id": "uuid",                  // Pflicht, max. 128 Zeichen
  "name": "Anna Becker",
  "category": "Beruf",
  "address": "", "birthday": "1990-03-14", "job": "", "source": "",
  "relationship": "", "spouseName": "",
  "children": [{ "name": "Emma", "gender": "w" }],   // "w" | "m" | "divers" | ""
  "privateNotes": "", "workNotes": "", "sportsInterests": "",
  "politicalInterests": "", "hobbies": "", "conversationHints": "",
  "relationContactId": "uuid",   // optional: verknüpfter Kontakt
  "relationType": "Bruder von",
  "createdAt": 1733300000000,    // Unix-Zeit in ms
  "updatedAt": 1733300000000     // entscheidet bei Konflikten
}
```

Der Server prüft nur `id`, `createdAt`, `updatedAt` und `children`. Alle übrigen Felder werden unverändert als JSON gespeichert – neue Formularfelder brauchen deshalb keine Server- oder Schemaänderung.

### SQLite-Schema

| Tabelle | Spalten | Zweck |
| --- | --- | --- |
| `contacts` | `id` (PK), `payload` (JSON), `updated_at`, `deleted` (0/1) | Kontakte und Löschmarker |
| `categories` | `name` (PK), `updated_at` | Kategorienamen |

Gelöschte Kontakte bleiben als **Löschmarker** (`deleted = 1`, `payload = '{}'`) erhalten. Nur so erfährt ein Gerät, das länger offline war, dass ein Kontakt inzwischen gelöscht wurde, statt ihn wieder hochzuladen.

### localStorage-Schlüssel

| Schlüssel | Inhalt |
| --- | --- |
| `rapport.contacts.v3` | Kontakte |
| `rapport.categories.v2` | Kategorien |
| `rapport.deleted.v1` | Löschmarker `{ id, updatedAt }` |
| `rapport.pending-clear.v1` | `"1"`, wenn „Alle Daten löschen“ noch nicht beim Server angekommen ist |
| `rapport.last-sync.v1` | Zeitpunkt des letzten erfolgreichen Abgleichs |
| `rapport.theme.v1` | `"light"` / `"dark"` / leer (= Systemeinstellung) |

Ganz oben in `app.js` werden Werte unter den alten Schlüsseln `people-memory.*` (Vorgängername) einmalig übernommen und gelöscht. Der Block kann entfernt werden, sobald alle Geräte die App einmal geöffnet haben.

## Synchronisierung

Der Abgleich ist absichtlich einfach: Der Client schickt **immer seinen kompletten Stand**, der Server führt zusammen und antwortet mit **seinem kompletten Stand**. Bei einer privaten Kontaktliste (hunderte statt Millionen Einträge) ist das robust und schnell genug.

### Ablauf

1. Jede Änderung setzt `updatedAt = Date.now()`, speichert lokal und ruft `queueSync()` auf (350 ms Entprellung).
2. `syncWithServer()` sendet `POST /api/sync` mit `contacts`, `deletedContacts`, `categories` und ggf. `clearAll`.
3. Der Server schreibt jeden Datensatz nur, wenn `eingehend.updatedAt >= gespeichert.updatedAt` (SQL-Upsert mit `WHERE`). Kontakte und Löschmarker teilen sich dieselbe Regel – wer neuer ist, gewinnt.
4. Der Client führt die Antwort in `mergeServerState()` zusammen: pro ID gewinnt der neuere Eintrag, anschließend werden alle Kontakte entfernt, deren Löschmarker neuer ist.

Eine Synchronisierung wird ausgelöst beim Start, nach jeder Änderung, beim Zurückkehren in den Tab, wenn das Gerät wieder online ist und alle 45 Sekunden bei sichtbarem Tab. Läuft bereits ein Abgleich, wird genau einer nachgeholt (`syncInFlight`/`syncQueued`).

### „Alle Daten löschen“

Setzt `pendingClear`. Der nächste Sync schickt `clearAll: true`; der Server leert beide Tabellen in derselben Transaktion und übernimmt danach die mitgeschickten Löschmarker. Erst nach erfolgreicher Antwort wird `pendingClear` zurückgesetzt – geht die Anfrage schief, wird es beim nächsten Mal wiederholt.

### Grenzen

- Konflikte werden pro **Kontakt** aufgelöst, nicht pro Feld. Bearbeiten zwei Geräte offline denselben Kontakt, gewinnt die spätere Änderung vollständig.
- `updatedAt` stammt von der Geräteuhr. Stark falsch gehende Uhren können zu unerwarteten Ergebnissen führen.
- Kategorien werden nur hinzugefügt, nie serverseitig gelöscht.

## HTTP-API

Alle Antworten sind JSON (`Cache-Control: no-store`). Bei gesetztem `APP_USERNAME` verlangen alle Routen außer `/api/health` HTTP Basic Auth.

| Methode | Pfad | Beschreibung |
| --- | --- | --- |
| `GET` | `/api/health` | Healthcheck, prüft auch die DB-Verbindung. Ohne Anmeldung. |
| `GET` | `/api/state` | Aktueller Serverstand |
| `POST` | `/api/sync` | Abgleich (Body max. 2 MB) |
| `GET` | `/`, Dateien | Statische Dateien aus der Whitelist `STATIC_FILES` |

**Request `POST /api/sync`**

```json
{ "contacts": [], "deletedContacts": [{ "id": "…", "updatedAt": 0 }], "categories": [], "clearAll": false }
```

Limits: 10 000 Kontakte, 20 000 Löschmarker, 1 000 Kategorien pro Anfrage.

**Antwort (`/api/state` und `/api/sync`)**

```json
{ "ok": true, "serverTime": 0, "contacts": [], "deletedContacts": [], "categories": [] }
```

Fehler: `400` (ungültiges JSON/Format), `401` (Anmeldung fehlt), `404`, `413` (leer oder zu groß), `500`.

## Server (`server.py`)

| Bereich | Funktionen |
| --- | --- |
| Start | `initialize_database()` legt Tabellen, Index und Standardkategorien an; `run()` startet den `ThreadingHTTPServer`. |
| Validierung | `clean_contact()`, `clean_tombstone()`, `clean_category()`, `as_timestamp()` |
| Daten | `read_state()`, `synchronize()` (eine Transaktion mit `BEGIN IMMEDIATE`) |
| HTTP | `AppHandler`: `do_GET`, `do_POST`, `is_authorized`, `send_static`, `send_json`, `send_body` |

Details:

- Eine SQLite-Verbindung für alle Threads, geschützt durch `DB_LOCK`. Für eine Einzelperson ist das mehr als ausreichend.
- **CSRF-Schutz:** `POST /api/sync` akzeptiert nur `Content-Type: application/json`, und ein mitgeschickter `Origin`-Header muss zur eigenen Adresse passen (`is_same_origin_json()`). Ohne diesen Schutz könnte eine fremde Webseite per verstecktem Formular `{"clearAll": true}` senden und alle Kontakte löschen – besonders, wenn keine Anmeldung gesetzt ist.
- **Uhrzeit-Schutz:** `as_timestamp()` kappt Zeitstempel bei „jetzt + 5 Minuten“. Ein Gerät mit falsch gestellter Uhr (z. B. Jahr 2099) würde sonst jede spätere Änderung anderer Geräte dauerhaft überstimmen.
- `send_static()` liefert nur Dateien aus `STATIC_FILES`. Pfade ohne Dateiendung (`/kontakte`) bekommen `index.html`, alles andere mit Endung, das nicht gelistet ist, ergibt `404`. Pfad-Traversal ist dadurch ausgeschlossen.
- Jede Antwort trägt Sicherheits-Header inkl. strikter Content-Security-Policy (`script-src 'self'`, keine Inline-Skripte). `style-src` erlaubt `'unsafe-inline'`, weil die Oberfläche Animationen über `style="--item-index:…"` steuert.
- Der Passwortvergleich nutzt `hmac.compare_digest` (konstante Laufzeit).

## Frontend (`app.js`)

Ein einzelnes Skript ohne Framework. Der Zustand liegt in wenigen Modulvariablen (`contacts`, `categories`, `deletedContacts`, `pendingClear` …); nach jeder Änderung wird neu gerendert.

| Bereich | Funktionen |
| --- | --- |
| Start | `init()`, `registerEvents()`, `registerServiceWorker()` |
| Laden/Speichern | `loadContacts()`, `loadCategories()`, `loadDeletedContacts()`, `normalizeContact()`, `persistLocalState()` |
| Theme | `initTheme()`, `toggleTheme()`, `applyTheme()` – ohne gespeicherte Wahl folgt die App dem System |
| Formular | `openDialog()`, `onSave()`, `onDelete()`, `addChildRow()`, `getChildrenFromForm()`, `refreshRelationOptions()` |
| Daten | `onCreateCategory()`, `clearData()`, `exportData()` |
| Rendering | `render()` → `renderStats()`, `renderCharts()`, `renderBirthdays()`, `renderCategories()`, `renderContacts()` |
| Sync | `queueSync()`, `syncWithServer()`, `mergeServerState()`, `mergeDeletedContacts()`, `setSyncStatus()` |
| Hilfen | `createId()`, `escapeHtml()`, `nextBirthday()`, `formatFullDate()`, `formatBirthdayCard()`, `getInitials()` |

Hinweise:

- **XSS-Schutz:** Alles, was per `innerHTML` eingesetzt wird, läuft durch `escapeHtml()`; einfache Texte werden über `textContent` gesetzt.
- **IDs:** `crypto.randomUUID()` gibt es nur in sicheren Kontexten (HTTPS/localhost). Beim Zugriff über `http://SERVER-IP` erzeugt `createId()` die UUID über `crypto.getRandomValues()`.
- **Suche:** durchsucht alle Textfelder und Kinder, aber nicht IDs und Zeitstempel.
- **Löschen:** entfernt den Kontakt, legt einen Löschmarker an und löst Verknüpfungen anderer Kontakte zu ihm.

## Service Worker (`sw.js`)

Strategie **network first**: Jede Anfrage geht zuerst ans Netz und aktualisiert den Cache; nur wenn das Netz fehlt, kommt die Datei aus dem Cache. `/api/*` wird nie gecacht. Bei Änderungen an den App-Dateien `CACHE_NAME` hochzählen, damit alte Caches entfernt werden.

## Icon

`docs/icon.svg` ist die Vektorquelle des App-Icons (gleiche Bildsprache wie die Schwester-Apps Hauskontor und Bounty). Die PNGs in `icons/` werden daraus erzeugt, z. B. mit `rsvg-convert -w 512 -h 512 docs/icon.svg -o icons/icon-512.png`. Für `apple-touch-icon.png` die Ecken nicht abrunden (`rx="0"`), weil iOS selbst maskiert und transparente Ecken schwarz darstellt.

## Container

- `Dockerfile`: `python:3.13-alpine`, eigener Benutzer (UID 10001), Healthcheck auf `/api/health`.
- `compose.yaml`: schreibgeschütztes Root-Dateisystem, `tmpfs` für `/tmp`, `no-new-privileges`, Daten im Volume `rapport-data` unter `/data`.
- `.dockerignore` arbeitet als Whitelist – nur die Laufzeitdateien landen im Image.

## Tests

```bash
python3 -m unittest discover -s tests -v
```

`tests/test_server.py` deckt die Sync-Regeln ab (Round-Trip, ältere Änderung überschreibt keine neuere, Löschmarker gewinnt, ungültige Daten) und startet für die HTTP-Tests einen echten Server auf einem freien Port (Health ohne Login, 401 ohne Login, Datei-Whitelist inkl. Traversal, Sync-Endpunkt).

## Erweitern

- **Neues Kontaktfeld:** Eingabe mit passendem `name` im Formular in `index.html` ergänzen und ggf. in `renderContacts()` anzeigen. Speichern und Sync funktionieren automatisch.
- **Neue statische Datei:** in `STATIC_FILES` (`server.py`), `APP_SHELL` (`sw.js`) und `.dockerignore` eintragen.
