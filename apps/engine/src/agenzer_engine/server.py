"""Private authenticated Unix-socket server and Engine process lifecycle.

This module binds the local transport to EngineService. Request validation and
predictor behavior remain in their own modules; socket files and state records
are limited to the private runtime directory.
"""
from __future__ import annotations

import argparse
import hmac
import json
import os
import socket
import socketserver
import stat
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from typing import Any

from .predictors.mock import DeterministicMockPredictor
from .predictors.scopeoracle import ScopeOraclePredictor
from .service import EngineService, utc_now
from .schemas import MAX_REQUEST_BYTES


# --- Bounded Unix transport and request-rate state ---
class BoundedUnixHTTPServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True
    block_on_close = True
    request_queue_size = 32

    def __init__(self, socket_path: str, handler: type[BaseHTTPRequestHandler], *, max_workers: int = 8) -> None:
        self._workers = threading.BoundedSemaphore(max(1, min(max_workers, 32)))
        super().__init__(socket_path, handler, bind_and_activate=False)
        self.server_bind()
        os.chmod(socket_path, 0o600)
        self._socket_identity = os.lstat(socket_path)
        self.server_activate()

    def process_request(self, request: socket.socket, client_address: Any) -> None:
        if not self._workers.acquire(blocking=False):
            try:
                request.sendall(b"HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._workers.release()
            raise

    def process_request_thread(self, request: socket.socket, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._workers.release()

    def server_close(self) -> None:
        try:
            super().server_close()
        finally:
            try:
                current = os.lstat(self.server_address)
                identity = getattr(self, "_socket_identity", None)
                if identity and stat.S_ISSOCK(current.st_mode) and current.st_ino == identity.st_ino and current.st_uid == os.getuid():
                    os.unlink(self.server_address)
            except FileNotFoundError:
                pass


class TokenBucket:
    def __init__(self, capacity: int = 300, period_seconds: float = 60.0) -> None:
        self.capacity = capacity
        self.period = period_seconds
        self.tokens = float(capacity)
        self.updated = time.monotonic()
        self.lock = threading.Lock()

    def take(self) -> bool:
        with self.lock:
            now = time.monotonic()
            self.tokens = min(self.capacity, self.tokens + (now - self.updated) * self.capacity / self.period)
            self.updated = now
            if self.tokens < 1:
                return False
            self.tokens -= 1
            return True


# --- Private runtime configuration and atomic state files ---
def _write_json(path: Path, value: dict[str, Any]) -> None:
    parent = path.parent
    info = os.lstat(parent)
    if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RuntimeError("Engine runtime directory must be an owned 0700 directory")
    fd, temp_name = tempfile.mkstemp(prefix=".engine-state-", dir=parent)
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, ensure_ascii=False, allow_nan=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temp_name, path)
    finally:
        try:
            os.unlink(temp_name)
        except FileNotFoundError:
            pass


def _load_config(path: Path) -> dict[str, Any]:
    info = os.lstat(path)
    if not stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) & 0o077:
        raise RuntimeError("Engine runtime config must be an owned 0600 regular file")
    if info.st_size > 8192:
        raise RuntimeError("Engine runtime config exceeds its size limit")
    value = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(value, dict):
        raise RuntimeError("Engine runtime config must be an object")
    socket_path = value.get("socket_path")
    state_path = value.get("state_path")
    token = value.get("token")
    if not isinstance(socket_path, str) or not isinstance(state_path, str) or not isinstance(token, str) or len(token) != 64:
        raise RuntimeError("Engine runtime config fields are invalid")
    if Path(socket_path).parent != path.parent or Path(state_path).parent != path.parent:
        raise RuntimeError("Engine runtime paths must remain in the private runtime directory")
    if len(os.fsencode(socket_path)) > 90:
        raise RuntimeError("Engine Unix socket path is too long")
    predictor_type = value.get("predictor_type")
    if predictor_type not in {"mock", "scopeoracle"}:
        raise RuntimeError("predictor_type must be explicitly set to mock or scopeoracle")
    if predictor_type == "scopeoracle":
        root = value.get("scopeoracle_root")
        timeout = value.get("scopeoracle_timeout_ms", 30_000)
        if not isinstance(root, str) or not Path(root).is_absolute():
            raise RuntimeError("ScopeOracle root must be an absolute path")
        if isinstance(timeout, bool) or not isinstance(timeout, int) or not 100 <= timeout <= 30_000:
            raise RuntimeError("ScopeOracle timeout must be between 100 and 30000 ms")
        model_id = value.get("scopeoracle_model_id", "legacy")
        if not isinstance(model_id, str) or not __import__("re").fullmatch(r"[a-z][a-z0-9._-]{0,63}", model_id):
            raise RuntimeError("ScopeOracle model ID is invalid")
        if model_id == "legacy":
            if any(key in value for key in ("scopeoracle_checkpoint_path", "scopeoracle_checkpoint_sha256")):
                raise RuntimeError("Legacy ScopeOracle selection cannot override its checkpoint")
        else:
            checkpoint = value.get("scopeoracle_checkpoint_path")
            digest = value.get("scopeoracle_checkpoint_sha256")
            if not isinstance(checkpoint, str) or not Path(checkpoint).is_absolute() or not isinstance(digest, str) or not __import__("re").fullmatch(r"[0-9a-f]{64}", digest):
                raise RuntimeError("Candidate ScopeOracle checkpoint selection is invalid")
    return value


# --- Authenticated HTTP contract ---
def make_handler(service: EngineService, config: dict[str, Any], limiter: TokenBucket) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "AgenZerEngine/0.1"
        sys_version = ""

        def setup(self) -> None:
            super().setup()
            self.connection.settimeout(3.0)

        def log_message(self, _format: str, *_args: Any) -> None:
            # Never log request bodies, event content, tokens, or URL parameters.
            return

        def _authorized(self) -> bool:
            if self.headers.get("Origin") or self.headers.get("Transfer-Encoding"):
                self._send(403, {"error": "forbidden"})
                return False
            authorization = self.headers.get("Authorization", "")
            prefix = "Bearer "
            supplied = authorization[len(prefix):] if authorization.startswith(prefix) else ""
            if not supplied or not hmac.compare_digest(supplied.encode("utf-8"), config["token"].encode("utf-8")):
                self._send(401, {"error": "unauthorized"})
                return False
            return True

        def _send(self, status: int, body: dict[str, Any]) -> None:
            try:
                raw = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            except (TypeError, ValueError):
                status = 500
                raw = b'{"error":"internal_error"}'
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(raw)
            self.close_connection = True

        def _body(self) -> Any:
            length_text = self.headers.get("Content-Length")
            if not length_text or not length_text.isdigit():
                self._send(411, {"error": "content_length_required"})
                return None
            length = int(length_text)
            if length > MAX_REQUEST_BYTES:
                self._send(413, {"error": "request_too_large"})
                return None
            if self.headers.get_content_type() != "application/json":
                self._send(415, {"error": "application_json_required"})
                return None
            try:
                raw = self.rfile.read(length)
                if len(raw) != length:
                    raise ValueError("incomplete body")
                return json.loads(raw.decode("utf-8"), parse_constant=lambda _: (_ for _ in ()).throw(ValueError("non-finite JSON")))
            except (UnicodeDecodeError, json.JSONDecodeError, ValueError):
                self._send(400, {"error": "invalid_json"})
                return None

        def do_GET(self) -> None:
            if not self._authorized():
                return
            if self.path == "/v1/health":
                self._send(200, service.health())
            elif self.path == "/v1/capabilities":
                self._send(200, service.capabilities())
            elif self.path == "/v1/models":
                self._send(200, service.models())
            else:
                self._send(404, {"error": "not_found"})

        def do_POST(self) -> None:
            if not self._authorized():
                return
            if self.path == "/v1/shutdown":
                self._send(202, {"status": "STOPPING"})
                threading.Thread(target=self.server.shutdown, daemon=True).start()
                return
            if self.path != "/v1/predict":
                self._send(404, {"error": "not_found"})
                return
            if not limiter.take():
                self._send(429, {"error": "rate_limited"})
                return
            payload = self._body()
            if payload is None:
                return
            status, result = service.predict(payload)
            self._send(status, result)

        def do_PUT(self) -> None: self._send(405, {"error": "method_not_allowed"})
        def do_DELETE(self) -> None: self._send(405, {"error": "method_not_allowed"})
        def do_PATCH(self) -> None: self._send(405, {"error": "method_not_allowed"})

    return Handler


# --- Predictor selection and Engine process lifecycle ---
def run(runtime_file: str) -> int:
    config_path = Path(runtime_file).absolute()
    config = _load_config(config_path)
    state_path = Path(config["state_path"]).absolute()
    socket_path = config["socket_path"]
    if os.path.lexists(socket_path):
        raise RuntimeError("Engine socket path already exists; refusing to replace it")
    if config["predictor_type"] == "scopeoracle":
        predictor = ScopeOraclePredictor(
            config["scopeoracle_root"],
            inference_timeout_ms=config.get("scopeoracle_timeout_ms", 30_000),
            queue_capacity=config.get("scopeoracle_queue_capacity", 2),
        )
    else:
        predictor = DeterministicMockPredictor()
    service = EngineService(predictor, predictor_config={
        "scopeoracle_model_id": config.get("scopeoracle_model_id", "legacy"),
        "scopeoracle_checkpoint_path": config.get("scopeoracle_checkpoint_path"),
        "scopeoracle_checkpoint_sha256": config.get("scopeoracle_checkpoint_sha256"),
    })
    server = BoundedUnixHTTPServer(socket_path, make_handler(service, config, TokenBucket()))
    _write_json(state_path, {
        "schema_version": "0.1.0",
        "status": service.status,
        "pid": os.getpid(),
        "predictor": predictor.capabilities(),
        "socket_path": socket_path,
        "started_at": utc_now(),
        "simulation": predictor.health().get("simulation") is True,
        "model_loaded": predictor.health().get("model_loaded") is True,
        "last_error": service.health().get("last_error"),
    })
    try:
        server.serve_forever(poll_interval=0.2)
    finally:
        service.close()
        try:
            _write_json(state_path, {
                "schema_version": "0.1.0",
                "status": "STOPPED",
                "pid": os.getpid(),
                "predictor": predictor.capabilities(),
                "socket_path": socket_path,
                "stopped_at": utc_now(),
                "simulation": predictor.health().get("simulation") is True,
                "model_loaded": predictor.health().get("model_loaded") is True,
            })
        finally:
            server.server_close()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(prog="agenzer-engine", add_help=True)
    parser.add_argument("--runtime-file", required=True)
    args = parser.parse_args()
    try:
        return run(args.runtime_file)
    except Exception as error:
        print(f"agenzer-engine: {error.__class__.__name__}: {str(error)[:200]}", flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
