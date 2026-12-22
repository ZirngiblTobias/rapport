"""Randfälle und gezielte Fehlersuche. Start: python -m unittest discover -s tests"""

import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

from test_server import contact, load_server, sync


class EdgeSyncTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.server = load_server(DATABASE_PATH=str(Path(cls.temp_dir.name) / "edge.sqlite"), APP_USERNAME="", APP_PASSWORD="")

    @classmethod
    def tearDownClass(cls):
        cls.server.DB.close()
        cls.temp_dir.cleanup()

    def setUp(self):
        sync(self.server, clear_all=True)

    def test_future_timestamp_is_capped(self):
        # Ein Gerät mit Uhr im Jahr 2099 darf spätere Änderungen nicht für immer blockieren
        sync(self.server, [contact("z1", "Zukunft", 4_102_444_800_000)])
        stored = sync(self.server)["contacts"][0]["updatedAt"]
        self.assertLessEqual(stored, self.server.now_ms() + self.server.MAX_CLOCK_SKEW_MS)
        later = self.server.now_ms() + self.server.MAX_CLOCK_SKEW_MS
        state = sync(self.server, [contact("z1", "Korrigiert", later)])
        self.assertEqual(state["contacts"][0]["name"], "Korrigiert")

    def test_tombstone_and_resurrection(self):
        sync(self.server, [contact("t1", "Alt", 100)])
        sync(self.server, deleted=[{"id": "t1", "updatedAt": 200}])
        # älteres Update holt den gelöschten Kontakt nicht zurück
        state = sync(self.server, [contact("t1", "Zombie", 150)])
        self.assertEqual(state["contacts"], [])
        # ein neueres schon (bewusst wiederhergestellt)
        state = sync(self.server, [contact("t1", "Zurück", 300)])
        self.assertEqual(state["contacts"][0]["name"], "Zurück")

    def test_garbage_is_filtered_not_crashing(self):
        state = self.server.synchronize({
            "contacts": [None, 5, "x", {"id": ""}, {"id": "x" * 200}, {"id": "ok", "name": "Okay", "children": "kein Array", "updatedAt": "abc"}],
            "deletedContacts": [{"id": None}, "quatsch"],
            "categories": ["  Nachbarn  ", "", None, "y" * 500],
        })
        self.assertEqual([c["id"] for c in state["contacts"]], ["ok"])
        self.assertEqual(state["contacts"][0]["children"], [])
        self.assertIn("Nachbarn", state["categories"])
        self.assertTrue(all(len(c) <= 120 for c in state["categories"]))
        with self.assertRaises(ValueError):
            self.server.synchronize({"contacts": {"kein": "array"}})
        with self.assertRaises(ValueError):
            self.server.synchronize([])
        with self.assertRaises(ValueError):
            self.server.synchronize({"contacts": [{}] * 10_001})

    def test_unicode_and_html_are_stored_verbatim(self):
        evil = '<img src=x onerror="alert(1)"> Ünïcødé 🚀'
        state = sync(self.server, [dict(contact("u1", evil, 10), privateNotes=evil)])
        self.assertEqual(state["contacts"][0]["name"], evil)  # Escaping macht die Oberfläche

    def test_huge_timestamp_does_not_crash(self):
        state = sync(self.server, [contact("h1", "Riesig", 10**40)])
        self.assertEqual(state["contacts"][0]["name"], "Riesig")


class EdgeHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.server = load_server(DATABASE_PATH=str(Path(cls.temp_dir.name) / "edgehttp.sqlite"), APP_USERNAME="", APP_PASSWORD="")
        cls.httpd = cls.server.ThreadingHTTPServer(("127.0.0.1", 0), cls.server.AppHandler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_port}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.server.DB.close()
        cls.temp_dir.cleanup()

    def post(self, path, body, headers=None):
        req = urllib.request.Request(self.base + path, data=body, method="POST")
        for key, value in (headers or {}).items():
            req.add_header(key, value)
        try:
            with urllib.request.urlopen(req) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def test_csrf_text_plain_is_rejected(self):
        # Eine fremde Webseite kann ohne Vorabprüfung text/plain senden – das darf nichts löschen
        self.server.synchronize({"contacts": [contact("keep", "Bleibt", 10)]})
        body = json.dumps({"contacts": [], "deletedContacts": [], "categories": [], "clearAll": True}).encode()
        status, _ = self.post("/api/sync", body, {"Content-Type": "text/plain"})
        self.assertEqual(status, 403)
        status, _ = self.post("/api/sync", body, {"Content-Type": "application/x-www-form-urlencoded"})
        self.assertEqual(status, 403)
        self.assertEqual(len(self.server.read_state()["contacts"]), 1)

    def test_cross_origin_json_is_rejected(self):
        body = json.dumps({"contacts": [], "deletedContacts": [], "categories": []}).encode()
        status, _ = self.post("/api/sync", body, {"Content-Type": "application/json", "Origin": "https://boese.example"})
        self.assertEqual(status, 403)
        host = self.base.split("//")[1]
        status, _ = self.post("/api/sync", body, {"Content-Type": "application/json", "Origin": f"http://{host}"})
        self.assertEqual(status, 200)
        status, _ = self.post("/api/sync", body, {"Content-Type": "application/json; charset=utf-8"})
        self.assertEqual(status, 200)

    def test_bad_requests(self):
        json_header = {"Content-Type": "application/json"}
        self.assertEqual(self.post("/api/sync", b"{kaputt", json_header)[0], 400)
        self.assertEqual(self.post("/api/sync", b"[]", json_header)[0], 400)
        self.assertEqual(self.post("/api/unbekannt", b"{}", json_header)[0], 404)
        # Zu große Anfrage: Server antwortet mit 413, ohne den Körper überhaupt zu lesen
        import http.client
        conn = http.client.HTTPConnection(self.base.split("//")[1])
        conn.putrequest("POST", "/api/sync")
        conn.putheader("Content-Type", "application/json")
        conn.putheader("Content-Length", str(50 * 1024 * 1024))
        conn.endheaders()
        self.assertEqual(conn.getresponse().status, 413)
        conn.close()

    def test_security_headers_and_static(self):
        with urllib.request.urlopen(self.base + "/") as response:
            self.assertIn("default-src 'self'", response.headers["Content-Security-Policy"])
            self.assertEqual(response.headers["X-Frame-Options"], "DENY")
        for path in ("/%2e%2e/server.py", "/icons/../server.py", "/tests/test_server.py", "/.env"):
            try:
                with urllib.request.urlopen(self.base + path) as response:
                    status = response.status
                    body = response.read()
            except urllib.error.HTTPError as error:
                status, body = error.code, b""
            self.assertTrue(status == 404 or b"<!doctype html>" in body.lower(), path)


if __name__ == "__main__":
    unittest.main()
