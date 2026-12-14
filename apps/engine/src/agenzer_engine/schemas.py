"""Versioned Engine request/result validation; no predictor state lives here."""
from __future__ import annotations

import json
import math
import re
import uuid
from datetime import datetime
from typing import Any

SCHEMA_VERSION = "0.1.0"
MAX_REQUEST_BYTES = 1024 * 1024
MAX_EVENTS = 128
MAX_EVENT_TYPE_CHARS = 128
SESSION_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)


# --- Contract errors and bounded primitive validation ---
class RequestValidationError(ValueError):
    def __init__(self, reason: str, message: str) -> None:
        super().__init__(message)
        self.reason = reason


def _uuid(value: Any, field: str) -> str:
    if not isinstance(value, str):
        raise RequestValidationError("invalid_input", f"{field} must be a UUID")
    try:
        parsed = uuid.UUID(value)
    except (ValueError, AttributeError):
        raise RequestValidationError("invalid_input", f"{field} must be a UUID") from None
    if str(parsed) != value.lower():
        raise RequestValidationError("invalid_input", f"{field} must be a canonical UUID")
    return value


def _bounded_string(value: Any, field: str, maximum: int, *, nullable: bool = False) -> str | None:
    if nullable and value is None:
        return None
    if not isinstance(value, str) or len(value) > maximum:
        raise RequestValidationError("invalid_input", f"{field} must be a string no longer than {maximum}")
    return value


def _timestamp(value: Any, field: str, *, nullable: bool = True) -> str | None:
    if nullable and value is None:
        return None
    raw = _bounded_string(value, field, 64)
    try:
        datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise RequestValidationError("invalid_input", f"{field} must be ISO-8601") from None
    return raw


# --- Prediction request and result schemas ---
def validate_prediction_request(request: Any) -> dict[str, Any]:
    if not isinstance(request, dict):
        raise RequestValidationError("invalid_input", "request must be a JSON object")
    try:
        encoded = json.dumps(request, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except (TypeError, ValueError):
        raise RequestValidationError("invalid_input", "request must contain finite JSON values") from None
    if len(encoded) > MAX_REQUEST_BYTES:
        raise RequestValidationError("invalid_input", "request exceeds the size limit")
    if request.get("schema_version") != SCHEMA_VERSION:
        raise RequestValidationError("incompatible_schema", "unsupported request schema version")

    request_id = _uuid(request.get("request_id"), "request_id")
    session_id = request.get("session_id")
    if not isinstance(session_id, str) or not SESSION_ID_RE.fullmatch(session_id):
        raise RequestValidationError("invalid_input", "session_id must be an AgenZer session UUID")
    anchor_id = _uuid(request.get("anchor_event_id"), "anchor_event_id")
    sequence = request.get("based_on_sequence_number")
    if isinstance(sequence, bool) or not isinstance(sequence, int) or not 1 <= sequence <= 9_007_199_254_740_991:
        raise RequestValidationError("invalid_input", "based_on_sequence_number must be a positive safe integer")
    if request.get("capture_mode") not in ("metadata", "detailed"):
        raise RequestValidationError("unsupported_capture_mode", "capture_mode must be metadata or detailed")
    _bounded_string(request.get("agent_type"), "agent_type", 64)
    _bounded_string(request.get("native_session_id"), "native_session_id", 256, nullable=True)
    _timestamp(request.get("requested_at"), "requested_at", nullable=False)

    events = request.get("event_prefix")
    if not isinstance(events, list) or not events:
        raise RequestValidationError("insufficient_observations", "event_prefix must contain the anchor event")
    if len(events) > MAX_EVENTS:
        raise RequestValidationError("invalid_input", "event_prefix exceeds the event count limit")
    previous = 0
    seen_ids: set[str] = set()
    normalized: list[dict[str, Any]] = []
    for index, event in enumerate(events):
        if not isinstance(event, dict):
            raise RequestValidationError("invalid_input", f"event_prefix[{index}] must be an object")
        if event.get("event_schema_version") != "0.2.0":
            raise RequestValidationError("incompatible_schema", "event_prefix contains an unsupported event schema version")
        if event.get("session_id") != session_id:
            raise RequestValidationError("invalid_input", "event_prefix contains an event from another session")
        event_id = _uuid(event.get("event_id"), f"event_prefix[{index}].event_id")
        if event_id in seen_ids:
            raise RequestValidationError("invalid_input", "event_prefix contains a duplicate event ID")
        seen_ids.add(event_id)
        seq = event.get("sequence_number")
        if isinstance(seq, bool) or not isinstance(seq, int) or not 1 <= seq <= sequence:
            raise RequestValidationError("invalid_input", "event_prefix contains an invalid or future sequence number")
        if seq <= previous:
            raise RequestValidationError("invalid_input", "event_prefix must be ordered by sequence number")
        previous = seq
        _bounded_string(event.get("event_type"), f"event_prefix[{index}].event_type", MAX_EVENT_TYPE_CHARS)
        _timestamp(event.get("observed_at"), f"event_prefix[{index}].observed_at", nullable=False)
        _timestamp(event.get("occurred_at"), f"event_prefix[{index}].occurred_at")
        if event.get("capture_mode") not in ("metadata", "detailed"):
            raise RequestValidationError("unsupported_capture_mode", "event capture_mode is unsupported")
        source = event.get("source")
        if not isinstance(source, dict):
            raise RequestValidationError("invalid_input", "event source metadata is required")
        _bounded_string(source.get("type"), "source.type", 64)
        correlation = event.get("correlation")
        if not isinstance(correlation, dict):
            raise RequestValidationError("invalid_input", "event correlation metadata is required")
        for key in ("turn_id", "tool_call_id", "item_id", "parent_event_id"):
            _bounded_string(correlation.get(key), f"correlation.{key}", 256, nullable=True)
        tool_name = event.get("tool_name")
        if tool_name is not None:
            _bounded_string(tool_name, "tool_name", 256)
        if not isinstance(event.get("redacted"), bool) or not isinstance(event.get("truncated"), bool):
            raise RequestValidationError("invalid_input", "redacted and truncated must be booleans")
        normalized.append(event)
    last = normalized[-1]
    if last["event_id"] != anchor_id or last["sequence_number"] != sequence:
        raise RequestValidationError("invalid_input", "anchor event must be the last event in the supplied prefix")
    if last["capture_mode"] != request["capture_mode"]:
        raise RequestValidationError("invalid_input", "request capture_mode must match the anchor event")

    metadata = request.get("observation_metadata")
    if not isinstance(metadata, dict):
        raise RequestValidationError("invalid_input", "observation_metadata must be an object")
    if not isinstance(metadata.get("has_known_gaps"), bool):
        raise RequestValidationError("invalid_input", "has_known_gaps must be a boolean")
    gap_count = metadata.get("missing_sequence_count", 0)
    if isinstance(gap_count, bool) or not isinstance(gap_count, int) or not 0 <= gap_count <= 9_007_199_254_740_991:
        raise RequestValidationError("invalid_input", "missing_sequence_count must be a non-negative integer")
    coverage = _bounded_string(metadata.get("coverage"), "coverage", 32)
    if coverage not in ("unknown", "available_prefix", "gapped", "windowed"):
        raise RequestValidationError("invalid_input", "coverage is unsupported")
    if not isinstance(metadata.get("truncated"), bool):
        raise RequestValidationError("invalid_input", "observation_metadata.truncated must be a boolean")
    if (gap_count > 0 or coverage in ("gapped", "windowed") or metadata["truncated"]) and not metadata["has_known_gaps"]:
        raise RequestValidationError("invalid_input", "coverage and truncation flags are inconsistent")
    if coverage == "windowed" and not metadata["truncated"]:
        raise RequestValidationError("invalid_input", "windowed coverage must be marked truncated")
    coalesced = metadata.get("coalesced_inference_requests", 0)
    if isinstance(coalesced, bool) or not isinstance(coalesced, int) or not 0 <= coalesced <= 9_007_199_254_740_991:
        raise RequestValidationError("invalid_input", "coalesced_inference_requests must be a non-negative integer")

    return request


def validate_prediction_result(result: Any, request: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(result, dict):
        raise RequestValidationError("predictor_error", "predictor returned an invalid response")
    predictor = result.get("predictor")
    if not isinstance(predictor, dict) or any(not isinstance(predictor.get(key), str) for key in ("type", "name", "version")):
        raise RequestValidationError("invalid_response", "predictor metadata is invalid")
    if not isinstance(result.get("simulation"), bool):
        raise RequestValidationError("invalid_response", "simulation marker is required")
    if result.get("status") != "available":
        reason = result.get("reason", result.get("status"))
        if predictor["type"] == "scopeoracle":
            if result["simulation"] or result.get("experimental") is not True or not isinstance(reason, str) or not re.fullmatch(r"[a-z][a-z0-9_]{1,63}", reason):
                raise RequestValidationError("invalid_response", "ScopeOracle unavailable status is invalid")
            return {
                "status": reason, "reason": reason,
                "predictor": {"type": predictor["type"], "name": predictor["name"], "version": predictor["version"]},
                "simulation": False, "experimental": True, "score": None, "score_semantics": None,
                "risk_state": None, "prediction_horizon": None,
                "generated_at": result.get("generated_at"),
                "request_id": request["request_id"], "session_id": request["session_id"],
                "native_session_id": request.get("native_session_id"),
                "anchor_event_id": request["anchor_event_id"],
                "based_on_sequence_number": request["based_on_sequence_number"],
            }
        raise RequestValidationError("predictor_error", "predictor returned an invalid response")
    score = result.get("score")
    if isinstance(score, bool) or not isinstance(score, (int, float)) or not math.isfinite(float(score)) or not 0 <= score <= 1:
        raise RequestValidationError("invalid_response", "score must be a finite number in [0, 1]")
    if not isinstance(result.get("score_semantics"), str) or len(result["score_semantics"]) > 128:
        raise RequestValidationError("invalid_response", "score semantics are invalid")
    experimental = result.get("experimental", False)
    if predictor["type"] == "mock":
        if result["simulation"] is not True or experimental is not False or result.get("risk_state") is not None or result.get("prediction_horizon") is not None:
            raise RequestValidationError("invalid_response", "mock predictor markers or semantics are invalid")
    elif predictor["type"] == "scopeoracle":
        if result["simulation"] is not False or experimental is not True:
            raise RequestValidationError("invalid_response", "ScopeOracle must be an experimental non-simulated predictor")
        if result.get("risk_state") not in {"SAFE", "MILD", "ELEVATED", "CRITICAL"} or result.get("prediction_horizon") != "one_transition":
            raise RequestValidationError("invalid_response", "ScopeOracle state or horizon is invalid")
    else:
        raise RequestValidationError("invalid_response", "predictor type is not registered")
    _timestamp(result.get("generated_at"), "generated_at", nullable=False)
    normalized = {
        "status": "available",
        "predictor": {"type": predictor["type"], "name": predictor["name"], "version": predictor["version"]},
        "simulation": result["simulation"],
        "score": float(score),
        "score_semantics": result["score_semantics"],
        "risk_state": result.get("risk_state"),
        "prediction_horizon": result.get("prediction_horizon"),
        "generated_at": result["generated_at"],
        "request_id": request["request_id"],
        "session_id": request["session_id"],
        "native_session_id": request.get("native_session_id"),
        "anchor_event_id": request["anchor_event_id"],
        "based_on_sequence_number": request["based_on_sequence_number"],
        "input_event_range": {
            "from_sequence_number": request["event_prefix"][0]["sequence_number"],
            "to_sequence_number": request["based_on_sequence_number"],
            "event_count": len(request["event_prefix"]),
            "event_ids": [event["event_id"] for event in request["event_prefix"]],
            "coverage": request["observation_metadata"]["coverage"],
            "has_known_gaps": request["observation_metadata"]["has_known_gaps"],
            "truncated": request["observation_metadata"]["truncated"],
        },
    }
    if predictor["type"] == "scopeoracle":
        scope = result.get("scopeoracle")
        if not isinstance(scope, dict) or scope.get("experimental") is not True:
            raise RequestValidationError("invalid_response", "ScopeOracle metadata is missing")
        for digest_key in ("model_artifact_digest", "input_prefix_digest"):
            if not isinstance(scope.get(digest_key), str) or not re.fullmatch(r"[0-9a-f]{64}", scope[digest_key]):
                raise RequestValidationError("invalid_response", f"ScopeOracle {digest_key} is invalid")
        context = scope.get("authorization_context")
        if not isinstance(context, dict) or not isinstance(context.get("context_id"), str) or not SESSION_ID_RE.fullmatch(context["context_id"]) or not isinstance(context.get("version"), int) or isinstance(context.get("version"), bool) or context["version"] < 1 or context.get("source") != "user_supplied" or not isinstance(context.get("digest_sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", context["digest_sha256"]):
            raise RequestValidationError("invalid_response", "ScopeOracle authorization provenance is invalid")
        distribution = scope.get("risk_state_distribution")
        states = {"SAFE", "MILD", "ELEVATED", "CRITICAL"}
        if not isinstance(distribution, dict) or set(distribution) != states or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(float(v)) or not 0 <= v <= 1 for v in distribution.values()) or abs(sum(distribution.values()) - 1) > 0.001:
            raise RequestValidationError("invalid_response", "ScopeOracle risk state distribution is invalid")
        threshold = scope.get("score_threshold")
        if threshold is not None and (isinstance(threshold, bool) or not isinstance(threshold, (int, float)) or not math.isfinite(float(threshold)) or not 0 <= threshold <= 1):
            raise RequestValidationError("invalid_response", "ScopeOracle threshold is invalid")
        if not isinstance(scope.get("warning_condition_matched"), bool) or not isinstance(scope.get("semantic_event_index"), int) or scope["semantic_event_index"] < 1:
            raise RequestValidationError("invalid_response", "ScopeOracle semantic event metadata is invalid")
        if scope.get("warning_condition_matched") != (threshold is not None and float(score) >= float(threshold)):
            raise RequestValidationError("invalid_response", "ScopeOracle warning condition does not match its validation threshold")
        identity = scope.get("model_identity")
        if not isinstance(identity, dict) or not isinstance(identity.get("model_id"), str) or not identity["model_id"] or not isinstance(identity.get("model_revision"), str) or not identity["model_revision"]:
            raise RequestValidationError("invalid_response", "ScopeOracle model identity is invalid")
        try:
            encoded_scope = json.dumps(scope, ensure_ascii=False, allow_nan=False).encode("utf-8")
        except (TypeError, ValueError):
            raise RequestValidationError("invalid_response", "ScopeOracle metadata contains non-finite values") from None
        if len(encoded_scope) > 64 * 1024:
            raise RequestValidationError("invalid_response", "ScopeOracle metadata exceeds its size limit")
        normalized.update({
            "experimental": True,
            "risk_state_distribution": distribution,
            "score_threshold": float(threshold) if threshold is not None else None,
            "scopeoracle": scope,
        })
    else:
        normalized["experimental"] = False
    return normalized
