"""Rapport – Webserver, JSON-API und SQLite-Speicher in einer Datei.

Nur Python-Standardbibliothek. Konfiguration über Umgebungsvariablen:
PORT, DATABASE_PATH, APP_USERNAME, APP_PASSWORD.
"""

import base64
import hmac
import json
import mimetypes
import os
import sqlite3
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

APP_ROOT = Path(__file__).resolve().parent
PORT = int(os.environ.get("PORT", "8080"))
DATABASE_PATH = Path(os.environ.get("DATABASE_PATH", "/data/rapport.sqlite"))
AUTH_USERNAME = os.environ.get("APP_USERNAME", "").strip()
AUTH_PASSWORD = os.environ.get("APP_PASSWORD", "")
MAX_BODY_SIZE = 2 * 1024 * 1024
DEFAULT_CATEGORIES = ("Beruf", "Privat", "Freunde", "Familie", "Verein")

# Nur diese Dateien werden ausgeliefert (Whitelist statt Dateisystem-Zugriff).
STATIC_FILES = {
    "index.html", "styles.css", "app.js", "manifest.json", "sw.js",
    "icons/apple-touch-icon.png", "icons/favicon-32.png",
    "icons/icon-192.png", "icons/icon-512.png",
}
NO_CACHE = {"index.html", "sw.js"}

SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; connect-src 'self'; manifest-src 'self'; "
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
    ),
}

if bool(AUTH_USERNAME) != bool(AUTH_PASSWORD):
    raise RuntimeError("APP_USERNAME und APP_PASSWORD müssen gemeinsam gesetzt werden")

DATABASE_PATH.parent.mkdir(parents=True, exist_ok=True)
DB_LOCK = threading.RLock()
DB = sqlite3.connect(DATABASE_PATH, check_same_thread=False, timeout=30)
DB.row_factory = sqlite3.Row


def now_ms():
    return int(time.time() * 1000)


def initialize_database():
    with DB_LOCK:
        DB.executescript(
            """
            PRAGMA journal_mode = WAL;
            PRAGMA busy_timeout = 5000;
            CREATE TABLE IF NOT EXISTS contacts (
                id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                deleted INTEGER NOT NULL DEFAULT 0 CHECK (deleted IN (0, 1))
            );
            CREATE TABLE IF NOT EXISTS categories (
                name TEXT PRIMARY KEY,
                updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_contacts_deleted_updated
                ON contacts(deleted, updated_at DESC);
            """
        )
        DB.executemany(
            "INSERT OR IGNORE INTO categories(name, updated_at) VALUES (?, ?)",
            ((name, now_ms()) for name in DEFAULT_CATEGORIES),
        )
        DB.commit()


# --- Validierung -----------------------------------------------------------

MAX_CLOCK_SKEW_MS = 5 * 60 * 1000  # Geräte-Uhren dürfen höchstens 5 Minuten vorgehen


def as_timestamp(value):
    """Zeitstempel in ms. Zukunftswerte werden gekappt: Ein Gerät mit falsch gestellter Uhr
    (z. B. Jahr 2099) würde sonst jede spätere Änderung anderer Geräte dauerhaft "überstimmen"."""
    try:
        stamp = max(1, int(value))
    except (TypeError, ValueError, OverflowError):
        return now_ms()
    return min(stamp, now_ms() + MAX_CLOCK_SKEW_MS)


def clean_id(value):
    contact_id = str(value or "").strip()
    return contact_id if 0 < len(contact_id) <= 128 else None


def clean_contact(value):
    if not isinstance(value, dict) or not (contact_id := clean_id(value.get("id"))):
        return None
    contact = dict(value, id=contact_id)
    contact["updatedAt"] = as_timestamp(value.get("updatedAt"))
    contact["createdAt"] = as_timestamp(value.get("createdAt") or contact["updatedAt"])
    if not isinstance(contact.get("children"), list):
        contact["children"] = []
    return contact


def clean_tombstone(value):
    if not isinstance(value, dict) or not (contact_id := clean_id(value.get("id"))):
        return None
    return {"id": contact_id, "updatedAt": as_timestamp(value.get("updatedAt"))}


def clean_category(value):
    return str(value or "").strip()[:120]


# --- Datenzugriff ----------------------------------------------------------

def read_state():
    with DB_LOCK:
        rows = DB.execute(
            "SELECT id, payload, updated_at, deleted FROM contacts ORDER BY updated_at DESC"
        ).fetchall()
        categories = [
            row["name"]
            for row in DB.execute("SELECT name FROM categories ORDER BY name COLLATE NOCASE")
        ]

    contacts, deleted = [], []
    for row in rows:
        if row["deleted"]:
            deleted.append({"id": row["id"], "updatedAt": row["updated_at"]})
            continue
        try:
            contact = json.loads(row["payload"])
        except json.JSONDecodeError:
            continue
        contact.update(id=row["id"], updatedAt=row["updated_at"])
        contacts.append(contact)

    return {
        "ok": True,
        "serverTime": now_ms(),
        "contacts": contacts,
        "deletedContacts": deleted,
        "categories": categories,
    }


def synchronize(payload):
    """Führt den Client-Stand mit der DB zusammen (last write wins pro Kontakt)."""
    if not isinstance(payload, dict):
        raise ValueError("JSON-Objekt erwartet")

    raw_contacts = payload.get("contacts", [])
    raw_deleted = payload.get("deletedContacts", [])
    raw_categories = payload.get("categories", [])
    if not all(isinstance(item, list) for item in (raw_contacts, raw_deleted, raw_categories)):
        raise ValueError("Ungültiges Synchronisationsformat")
    if len(raw_contacts) > 10_000 or len(raw_deleted) > 20_000 or len(raw_categories) > 1_000:
        raise ValueError("Zu viele Datensätze in einer Anfrage")

    contacts = [c for item in raw_contacts if (c := clean_contact(item))]
    deleted = [t for item in raw_deleted if (t := clean_tombstone(item))]
    categories = [c for item in raw_categories if (c := clean_category(item))]

    with DB_LOCK:
        try:
            DB.execute("BEGIN IMMEDIATE")
            if payload.get("clearAll") is True:
                DB.execute("DELETE FROM contacts")
                DB.execute("DELETE FROM categories")

            # Ein Datensatz wird nur überschrieben, wenn der eingehende neuer oder gleich alt ist.
            DB.executemany(
                """
                INSERT INTO contacts(id, payload, updated_at, deleted) VALUES (?, ?, ?, 0)
                ON CONFLICT(id) DO UPDATE SET
                    payload = excluded.payload, updated_at = excluded.updated_at, deleted = 0
                WHERE excluded.updated_at >= contacts.updated_at
                """,
                (
                    (c["id"], json.dumps(c, ensure_ascii=False, separators=(",", ":")), c["updatedAt"])
                    for c in contacts
                ),
            )
            DB.executemany(
                """
                INSERT INTO contacts(id, payload, updated_at, deleted) VALUES (?, '{}', ?, 1)
                ON CONFLICT(id) DO UPDATE SET
                    payload = '{}', updated_at = excluded.updated_at, deleted = 1
                WHERE excluded.updated_at >= contacts.updated_at
                """,
                ((t["id"], t["updatedAt"]) for t in deleted),
            )
            DB.executemany(
                "INSERT OR IGNORE INTO categories(name, updated_at) VALUES (?, ?)",
                ((name, now_ms()) for name in categories),
            )
            DB.commit()
        except Exception:
            DB.rollback()
            raise

    return read_state()


# --- HTTP ------------------------------------------------------------------

class AppHandler(BaseHTTPRequestHandler):
    server_version = "Rapport/2.0"
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        path = unquote(urlparse(self.path).path)
        if path == "/api/health":
            with DB_LOCK:
                DB.execute("SELECT 1").fetchone()
            self.send_json({"ok": True, "service": "rapport"})
        elif not self.is_authorized():
            self.send_unauthorized()
        elif path == "/api/state":
            self.send_json(read_state())
        else:
            self.send_static(path)

    def do_POST(self):
        path = unquote(urlparse(self.path).path)
        if not self.is_authorized():
            self.send_unauthorized()
            return
        if not self.is_same_origin_json():
            # Schutz vor CSRF: Eine fremde Webseite könnte sonst per Formular oder text/plain-Anfrage
            # Daten schicken – z. B. {"clearAll": true}. JSON erzwingt beim Browser eine Vorabprüfung
            # (Preflight), die dieser Server nie erlaubt; der Origin-Header muss zur eigenen Adresse passen.
            self.send_json({"ok": False, "error": "Nur JSON-Anfragen von Rapport selbst sind erlaubt"}, HTTPStatus.FORBIDDEN)
            return
        if path != "/api/sync":
            self.send_json({"ok": False, "error": "Nicht gefunden"}, HTTPStatus.NOT_FOUND)
            return

        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if not 0 < length <= MAX_BODY_SIZE:
            self.send_json(
                {"ok": False, "error": "Anfrage ist leer oder zu groß"},
                HTTPStatus.REQUEST_ENTITY_TOO_LARGE,
            )
            return

        try:
            result = synchronize(json.loads(self.rfile.read(length)))
        except json.JSONDecodeError:
            self.send_json({"ok": False, "error": "Ungültiges JSON"}, HTTPStatus.BAD_REQUEST)
        except ValueError as error:
            self.send_json({"ok": False, "error": str(error)}, HTTPStatus.BAD_REQUEST)
        except Exception as error:  # noqa: BLE001 – Fehler loggen, Client generisch informieren
            print(f"sync error: {error}", flush=True)
            self.send_json(
                {"ok": False, "error": "Interner Serverfehler"}, HTTPStatus.INTERNAL_SERVER_ERROR
            )
        else:
            self.send_json(result)

    def is_same_origin_json(self):
        content_type = (self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
        if content_type != "application/json":
            return False
        origin = self.headers.get("Origin")
        if not origin or origin == "null":
            return origin is None  # "null" kommt z. B. aus Sandbox-iframes
        host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
        return urlparse(origin).netloc == host

    # Basic Auth ist optional: ohne APP_USERNAME ist alles frei zugänglich.
    def is_authorized(self):
        if not AUTH_USERNAME:
            return True
        header = self.headers.get("Authorization", "")
        if not header.startswith("Basic "):
            return False
        try:
            username, password = base64.b64decode(header[6:], validate=True).decode().split(":", 1)
        except (ValueError, UnicodeDecodeError):
            return False
        return hmac.compare_digest(username, AUTH_USERNAME) & hmac.compare_digest(
            password, AUTH_PASSWORD
        )

    def send_unauthorized(self):
        self.send_json(
            {"ok": False, "error": "Anmeldung erforderlich"},
            HTTPStatus.UNAUTHORIZED,
            {"WWW-Authenticate": 'Basic realm="Rapport", charset="UTF-8"'},
        )

    def send_static(self, path):
        name = "index.html" if path in ("/", "/index.html") else path.lstrip("/")
        if name not in STATIC_FILES:
            # Pfade ohne Dateiendung (z. B. /kontakte) landen in der App, alles andere ist 404.
            if "." in Path(name).name:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            name = "index.html"

        content = (APP_ROOT / name).read_bytes()
        content_type = mimetypes.guess_type(name)[0] or "application/octet-stream"
        if not content_type.startswith("image/"):
            content_type += "; charset=utf-8"
        headers = {
            "Content-Type": content_type,
            "Cache-Control": "no-cache" if name in NO_CACHE else "public, max-age=3600",
        }
        self.send_body(HTTPStatus.OK, content, headers)

    def send_json(self, payload, status=HTTPStatus.OK, extra_headers=None):
        content = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
        headers = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store"}
        self.send_body(status, content, headers | (extra_headers or {}))

    def send_body(self, status, content, headers):
        self.send_response(status)
        for key, value in (headers | SECURITY_HEADERS).items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, message, *args):
        print(f"{self.address_string()} - {message % args}", flush=True)


def run():
    initialize_database()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), AppHandler)
    print(f"Rapport läuft auf Port {PORT} · SQLite: {DATABASE_PATH}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        with DB_LOCK:
            DB.close()


if __name__ == "__main__":
    run()
