<p align="center"><img src="docs/icon.svg" width="120" alt=""></p>

# Rapport

**Dein Gedächtnis für Menschen.** Ein schlankes, selbst gehostetes Kontakt-CRM für das eigene Netzwerk: Wer ist wer, wer gehört zu wem, wann ist der nächste Geburtstag und worüber habt ihr zuletzt gesprochen?

Die App läuft als installierbare Web-App (PWA) auf iPhone, Android und Desktop, funktioniert offline und gleicht sich automatisch über deinen eigenen Server ab. Keine Cloud, keine Abhängigkeiten – nur Python-Standardbibliothek und SQLite in einem Container.

![Rapport – Übersicht und Einstellungen](docs/screenshot.jpg)

## Funktionen

- Kontakte mit Basisdaten, Familie (Partner/in, Kinder), Interessen und Gesprächsnotizen
- Kontakte miteinander verknüpfen („Bruder von“, „arbeitet mit“ …)
- Eigene Kategorien, Volltextsuche und Kategoriefilter
- Übersicht mit Kennzahlen, Kategorie-Verteilung und den nächsten Geburtstagen
- Offline-fähig: Änderungen landen sofort im Browser und werden beim nächsten Kontakt zum Server synchronisiert
- Mehrere Geräte: Konflikte werden pro Kontakt aufgelöst (neuere Änderung gewinnt), Löschungen werden mitsynchronisiert
- JSON-Export, helles und dunkles Theme (folgt automatisch dem Gerät)
- Gleiches Design wie Hauskontor, Nestwerk, Schatzkarte und Bounty: großer Titel, weiche Karten, schwebende Tab-Leiste
- Optionale Anmeldung per HTTP Basic Auth

## Schnellstart

Voraussetzung: ein Linux-Server mit Docker und Docker Compose.

```bash
git clone https://github.com/ZirngiblTobias/rapport.git
cd rapport
cp .env.example .env        # optional, Standardwerte funktionieren sofort
docker compose up -d --build
```

Danach ist die App unter `http://SERVER-IP:8081` erreichbar. Auf dem iPhone in Safari öffnen → Teilen → „Zum Home-Bildschirm“.

Prüfen, ob alles läuft:

```bash
docker compose ps
curl http://127.0.0.1:8081/api/health   # {"ok":true,"service":"rapport"}
```

## Konfiguration

Alle Einstellungen stehen in `.env`:

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `APP_PORT` | `8081` | Port auf dem Server |
| `BIND_ADDRESS` | `0.0.0.0` | `0.0.0.0` für Zugriff per IP, `127.0.0.1` hinter einem Reverse Proxy |
| `APP_USERNAME` | leer | Benutzername für die Anmeldung (nur zusammen mit `APP_PASSWORD`) |
| `APP_PASSWORD` | leer | Passwort für die Anmeldung |

Nach einer Änderung: `docker compose up -d`.

> **Sicherheit:** Ohne `APP_USERNAME`/`APP_PASSWORD` kann jede Person mit Zugriff auf die Adresse alle Kontakte sehen und ändern. Im Heimnetz oder über VPN (z. B. Tailscale) ist das in Ordnung. Für Zugriff aus dem Internet immer Anmeldung **und** HTTPS verwenden – Basic Auth überträgt das Passwort sonst im Klartext.

## HTTPS mit Caddy

1. In `.env` `BIND_ADDRESS=127.0.0.1` sowie `APP_USERNAME` und `APP_PASSWORD` setzen, dann `docker compose up -d`.
2. In `/etc/caddy/Caddyfile` eintragen (Domain anpassen):

   ```caddy
   rapport.example.com {
     encode zstd gzip
     reverse_proxy 127.0.0.1:8081
   }
   ```

3. `sudo systemctl reload caddy`

Caddy holt die TLS-Zertifikate automatisch. Die Domain muss per DNS auf den Server zeigen, Port 80 und 443 müssen offen sein.

## Backup & Restore

Backup im laufenden Betrieb (landet in `backups/`):

```bash
./scripts/backup.sh                 # oder: ./scripts/backup.sh /srv/backups/rapport
```

Restore (Dateiname anpassen):

```bash
docker compose stop app
docker compose run --rm -v "$PWD/backups:/restore:ro" app sh -c \
  'cp /restore/rapport-JJJJMMTT-HHMMSS.sqlite /data/rapport.sqlite && rm -f /data/rapport.sqlite-wal /data/rapport.sqlite-shm'
docker compose up -d app
```

Die Datenbank liegt im Docker-Volume `rapport-data`. `docker compose down` lässt sie unangetastet – **`docker compose down -v` löscht sie**.

## Update

```bash
git pull                     # oder neue Dateien über die alten kopieren
docker compose up -d --build
```

Nach dem Update die App einmal neu laden; der Service Worker holt sich die neue Version selbst.

### Umzug von „People Memory“ (iknowu)

Rapport ist der neue Name von People Memory. Datenbank-Format und API sind gleich geblieben, nur Volume und Dateiname heißen anders. Die Daten werden einmalig übernommen:

```bash
# 1. Im alten Projektordner: Container stoppen (das Volume bleibt erhalten)
docker compose down
docker volume ls | grep people_memory_data      # Namen notieren, z. B. iknowu_people_memory_data

# 2. Im neuen Ordner: Image bauen, Daten konsistent kopieren, starten
docker compose build
docker run --rm -v ALTES_VOLUME:/from -v rapport-data:/data rapport:local python -c \
  "import sqlite3; s = sqlite3.connect('/from/people-memory.sqlite'); t = sqlite3.connect('/data/rapport.sqlite'); s.backup(t); t.close(); s.close()"
docker compose up -d
```

Die lokalen Browserdaten (inkl. noch nicht synchronisierter Änderungen und Theme-Wahl) übernimmt die App beim ersten Öffnen unter derselben Adresse automatisch. Wenn alles passt, kann das alte Volume mit `docker volume rm ALTES_VOLUME` weg.

## Projektstruktur

```text
├── server.py          Webserver, JSON-API, SQLite (nur Standardbibliothek)
├── index.html         Oberfläche
├── app.js             Logik, Rendering, Offline-Speicher, Sync
├── styles.css         Design inkl. Dark Mode
├── sw.js              Service Worker (Offline-Cache der App-Dateien)
├── manifest.json      PWA-Manifest
├── icons/             App-Icons (Quelle: docs/icon.svg)
├── scripts/backup.sh  Online-Backup der Datenbank
├── tests/             Unit- und HTTP-Tests
├── docs/CODE.md       Technische Dokumentation
└── LICENSE            Public Domain (Unlicense)
```

## Lokal entwickeln

```bash
DATABASE_PATH=./dev.sqlite PORT=8080 python3 server.py
python3 -m unittest discover -s tests   # 17 Tests: Sync-Logik, HTTP, Sicherheit (CSRF), Randfälle
```

Wie Sync, Datenmodell und API im Detail funktionieren, steht in [docs/CODE.md](docs/CODE.md).

## Entstehung

Idee, Konzept und Funktionsumfang stammen von mir, ebenso der Rahmen: eigener Server oder Programm, alle Daten lokal. Softwarearchitektur, Code, Tests, Texte und Grafiken sind nach meinen Vorgaben mit KI entstanden (Claude Opus 5.6, Vibe Coding). Der Code ist automatisch getestet, aber nicht vollständig von einem Menschen geprüft.

## Lizenz

Public Domain – frei verwendbar, veränderbar und weitergebbar, auch kommerziell, ohne Bedingungen. Details in [LICENSE](LICENSE) ([The Unlicense](https://unlicense.org)).
