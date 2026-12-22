"""Tests für Sync-Logik und HTTP-Schicht. Start: python -m unittest discover -s tests"""

import base64
import importlib.util
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path


def load_server(**env):
    os.environ.update(env)
    spec = importlib.util.spec_from_file_location(
        f"server_{id(env)}", Path(__file__).resolve().parents[1] / "server.py"
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    module.initialize_database()
    return module


def contact(contact_id, name, updated_at):
    return {"id": contact_id, "name": name, "children": [], "createdAt": 1000, "updatedAt": updated_at}


def sync(server, contacts=(), deleted=(), categories=(), clear_all=False):
    return server.synchronize(
        {
            "contacts": list(contacts),
            "deletedContacts": list(deleted),
            "categories": list(categories),
            "clearAll": clear_all,
        }
    )


class SyncTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.server = load_server(
            DATABASE_PATH=str(Path(cls.temp_dir.name) / "sync.sqlite"), APP_USERNAME="", APP_PASSWORD=""
        )

    @classmethod
    def tearDownClass(cls):
        cls.server.DB.close()
        cls.temp_dir.cleanup()

    def setUp(self):
        sync(self.server, categories=self.server.DEFAULT_CATEGORIES, clear_all=True)

    def test_contact_round_trip(self):
        state = sync(self.server, [contact("c1", "Ada Beispiel", 1000)], categories=["Nachbarn"])
        self.assertEqual(state["contacts"][0]["name"], "Ada Beispiel")
        self.assertIn("Nachbarn", state["categories"])

    def test_older_update_does_not_overwrite_newer(self):
        sync(self.server, [contact("c1", "Neu", 2000)])
        state = sync(self.server, [contact("c1", "Alt", 1500)])
        self.assertEqual(state["contacts"][0]["name"], "Neu")

    def test_newer_tombstone_wins(self):
        sync(self.server, [contact("c1", "Ada", 1000)])
        state = sync(self.server, deleted=[{"id": "c1", "updatedAt": 2000}])
        self.assertEqual(state["contacts"], [])
        state = sync(self.server, [contact("c1", "Veraltete Kopie", 1500)])
        self.assertEqual(state["contacts"], [])

    def test_invalid_payload_is_rejected(self):
        with self.assertRaises(ValueError):
            self.server.synchronize({"contacts": "kaputt"})


class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp_dir = tempfile.TemporaryDirectory()
        cls.server = load_server(
            DATABASE_PATH=str(Path(cls.temp_dir.name) / "http.sqlite"),
            APP_USERNAME="tobi",
            APP_PASSWORD="geheim",
        )
        cls.httpd = cls.server.ThreadingHTTPServer(("127.0.0.1", 0), cls.server.AppHandler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_port}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.server.DB.close()
        cls.temp_dir.cleanup()
        os.environ.update(APP_USERNAME="", APP_PASSWORD="")

    def request(self, path, auth=True, data=None):
        req = urllib.request.Request(self.base + path, data=data)
        if auth:
            req.add_header("Authorization", "Basic " + base64.b64encode(b"tobi:geheim").decode())
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req) as response:
                return response.status, response.headers, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.headers, error.read()

    def test_health_is_public(self):
        status, _, body = self.request("/api/health", auth=False)
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["ok"])

    def test_auth_required(self):
        status, headers, _ = self.request("/", auth=False)
        self.assertEqual(status, 401)
        self.assertIn("Basic", headers["WWW-Authenticate"])

    def test_static_whitelist(self):
        self.assertEqual(self.request("/")[0], 200)
        self.assertEqual(self.request("/kontakte")[0], 200)  # SPA-Fallback
        self.assertEqual(self.request("/server.py")[0], 404)
        self.assertEqual(self.request("/../server.py")[0], 404)

    def test_sync_endpoint(self):
        payload = json.dumps({"contacts": [contact("h1", "Http", 5)], "deletedContacts": [], "categories": []})
        status, _, body = self.request("/api/sync", data=payload.encode())
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["contacts"][0]["name"], "Http")


if __name__ == "__main__":
    unittest.main()
