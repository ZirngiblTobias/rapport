# Änderungen

## [2.1.0] – 2026-12-05

### Geändert
- Neues Design im gemeinsamen Hausstil mit Hauskontor, Nestwerk, Schatzkarte und Bounty: farbige App-Zeile mit großem Titel (wechselt mit dem Bereich), weiche Karten ohne Rahmen, schwebende Tab-Leiste, „+ Kontakt“ als schwebender Knopf, Formular als Bottom-Sheet
- Systemschrift statt Serifen-Überschriften, Akzentfarbe Blau passend zum Icon, Hell/Dunkel als Symbol-Knopf
- Service-Worker-Cache auf `v2` erhöht, damit iPhones das neue Design sofort laden

### Behoben
- **Sicherheit (CSRF):** Eine fremde Webseite konnte ohne gesetzte Anmeldung per text/plain-Anfrage alle Kontakte löschen. `/api/sync` akzeptiert jetzt nur JSON von der eigenen Adresse.
- Zeitstempel aus der Zukunft (falsch gestellte Geräte-Uhr) blockierten spätere Änderungen anderer Geräte dauerhaft – sie werden jetzt gekappt
- Sehr große Zahlen als Zeitstempel führten zu einem Serverfehler
- Lange Kategorienamen sprengten auf der Übersicht die Karten

### Tests
- 9 neue Tests (`tests/test_edge.py`): CSRF, fremde Herkunft, Uhrzeit-Kappung, Löschen und Wiederherstellen, kaputte Daten, Unicode/HTML, zu große Anfragen, Pfad-Tricks bei statischen Dateien; insgesamt 17
- Automatischer Layout-Check auf 320–820 px (hell/dunkel) und 15 Abläufe im Browser, inklusive Offline-Modus und Nachsynchronisierung
