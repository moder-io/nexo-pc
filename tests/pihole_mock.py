"""Servidor local de prueba para las operaciones usadas de la API de Pi-hole v6."""

import argparse
import json
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4


class PiHoleMock(BaseHTTPRequestHandler):
    enabled = True
    timer = None
    rules = {}
    sessions = set()

    def log_message(self, *_):
        pass

    def reply(self, status, data=None):
        body = json.dumps(data).encode() if data is not None else b""
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def json_body(self):
        return json.loads(self.rfile.read(int(self.headers["Content-Length"])))

    def authenticated(self):
        return self.headers.get("X-FTL-SID") in self.sessions

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/api/auth":
            self.reply(401, {"session": {"valid": False, "sid": None}})
        elif not self.authenticated():
            self.reply(401)
        elif url.path == "/api/stats/summary":
            self.reply(200, {
                "queries": {"total": 1250, "blocked": 250},
                "gravity": {"domains_being_blocked": 42000},
            })
        elif url.path == "/api/dns/blocking":
            self.reply(200, self.blocking())
        elif url.path == "/api/domains/exact":
            self.reply(200, {"domains": list(self.rules.values())})
        elif url.path == "/api/stats/top_clients" and parse_qs(url.query).get("count") == ["10"]:
            self.reply(200, {"clients": [{"ip": "192.0.2.4", "name": "equipo.local", "count": 9}]})
        elif url.path == "/api/stats/top_domains" and parse_qs(url.query).get("count") == ["10"]:
            value = "bloqueado" if parse_qs(url.query).get("blocked") == ["true"] else "permitido"
            self.reply(200, {"domains": [{"domain": value + ".test", "count": 11}]})
        else:
            self.reply(404)

    @classmethod
    def blocking(cls):
        return {"blocking": "enabled" if cls.enabled else "disabled", "timer": cls.timer}

    def do_POST(self):
        if self.path == "/api/auth":
            if self.json_body().get("password") != "clave-simulada":
                self.reply(401, {"session": {"valid": False, "sid": None}})
            else:
                sid = uuid4().hex
                self.sessions.add(sid)
                self.reply(200, {"session": {"valid": True, "sid": sid}})
        elif not self.authenticated():
            self.reply(401)
        elif self.path == "/api/dns/blocking":
            body = self.json_body()
            type(self).enabled = body["blocking"]
            type(self).timer = body["timer"]
            self.reply(200, self.blocking())
        elif self.path in {"/api/domains/allow/exact", "/api/domains/deny/exact"}:
            body = self.json_body()
            rule_type = self.path.split("/")[-2]
            key = (rule_type, body["domain"])
            if key in self.rules:
                self.reply(200, {"processed": {"success": [], "errors": [{"item": key[1]}]}})
            else:
                self.rules[key] = {"domain": body["domain"], "type": rule_type, "kind": "exact",
                                   "enabled": body["enabled"]}
                self.reply(201, {"processed": {"success": [{"item": key[1]}], "errors": []}})
        else:
            self.reply(404)

    def do_DELETE(self):
        if not self.authenticated():
            self.reply(401)
        elif self.path == "/api/auth":
            self.sessions.remove(self.headers["X-FTL-SID"])
            self.reply(204)
        elif self.path.startswith("/api/domains/"):
            _, _, _, kind, match, domain = self.path.split("/")
            if match == "exact" and self.rules.pop((kind, domain), None):
                self.reply(204)
            else:
                self.reply(404)
        else:
            self.reply(404)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=19080)
    args = parser.parse_args()
    with HTTPServer(("127.0.0.1", args.port), PiHoleMock) as server:
        server.serve_forever()
