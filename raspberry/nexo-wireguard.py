#!/usr/bin/env python3
"""Small WireGuard control API for a single, explicitly selected interface."""
import argparse
import hmac
import ipaddress
import json
import os
import re
import ssl
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

MAX_BODY = 2048
PUBLIC_KEY = re.compile(r"[A-Za-z0-9+/]{43}=")


class ApiError(Exception):
    def __init__(self, code, message):
        self.code = code
        self.message = message


class WireGuard:
    def __init__(self, interface, wg_binary, state_file):
        self.interface = interface
        self.wg_binary = wg_binary
        self.state_file = state_file
        self.lock = threading.Lock()

    def wg(self, *args):
        try:
            return subprocess.run(
                [self.wg_binary, *args], check=True, capture_output=True, text=True, timeout=5
            ).stdout
        except (OSError, subprocess.SubprocessError):
            raise ApiError(503, "WireGuard no está disponible. Comprueba la interfaz y los permisos.") from None

    def read_state(self):
        try:
            state = json.loads(self.state_file.read_text(encoding="utf-8"))
            if not isinstance(state, dict):
                raise ValueError()
            for key, networks in state.items():
                if not PUBLIC_KEY.fullmatch(key) or not isinstance(networks, list) or not networks:
                    raise ValueError()
                for index, network in enumerate(networks):
                    if not isinstance(network, str):
                        raise ValueError()
                    networks[index] = str(ipaddress.ip_network(network))
            return state
        except FileNotFoundError:
            return {}
        except (OSError, ValueError):
            raise ApiError(503, "No se pudo leer el estado de los clientes pausados.") from None

    def write_state(self, state):
        self.state_file.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", dir=self.state_file.parent, delete=False, encoding="utf-8"
        ) as file:
            try:
                json.dump(state, file)
                file.flush()
                os.fsync(file.fileno())
                os.replace(file.name, self.state_file)
            finally:
                Path(file.name).unlink(missing_ok=True)

    def peer_table(self, field):
        return {
            parts[0]: parts[1:]
            for line in self.wg("show", self.interface, field).splitlines()
            if (parts := line.split())
        }

    def allowed_networks(self):
        return {
            key: [str(ipaddress.ip_network(part.rstrip(","), strict=False))
                  for part in parts if part != "(none)"]
            for key, parts in self.peer_table("allowed-ips").items()
        }

    def status(self):
        with self.lock:
            networks = self.allowed_networks()
            handshakes = self.peer_table("latest-handshakes")
            transfers = self.peer_table("transfer")
            endpoints = self.peer_table("endpoints")
            keepalives = self.peer_table("persistent-keepalive")
            saved = self.read_state()
            return {
                "interface": self.interface,
                "peers": [
                    {
                        "publicKey": key,
                        "allowedIps": ips or saved.get(key, []),
                        "paused": not ips and key in saved,
                        "lastHandshake": int(handshakes.get(key, ["0"])[0]),
                        "receivedBytes": int(transfers.get(key, ["0", "0"])[0]),
                        "sentBytes": int(transfers.get(key, ["0", "0"])[1]),
                        "endpoint": next((value for value in endpoints.get(key, [])
                                          if value != "(none)"), None),
                        "keepaliveSeconds": next((int(value) for value in keepalives.get(key, [])
                                                  if value.isdecimal()), 0),
                    }
                    for key, ips in networks.items()
                ],
            }

    def change(self, key, pause):
        if not isinstance(key, str) or not PUBLIC_KEY.fullmatch(key):
            raise ApiError(400, "Clave pública incorrecta.")
        with self.lock:
            networks = self.allowed_networks()
            if key not in networks:
                raise ApiError(404, "El cliente ya no está en esta interfaz.")
            saved = self.read_state()
            current = networks[key]
            if pause:
                if not current:
                    if key in saved:
                        return
                    raise ApiError(409, "El cliente no tiene redes que pausar.")
                saved[key] = current
                self.write_state(saved)
                self.wg("set", self.interface, "peer", key, "allowed-ips", "")
                return
            if not current:
                previous = saved.get(key)
                if not previous:
                    raise ApiError(409, "No hay redes guardadas para restaurar.")
                taken = {ip for peer, ips in networks.items() if peer != key for ip in ips}
                if taken.intersection(previous):
                    raise ApiError(409, "Otra clave tiene una de las redes que se iban a restaurar.")
                self.wg("set", self.interface, "peer", key, "allowed-ips", ",".join(previous))
            if key in saved:
                del saved[key]
                self.write_state(saved)


class Handler(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(8)
        super().setup()

    def log_message(self, _format, *_args):
        # No access log with user-supplied request data or authorization headers.
        pass

    def send_json(self, code, data):
        body = json.dumps(data).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def dispatch(self):
        try:
            expected = ("Bearer " + self.server.token).encode("utf-8")
            supplied = self.headers.get("Authorization", "").encode("utf-8")
            if not hmac.compare_digest(supplied, expected):
                raise ApiError(401, "Token incorrecto.")
            if self.command == "GET" and self.path == "/v1/wireguard":
                self.send_json(200, self.server.wireguard.status())
                return
            if self.command == "POST" and self.path in ("/v1/wireguard/pause", "/v1/wireguard/resume"):
                try:
                    size = int(self.headers.get("Content-Length", "0"))
                    if not 0 < size <= MAX_BODY:
                        raise ValueError()
                    data = json.loads(self.rfile.read(size))
                    key = data["publicKey"]
                except (ValueError, TypeError, KeyError):
                    raise ApiError(400, "Solicitud incorrecta.") from None
                self.server.wireguard.change(key, self.path.endswith("/pause"))
                self.send_json(200, {"ok": True})
                return
            raise ApiError(404, "Ruta no disponible.")
        except ApiError as error:
            self.send_json(error.code, {"error": error.message})
        except (OSError, ValueError, TypeError, KeyError):
            self.send_json(503, {"error": "No se pudo completar la operación de WireGuard."})

    do_GET = dispatch
    do_POST = dispatch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--interface", default="wg0")
    parser.add_argument("--listen", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4877)
    parser.add_argument("--wg", default="/usr/bin/wg")
    parser.add_argument("--token-file", type=Path, required=True)
    parser.add_argument("--state-file", type=Path, default=Path("/var/lib/nexo-wireguard/paused.json"))
    parser.add_argument("--cert", type=Path)
    parser.add_argument("--key", type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,15}", args.interface) or args.interface.startswith("-") or args.interface == "all":
        parser.error("Selecciona una interfaz concreta, por ejemplo wg0.")
    if bool(args.cert) != bool(args.key) or (args.listen != "127.0.0.1" and not args.cert):
        parser.error("Para escuchar fuera del loopback configura --cert y --key.")
    token = args.token_file.read_text(encoding="utf-8").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", token):
        parser.error("Usa un token aleatorio de 32 a 128 caracteres.")
    instance = ThreadingHTTPServer((args.listen, args.port), Handler)
    instance.token = token
    instance.wireguard = WireGuard(args.interface, args.wg, args.state_file)
    if args.cert:
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.minimum_version = ssl.TLSVersion.TLSv1_2
        tls.load_cert_chain(args.cert, args.key)
        instance.socket = tls.wrap_socket(instance.socket, server_side=True)
    instance.serve_forever()


if __name__ == "__main__":
    main()
