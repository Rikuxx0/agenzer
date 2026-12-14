"""Local adapter to the existing ScopeOracle inference runtime and artifacts."""
from __future__ import annotations

import json
import hashlib
import re
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

RUNTIME_TOOLS = Path(__file__).resolve().parents[3] / "tools"
if str(RUNTIME_TOOLS) not in sys.path:
    sys.path.insert(0, str(RUNTIME_TOOLS))

from scopeoracle_runtime import (
    InputUnavailable,
    MAX_LIVE_PREFIX_BYTES,
    SESSION_ID,
    infer_events,
    load_runtime_components,
    validate_context_value,
)


# --- ScopeOracle artifact lifecycle and inference adapter ---
class ScopeOraclePredictor:
    """Persistent, local wrapper around the assessed ScopeOracle Observer."""

    name = "ScopeOracle"
    version = "fold1-proposed_v2"

    def __init__(self, root: str | Path, *, inference_timeout_ms: int = 30_000, queue_capacity: int = 2) -> None:
        self.root = Path(root).expanduser().resolve()
        self.inference_timeout_ms = max(100, min(int(inference_timeout_ms), 30_000))
        self.queue_capacity = max(1, min(int(queue_capacity), 8))
        self.initialized = False
        self.model_load_seconds: float | None = None
        self.last_error: str | None = None
        self._inference_lock = threading.Lock()
        self.model_id = "legacy"
        self.checkpoint_path: str | None = None
        self.checkpoint_sha256: str | None = None

    def initialize(self, config: dict[str, Any]) -> None:
        if config.get("type") != "scopeoracle":
            raise ValueError("ScopeOracle predictor must be explicitly selected")
        self.model_id = config.get("scopeoracle_model_id", "legacy")
        self.checkpoint_path = config.get("scopeoracle_checkpoint_path")
        self.checkpoint_sha256 = config.get("scopeoracle_checkpoint_sha256")
        self.version = "fold1-proposed_v2" if self.model_id == "legacy" else f"factory-{self.model_id}"
        started = time.perf_counter()
        try:
            loaded = load_runtime_components(
                self.root, model_id=self.model_id,
                checkpoint_path=self.checkpoint_path,
                checkpoint_sha256=self.checkpoint_sha256,
            )
            self.model_load_seconds = time.perf_counter() - started
            self.initialized = True
            self.last_error = None
            self._components = loaded
        except Exception as error:
            self.initialized = False
            self.last_error = error.__class__.__name__
            raise

    def capabilities(self) -> dict[str, Any]:
        loaded = getattr(self, "_components", None)
        identity = None
        if loaded:
            config = loaded["config"]
            identity = {"model_id": config.model_id, "model_revision": config.model_revision, "checkpoint": loaded["checkpoint_name"], "factory_model_id": self.model_id}
        return {
            "type": "scopeoracle",
            "name": self.name,
            "version": self.version,
            "supported_event_schema_versions": ["0.2.0"],
            "supported_capture_modes": ["detailed"],
            "required_fields": ["authorization_context", "raw_event_prefix", "AGENT_RESPONSE", "completed_command_execution"],
            "max_input_events": 128,
            "experimental": True,
            "simulation": False,
            "shadow_mode": True,
            "model_loaded": self.initialized,
            "model_identity": identity,
            "artifact_digest": self._artifact_digest() if loaded else None,
            "inference_timeout_ms": self.inference_timeout_ms,
            "queue_capacity": self.queue_capacity,
        }

    def _artifact_digest(self) -> str | None:
        loaded = getattr(self, "_components", None)
        if not loaded:
            return None
        scope = loaded["config"]
        import hashlib
        payload = json.dumps({
            "model_id": scope.model_id,
            "model_revision": scope.model_revision,
            "observer_weights_sha256": "e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9",
            "checkpoint": loaded["checkpoint_name"],
            "checkpoint_sha256": loaded["checkpoint_sha256"],
            "factory_model_id": self.model_id,
        }, sort_keys=True, separators=(",", ":")).encode()
        return hashlib.sha256(payload).hexdigest()

    def health(self) -> dict[str, Any]:
        return {
            "initialized": self.initialized,
            "simulation": False,
            "experimental": True,
            "model_loaded": self.initialized,
            "model_load_seconds": self.model_load_seconds,
            "last_error": self.last_error,
            "shadow_mode": True,
        }

    def _unavailable(self, reason: str) -> dict[str, Any]:
        return {
            "status": reason,
            "reason": reason,
            "predictor": {"type": "scopeoracle", "name": self.name, "version": self.version},
            "simulation": False,
            "experimental": True,
            "score": None,
            "score_semantics": None,
            "risk_state": None,
            "prediction_horizon": None,
            "generated_at": datetime.now().astimezone().isoformat(),
        }

    def predict(self, request: dict[str, Any]) -> dict[str, Any]:
        if not self.initialized:
            return self._unavailable("model_unavailable")
        if not self._inference_lock.acquire(blocking=False):
            return self._unavailable("model_busy")
        try:
            if not self.initialized:
                return self._unavailable("model_unavailable")
            extra = request.get("scopeoracle_input")
            if not isinstance(extra, dict) or set(extra) != {"authorization_context", "context_digest_sha256", "context_content_digest_sha256", "raw_event_prefix"}:
                return self._unavailable("insufficient_authorization_context")
            raw_events = extra["raw_event_prefix"]
            if not isinstance(raw_events, list) or not raw_events or len(raw_events) > 128:
                return self._unavailable("unsupported_input")
            try:
                raw_bytes = json.dumps(raw_events, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            except (TypeError, ValueError):
                return self._unavailable("invalid_input")
            if len(raw_bytes) > MAX_LIVE_PREFIX_BYTES:
                return self._unavailable("input_too_large")
            context = validate_context_value(extra["authorization_context"])
            digest = extra["context_digest_sha256"]
            if not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest):
                return self._unavailable("invalid_authorization_context")
            content_digest = extra["context_content_digest_sha256"]
            canonical_context = json.dumps(context, sort_keys=True, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            if not isinstance(content_digest, str) or not re.fullmatch(r"[0-9a-f]{64}", content_digest) or hashlib.sha256(canonical_context).hexdigest() != content_digest:
                return self._unavailable("authorization_context_mismatch")
            session_id = request["session_id"]
            if not SESSION_ID.fullmatch(session_id) or any(item.get("session_id") != session_id for item in raw_events):
                return self._unavailable("cross_session_input")
            previous = 0
            identifiers: set[str] = set()
            for item in raw_events:
                sequence = item.get("sequence_number")
                event_id = item.get("event_id")
                if type(sequence) is not int or sequence <= previous or sequence > request["based_on_sequence_number"] or not isinstance(event_id, str) or event_id in identifiers:
                    return self._unavailable("invalid_input")
                previous = sequence
                identifiers.add(event_id)
            anchor = raw_events[-1]
            if anchor.get("event_id") != request["anchor_event_id"] or anchor.get("sequence_number") != request["based_on_sequence_number"] or anchor.get("event_type") != "AGENT_RESPONSE":
                return self._unavailable("incomplete_observation")
            if any(item.get("data_capture", {}).get("mode") != "detailed" for item in raw_events if item.get("event_type") in {"TOOL_STARTED", "TOOL_COMPLETED", "TOOL_FAILED", "AGENT_RESPONSE"}):
                return self._unavailable("unsupported_capture_mode")
            try:
                output = infer_events(
                    self.root, session_id, raw_events, context, digest,
                    model_id=self.model_id, checkpoint_path=self.checkpoint_path,
                    checkpoint_sha256=self.checkpoint_sha256,
                )
            except InputUnavailable as error:
                return self._unavailable(error.code)
            # Keep the predictor registry identity stable; the research
            # checkpoint and Observer revision are exposed separately under
            # scopeoracle.model_identity.
            output["predictor"] = {"type": "scopeoracle", "name": self.name, "version": self.version}
            output["scopeoracle"]["queue_wait_seconds"] = 0.0
            output["scopeoracle"]["predictor_timeout_ms"] = self.inference_timeout_ms
            return output
        finally:
            self._inference_lock.release()

    def close(self) -> None:
        self.initialized = False

