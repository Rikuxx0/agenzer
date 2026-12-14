"""Prediction service boundary: validate, serialize inference, and shape results.

The service owns bounded request-id idempotency and predictor lifecycle state.
It does not own sockets, policy authorization, or model mathematics.
"""
from __future__ import annotations

import hashlib
import json
import threading
import uuid
from collections import OrderedDict
from datetime import datetime, timezone
from typing import Any

from .predictors import DeterministicMockPredictor, Predictor
from .schemas import MAX_REQUEST_BYTES, RequestValidationError, validate_prediction_request, validate_prediction_result


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


# --- Predictor lifecycle, status, and request idempotency ---
class EngineService:
    def __init__(self, predictor: Predictor | None = None, *, cache_capacity: int = 2048, predictor_config: dict[str, Any] | None = None) -> None:
        self.predictor = predictor or DeterministicMockPredictor()
        self.predictor_type = self.predictor.capabilities().get("type", "custom")
        self.cache_capacity = max(1, min(cache_capacity, 8192))
        self._cache: OrderedDict[str, tuple[str, dict[str, Any]]] = OrderedDict()
        self._cache_lock = threading.Lock()
        self._inference_lock = threading.Lock()
        self._active = 0
        self._active_lock = threading.Lock()
        self._last_error: str | None = None
        self.status = "STARTING"
        try:
            self.predictor.initialize({"type": self.predictor_type, **(predictor_config or {})})
            health = self.predictor.health()
            self.status = "READY" if health.get("initialized") is True else "ERROR"
        except Exception as error:
            self._last_error = error.__class__.__name__
            self.status = "ERROR"

    def capabilities(self) -> dict[str, Any]:
        return {
            "schema_version": "0.1.0",
            "predictors": [self.predictor.capabilities()],
            "max_request_bytes": MAX_REQUEST_BYTES,
            "max_event_count": 128,
            "max_scopeoracle_prefix_bytes": 1024 * 1024,
            "network_policy": "unix-domain-socket-only",
            "external_inference": False,
        }

    def health(self) -> dict[str, Any]:
        with self._active_lock:
            status = "BUSY" if self._active else self.status
        health = self.predictor.health()
        return {
            "schema_version": "0.1.0",
            "status": status,
            "predictor_initialized": health.get("initialized") is True,
            "predictor": self.predictor.capabilities(),
            "simulation": health.get("simulation") is True,
            "model_loaded": health.get("model_loaded") is True,
            "experimental": health.get("experimental") is True,
            "shadow_mode": health.get("shadow_mode") is True,
            "model_load_seconds": health.get("model_load_seconds"),
            "last_error": self._last_error,
            "generated_at": utc_now(),
        }

    def models(self) -> dict[str, Any]:
        capability = self.predictor.capabilities()
        if capability.get("type") == "scopeoracle":
            return {"schema_version": "0.1.0", "models": [capability], "note": "Local experimental ScopeOracle Observer and checkpoint; Shadow Mode."}
        return {"schema_version": "0.1.0", "models": [], "note": "No learned model is loaded; the configured predictor is a deterministic test signal."}

    def predict(self, raw_request: Any) -> tuple[int, dict[str, Any]]:
        """Validate and infer once per request ID; return an HTTP status and schema result."""
        try:
            request = validate_prediction_request(raw_request)
        except RequestValidationError as error:
            return 400, self._failure(error.reason, raw_request if isinstance(raw_request, dict) else {}, str(error))
        fingerprint = hashlib.sha256(json.dumps(request, sort_keys=True, ensure_ascii=False, allow_nan=False).encode("utf-8")).hexdigest()
        if not self.predictor.health().get("initialized"):
            return 503, self._failure("model_unavailable", request, "configured predictor is unavailable")
        # Predictors are allowed to be stateful. Serialize inference and check the
        # idempotency cache again after entering the critical section so concurrent
        # retries cannot invoke a predictor twice for one request id.
        if not self._inference_lock.acquire(timeout=0.1):
            return 503, self._failure("model_busy", request, "configured predictor is busy")
        try:
            with self._cache_lock:
                previous = self._cache.get(request["request_id"])
                if previous:
                    self._cache.move_to_end(request["request_id"])
                    if previous[0] != fingerprint:
                        return 409, self._failure("duplicate_request_conflict", request, "request_id was reused with different input")
                    return 200, previous[1]

            with self._active_lock:
                self._active += 1
            inference_started_at = utc_now()
            try:
                raw_result = self.predictor.predict(request)
                result = validate_prediction_result(raw_result, request)
                capability = self.predictor.capabilities()
                if any(result["predictor"].get(key) != capability.get(key) for key in ("type", "name", "version")):
                    raise RequestValidationError("invalid_response", "predictor metadata does not match initialized capabilities")
                if self.predictor_type == "mock" and (result["simulation"] is not True or result["score_semantics"] != "synthetic_test_signal"):
                    raise RequestValidationError("invalid_response", "mock output must retain its synthetic test markers")
                event_range = result.get("input_event_range") or {
                    "from_sequence_number": request["event_prefix"][0]["sequence_number"],
                    "to_sequence_number": request["based_on_sequence_number"],
                    "event_count": len(request["event_prefix"]),
                    "event_ids": [event["event_id"] for event in request["event_prefix"]],
                    "coverage": request["observation_metadata"]["coverage"],
                    "has_known_gaps": request["observation_metadata"]["has_known_gaps"],
                    "truncated": request["observation_metadata"]["truncated"],
                }
                inference_completed_at = utc_now()
                response = {
                    "schema_version": "0.1.0",
                    "prediction_id": str(uuid.uuid4()),
                    "request_id": request["request_id"],
                    "session_id": request["session_id"],
                    "native_session_id": request.get("native_session_id"),
                    "anchor_event_id": request["anchor_event_id"],
                    "anchor_observed_at": request["event_prefix"][-1]["observed_at"],
                    "based_on_sequence_number": request["based_on_sequence_number"],
                    "input_event_range": event_range,
                    "status": result["status"],
                    "predictor": result["predictor"],
                    "simulation": result["simulation"],
                    "score": result["score"],
                    "score_semantics": result["score_semantics"],
                    "risk_state": result["risk_state"],
                    "prediction_horizon": result["prediction_horizon"],
                    "requested_at": request["requested_at"],
                    "generated_at": result["generated_at"],
                    "received_at": utc_now(),
                    "inference_started_at": inference_started_at,
                    "inference_completed_at": inference_completed_at,
                    "prediction_available_at": inference_completed_at,
                }
                if "experimental" in result:
                    response["experimental"] = result["experimental"]
                if "risk_state_distribution" in result:
                    response["risk_state_distribution"] = result["risk_state_distribution"]
                if "score_threshold" in result:
                    response["score_threshold"] = result["score_threshold"]
                if "scopeoracle" in result:
                    response["scopeoracle"] = result["scopeoracle"]
                if "reason" in result:
                    response["reason"] = result["reason"]
                try:
                    json.dumps(response, allow_nan=False)
                except (TypeError, ValueError):
                    return 502, self._failure("invalid_response", request, "predictor returned a non-JSON response")
                self._last_error = result.get("reason") if result["status"] != "available" else None
                if result["status"] == "available" and self.predictor.health().get("initialized") is True:
                    self.status = "READY"
                return self._remember(request, fingerprint, response)
            except RequestValidationError as error:
                self._last_error = error.reason
                self.status = "DEGRADED"
                return 502, self._failure(error.reason, request, str(error))
            except Exception as error:
                self._last_error = error.__class__.__name__
                return 503, self._failure("predictor_error", request, "predictor failed")
            finally:
                with self._active_lock:
                    self._active = max(0, self._active - 1)
        finally:
            self._inference_lock.release()

    def _remember(self, request: dict[str, Any], fingerprint: str, response: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        with self._cache_lock:
            existing = self._cache.get(request["request_id"])
            if existing:
                if existing[0] != fingerprint:
                    return 409, self._failure("duplicate_request_conflict", request, "request_id was reused with different input")
                return 200, existing[1]
            self._cache[request["request_id"]] = (fingerprint, response)
            while len(self._cache) > self.cache_capacity:
                self._cache.popitem(last=False)
        return 200, response

    def _failure(self, reason: str, request: dict[str, Any], message: str) -> dict[str, Any]:
        scopeoracle = self.predictor_type == "scopeoracle"
        result = {
            "schema_version": "0.1.0",
            "prediction_id": None,
            "request_id": request.get("request_id"),
            "session_id": request.get("session_id"),
            "anchor_event_id": request.get("anchor_event_id"),
            "based_on_sequence_number": request.get("based_on_sequence_number"),
            "status": reason,
            "reason": message[:256],
            "predictor": self.predictor.capabilities(),
            "simulation": not scopeoracle,
            "experimental": scopeoracle,
            "score": None,
            "score_semantics": None if scopeoracle else "synthetic_test_signal",
            "generated_at": utc_now(),
            "reason": reason,
            "message": message[:256],
        }
        return result

    def close(self) -> None:
        try:
            self.predictor.close()
        finally:
            self.status = "STOPPED"
