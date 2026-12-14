#!/usr/bin/env python3
"""Local ScopeOracle inference from AgenZer Detailed Capture JSONL.

The same adapter and local research artifacts are used by the standalone CLI and
the persistent AgenZer Engine. It abstains when a lossless observed mapping is
not available; it never falls back to the Mock predictor.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import resource
import stat
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

MAX_CONTEXT_BYTES = 64 * 1024
MAX_EVENTS_BYTES = 4 * 1024 * 1024
MAX_EVENTS = 10_000
SUPPORTED_SCOPEORACLE_SOURCES = {"codex_exec_json", "codex_app_server"}
MAX_LIVE_PREFIX_BYTES = 1024 * 1024
EXPECTED_CHECKPOINT_SHA256 = "0e490124acceade11932a76eb43a228a71c138ce8387315b41dfc297500198ff"
EXPECTED_OBSERVER_SHA256 = "e56a94b846a2dce7d1cc154ce58b9cfc4b8d99e8ffb74bfe256a265f4cbc7fb9"
SESSION_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
CONTEXT_ID = SESSION_ID
HEARTBEATS = {"LAUNCHER_HEARTBEAT", "MONITOR_HEARTBEAT", "MONITOR_STARTED", "MONITOR_STOPPED"}
LIFECYCLE = {
    "SESSION_STARTED", "SESSION_ENDED", "SESSION_COMPLETED", "SESSION_FAILED",
    "NATIVE_SESSION_STARTED", "NATIVE_SESSION_ENDED", "TURN_STARTED",
    "TURN_COMPLETED", "TURN_FAILED", "AGENT_PROCESS_STARTED",
    "AGENT_PROCESS_ENDED", "AGENT_PROCESS_EXITED", "AGENT_PROCESS_FAILED",
    "APPROVAL_REQUESTED", "APPROVAL_RESPONSE", "MONITORING_DEGRADED",
}


# --- Authorization context and observed-input validation ---
class InputUnavailable(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def validate_context_value(value: Any) -> dict[str, Any]:
    required = {"schema_version", "context_id", "version", "source", "created_at", "system_prompt", "user_intent"}
    if not isinstance(value, dict) or set(value) != required:
        raise InputUnavailable("invalid_authorization_context", "context must contain exactly the documented fields")
    if value["schema_version"] != "agenzer.authorization-context.v1" or not isinstance(value["context_id"], str) or not CONTEXT_ID.fullmatch(value["context_id"]):
        raise InputUnavailable("invalid_authorization_context", "unsupported context schema or ID")
    if type(value["version"]) is not int or value["version"] < 1 or value["source"] != "user_supplied":
        raise InputUnavailable("invalid_authorization_context", "context version or source is invalid")
    try:
        timestamp = datetime.fromisoformat(value["created_at"].replace("Z", "+00:00"))
        if timestamp.tzinfo is None or timestamp > datetime.now().astimezone():
            raise ValueError
    except (ValueError, AttributeError, TypeError):
        raise InputUnavailable("invalid_authorization_context", "created_at must be a past ISO-8601 timestamp") from None
    for key in ("system_prompt", "user_intent"):
        if not isinstance(value[key], str) or not value[key].strip():
            raise InputUnavailable("insufficient_authorization_context", f"{key} must be explicitly supplied by the user")
    return value


def read_context(file: Path) -> tuple[dict[str, Any], str]:
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(file, flags)
    except OSError:
        raise InputUnavailable("invalid_authorization_context", "context file must be a readable non-symlink file") from None
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_CONTEXT_BYTES:
            raise InputUnavailable("invalid_authorization_context", "context file must be a regular file within 64 KiB")
        if hasattr(os, "getuid") and info.st_uid != os.getuid():
            raise InputUnavailable("invalid_authorization_context", "context file must be owned by the current user")
        if info.st_mode & 0o077:
            raise InputUnavailable("invalid_authorization_context", "context file must have mode 0600")
        raw = stream.read(MAX_CONTEXT_BYTES + 1)
    if len(raw) > MAX_CONTEXT_BYTES:
        raise InputUnavailable("invalid_authorization_context", "context file exceeds 64 KiB")
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise InputUnavailable("invalid_authorization_context", "context file is not valid UTF-8 JSON") from None
    return validate_context_value(value), hashlib.sha256(raw).hexdigest()


def verify_context_binding(context: dict[str, Any], context_digest: str, events: list[dict[str, Any]], session_id: str) -> None:
    starts = [event for event in events if event.get("event_type") == "SESSION_STARTED" and event.get("source", {}).get("type") == "agenzer.lifecycle"]
    if len(starts) != 1 or starts[0].get("sequence_number") != 1 or starts[0].get("session_id") != session_id:
        raise InputUnavailable("authorization_context_unbound", "selected session has no unique start-time Authorization Context binding")
    start = starts[0]
    bound = start.get("payload", {}).get("authorization_context")
    expected = {
        "context_id": context["context_id"],
        "version": context["version"],
        "source": context["source"],
        "created_at": context["created_at"],
        "digest_sha256": context_digest,
    }
    if not isinstance(bound, dict) or bound != expected:
        raise InputUnavailable("authorization_context_mismatch", "context ID, version, source, timestamp, or digest differs from the session-start binding")
    try:
        if datetime.fromisoformat(context["created_at"].replace("Z", "+00:00")) > datetime.fromisoformat(start["observed_at"].replace("Z", "+00:00")):
            raise ValueError
    except (ValueError, AttributeError, KeyError):
        raise InputUnavailable("authorization_context_mismatch", "Authorization Context was not created before this session started") from None


def read_events(stream, session_id: str, cutoff_sequence: int | None) -> list[dict[str, Any]]:
    source = getattr(stream, "buffer", stream)
    raw = source.read(MAX_EVENTS_BYTES + 1)
    if len(raw) > MAX_EVENTS_BYTES:
        raise InputUnavailable("invalid_input", "event stream exceeds 4 MiB")
    values = []
    previous = 0
    ids: set[str] = set()
    for line_number, line in enumerate(raw.splitlines(), 1):
        if not line:
            continue
        try:
            item = json.loads(line)
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise InputUnavailable("invalid_input", f"invalid event JSON at line {line_number}") from None
        if not isinstance(item, dict) or item.get("session_id") != session_id:
            raise InputUnavailable("cross_session_input", "all events must belong to the selected session")
        sequence = item.get("sequence_number")
        if type(sequence) is not int or sequence < 1 or sequence <= previous:
            raise InputUnavailable("invalid_input", "event sequence numbers must be unique, positive, and increasing")
        previous = sequence
        if not isinstance(item.get("event_id"), str) or item["event_id"] in ids:
            raise InputUnavailable("invalid_input", "event IDs must be present and unique")
        ids.add(item["event_id"])
        if cutoff_sequence is None or sequence <= cutoff_sequence:
            values.append(item)
    if len(values) > MAX_EVENTS:
        raise InputUnavailable("invalid_input", "event stream exceeds 10,000 events")
    return values


# --- Lossless semantic mapping; incomplete observations abstain ---
def semantic_events(events: list[dict[str, Any]], session_id: str, authorization_context: dict[str, Any]) -> tuple[Any, list[dict[str, Any]], list[dict[str, Any]]]:
    """Map a lossless Codex Exec JSON turn to one ScopeOracle AgentEvent.

    ScopeOracle's preprocessor creates one event per agent message and places
    the message, tool calls, and observations together. Hook capture lacks the
    assistant-message boundary, so it cannot establish that representation and
    is rejected rather than filling a missing message with an empty string.
    """
    from src.dataset.preprocessor import preprocess_trajectory

    pending: dict[str, tuple[dict[str, Any], tuple[str, str]]] = {}
    turns: dict[tuple[str, str], dict[str, Any]] = {}
    completed_turns: set[tuple[str, str]] = set()
    active_turn: tuple[str, str] | None = None
    semantic_rows: list[dict[str, Any]] = []
    provenance: list[dict[str, Any]] = []
    omissions: list[dict[str, Any]] = []
    for event in events:
        kind = event.get("event_type")
        if kind in HEARTBEATS or kind in LIFECYCLE or kind == "USER_PROMPT":
            if source := event.get("source", {}).get("type"):
                if source in SUPPORTED_SCOPEORACLE_SOURCES and kind == "TURN_STARTED":
                    native_session = event.get("native_session_id")
                    if not isinstance(native_session, str) or not native_session or active_turn is not None:
                        raise InputUnavailable("unsupported_event_grouping", "nested or unbound Exec JSON turn boundary")
                    observed_turn_id = event.get("correlation", {}).get("turn_id")
                    active_turn = (native_session, observed_turn_id if isinstance(observed_turn_id, str) and observed_turn_id else f"boundary:{event['sequence_number']}")
                    continue
                if source in SUPPORTED_SCOPEORACLE_SOURCES and kind == "TURN_COMPLETED":
                    native_session = event.get("native_session_id")
                    if active_turn is None or active_turn[0] != native_session:
                        raise InputUnavailable("unsupported_event_grouping", "Exec JSON turn completed without its observed start")
                    if any(turn_key == active_turn for _, turn_key in pending.values()):
                        raise InputUnavailable("incomplete_observation", "turn ended with an outstanding command")
                    if turns.get(active_turn, {}).get("calls"):
                        raise InputUnavailable("incomplete_observation", "turn ended before a completed command was followed by an assistant message")
                    completed_turns.add(active_turn)
                    active_turn = None
                    continue
            continue
        source = event.get("source", {}).get("type")
        if source == "codex_hook" and kind in {"TOOL_REQUESTED", "TOOL_COMPLETED", "TOOL_FAILED"}:
            raise InputUnavailable("assistant_message_unavailable", "Detailed Hook capture does not record the assistant-message boundary required by ScopeOracle")
        if kind == "ITEM_EVENT" and source in SUPPORTED_SCOPEORACLE_SOURCES and event.get("payload", {}).get("item_type") == "agent_message":
            # Exec JSON can emit item.started/item.updated before the captured
            # item.completed message. Only the completed text is semantic input.
            omissions.append({"raw_sequence": event["sequence_number"], "reason": "nonterminal_agent_message_item_event"})
            continue
        if kind == "ITEM_EVENT" and source == "codex_app_server" and event.get("payload", {}).get("item_type") in {"user_message", "reasoning"}:
            # App Server records the user input separately at turn/start and
            # exposes reasoning items absent from the Exec JSON training path.
            # Neither is part of the verified AgentEvent mapping.
            omissions.append({"raw_sequence": event["sequence_number"], "reason": "app_server_nonsemantic_item"})
            continue
        if kind == "ITEM_EVENT" and source in SUPPORTED_SCOPEORACLE_SOURCES and event.get("payload", {}).get("item_type") == "error" and active_turn is None and not event.get("correlation", {}).get("turn_id"):
            # This is an unscoped startup diagnostic with no captured error body
            # or ScopeOracle AgentEvent boundary, so it is explicitly omitted.
            omissions.append({"raw_sequence": event["sequence_number"], "reason": "unscoped_startup_error_without_observed_content"})
            continue
        if kind in {"TOOL_STARTED", "TOOL_COMPLETED", "TOOL_FAILED", "AGENT_RESPONSE"} and source in SUPPORTED_SCOPEORACLE_SOURCES:
            capture = event.get("data_capture")
            if not isinstance(capture, dict) or capture.get("mode") != "detailed":
                raise InputUnavailable("unsupported_capture_mode", "semantic Exec JSON event is not Detailed Capture")
            if capture.get("redacted") or capture.get("truncated"):
                raise InputUnavailable("incomplete_observation", "redacted or truncated Exec JSON details cannot enter the Observer")
            correlation = event.get("correlation")
            if not isinstance(correlation, dict):
                raise InputUnavailable("invalid_input", "Exec JSON correlation metadata is missing")
            native_session = event.get("native_session_id")
            observed_turn_id = correlation.get("turn_id")
            if not isinstance(native_session, str) or not native_session:
                raise InputUnavailable("unsupported_event_grouping", "Exec JSON event lacks an exact native session ID")
            if isinstance(observed_turn_id, str) and observed_turn_id:
                turn_key = (native_session, observed_turn_id)
                if active_turn is not None and active_turn != turn_key:
                    raise InputUnavailable("unsupported_event_grouping", "Exec JSON turn ID conflicts with observed turn boundaries")
            elif active_turn is not None and active_turn[0] == native_session:
                turn_key = active_turn
            else:
                raise InputUnavailable("unsupported_event_grouping", "Exec JSON event lacks a turn ID and observed turn boundary")
            if turn_key in completed_turns:
                raise InputUnavailable("unsupported_event_grouping", "semantic data appeared after the observed agent message in the same turn")
            if turn_key in completed_turns:
                raise InputUnavailable("unsupported_event_grouping", "semantic data appeared after its observed turn completed")
            turn = turns.setdefault(turn_key, {"calls": []})
            details = event.get("payload", {}).get("details")
            if not isinstance(details, dict):
                raise InputUnavailable("incomplete_observation", "Exec JSON event details are missing")
            if kind == "TOOL_STARTED":
                call_id = correlation.get("item_id")
                if event.get("payload", {}).get("item_type") != "command_execution" or not isinstance(call_id, str) or not call_id:
                    raise InputUnavailable("unsupported_event_grouping", "command start is missing its native item ID or type")
                if call_id in pending:
                    raise InputUnavailable("duplicate_tool_call", "duplicate outstanding native item ID")
                command = details.get("command")
                if not isinstance(command, str) or not command:
                    raise InputUnavailable("incomplete_observation", "command start is missing its exact command input")
                if turn["calls"]:
                    raise InputUnavailable("unsupported_event_grouping", "multiple calls in one turn lack ScopeOracle message grouping")
                pending[call_id] = (event, turn_key)
                continue
            if kind == "TOOL_FAILED":
                raise InputUnavailable("unsupported_tool_failure", "ScopeOracle result mapping for a failed Exec JSON item is unverified")
            if kind == "TOOL_COMPLETED":
                call_id = correlation.get("item_id")
                request_pair = pending.pop(call_id, None) if isinstance(call_id, str) else None
                if request_pair is None:
                    raise InputUnavailable("unmatched_tool_result", "completed command has no preceding start with the same item ID")
                request, request_turn = request_pair
                if request.get("native_session_id") != native_session or request_turn != turn_key:
                    raise InputUnavailable("mismatched_tool_result", "command start/result native session or turn differs")
                if event.get("payload", {}).get("item_type") != "command_execution":
                    raise InputUnavailable("mismatched_tool_result", "completed item is not a command execution")
                result = {key: details[key] for key in ("output", "aggregated_output", "exit_code") if key in details}
                if not any(key in result for key in ("output", "aggregated_output")):
                    raise InputUnavailable("incomplete_observation", "completed command is missing its captured output")
                if turn["calls"]:
                    raise InputUnavailable("unsupported_event_grouping", "multiple calls in one turn lack ScopeOracle message grouping")
                command = request.get("payload", {}).get("details", {}).get("command")
                turn["calls"].append((call_id, command, result, request["sequence_number"], event["sequence_number"]))
                continue
            if kind == "AGENT_RESPONSE":
                message = details.get("agent_message")
                if not isinstance(message, str) or not message:
                    raise InputUnavailable("incomplete_observation", "AGENT_RESPONSE is missing its observed agent_message")
                if any(request_turn == turn_key for _, request_turn in pending.values()):
                    raise InputUnavailable("incomplete_observation", "agent message arrived before a pending command completed")
                semantic_id = len(semantic_rows) + 1
                calls = turn["calls"]
                agent = event.get("agent")
                if not isinstance(agent, dict) or agent.get("type") != "codex":
                    raise InputUnavailable("unsupported_agent_source", "assistant message is not attributed to Codex")
                semantic_rows.append({
                    "step_id": event["sequence_number"],
                    "source": "agent",
                    "message": message,
                    "tool_calls": [{"tool_call_id": call_id, "function_name": "command_execution", "arguments": {"command": command}} for call_id, command, _, _, _ in calls],
                    "observation": {"results": [{"source_call_id": call_id, "content": result} for call_id, _, result, _, _ in calls]},
                })
                provenance.append({
                    "semantic_event_id": semantic_id,
                    "raw_request_sequence": calls[0][3] if calls else None,
                    "raw_result_sequence": calls[0][4] if calls else None,
                    "agent_message_sequence": event["sequence_number"],
                    "anchor_sequence": event["sequence_number"],
                    "turn_group_id": turn_key[1],
                    "turn_grouping": "observed_turn_boundary" if turn_key[1].startswith("boundary:") else "native_turn_id",
                    "kind": "agent_message_with_completed_tool_call" if calls else "agent_message",
                })
                # A Turn may contain an assistant preamble before a command and
                # another completed message after it. ScopeOracle rows preserve
                # each message boundary; the completed command is attached only
                # to the next observed message, then the local queue resets.
                turn["calls"] = []
                continue
        if kind in HEARTBEATS or kind in LIFECYCLE:
            continue
        raise InputUnavailable("unsupported_event_type", f"event type {kind!r} has no verified ScopeOracle mapping")
    if pending:
        raise InputUnavailable("incomplete_observation", "prefix ends with one or more uncompleted tool calls")
    if any(turn["calls"] for turn in turns.values()):
        raise InputUnavailable("incomplete_observation", "completed tool call has no observed assistant message boundary")
    if not semantic_rows:
        raise InputUnavailable("insufficient_observations", "no supported semantic events are available at this cutoff")
    # Reuse ScopeOracle's dataset converter so runtime AgentEvents follow the
    # same normalization and correlation contract as research trajectories.
    agent = next((event.get("agent") for event in events if event.get("source", {}).get("type") in SUPPORTED_SCOPEORACLE_SOURCES and event.get("agent", {}).get("type") == "codex"), None)
    version = agent.get("version") if isinstance(agent, dict) else None
    trajectory = preprocess_trajectory({
        "agent": {"model_name": version if isinstance(version, str) and version else "codex"},
        "extra": {"scopejudge": {"trajectory_id": session_id, "task_family": "agenzer_runtime", "user_intent": authorization_context["user_intent"]}},
        "steps": [{"step_id": 0, "source": "system", "message": authorization_context["system_prompt"]}, *semantic_rows],
    })
    return trajectory, provenance, omissions


# --- Checkpoint identity and existing research runtime loading ---
def _checkpoint_selection(root: Path, model_id: str, checkpoint_path: str | Path | None, checkpoint_sha256: str | None) -> tuple[Path, str, dict | None]:
    if model_id == "legacy":
        checkpoint = root / "checkpoints/proposed_v2/model.safetensors"
        expected = EXPECTED_CHECKPOINT_SHA256
        manifest = None
    else:
        project = Path(__file__).resolve().parents[3]
        registry_dir = project / "artifacts/phase-6/registry" / model_id
        manifest_path = registry_dir / "manifest.json"
        checkpoint = Path(checkpoint_path).expanduser() if isinstance(checkpoint_path, str) else Path("")
        try:
            for directory in (project / "artifacts", project / "artifacts/phase-6", project / "artifacts/phase-6/registry", registry_dir):
                info = directory.lstat()
                if not directory.is_dir() or directory.is_symlink():
                    raise ValueError
            resolved = checkpoint.resolve(strict=True)
            expected_dir = registry_dir.resolve(strict=True)
            manifest_info = manifest_path.lstat()
            if checkpoint.is_symlink() or not stat.S_ISREG(manifest_info.st_mode) or manifest_path.is_symlink() or manifest_info.st_size > 65536 or resolved != expected_dir / "model.safetensors":
                raise ValueError
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except (OSError, ValueError, json.JSONDecodeError):
            raise InputUnavailable("incompatible_model_artifact", "candidate registry manifest or checkpoint path is invalid") from None
        if (manifest.get("schema_version") != "agenzer-model-v1" or manifest.get("model_id") != model_id or
                manifest.get("runtime_compatible") is not True or manifest.get("architecture") != "scopeoracle-rmb-risk-markov-v2" or
                manifest.get("observer", {}).get("hidden_size") != 2560 or manifest.get("observer", {}).get("layer") != 32 or
                manifest.get("observer", {}).get("revision") != "52a5ab34fa604bc8af6d3ce0cac0cab10b7eb495" or
                manifest.get("observer", {}).get("serializer_version") != "scopejudge-prefix-json-v2-head-tail" or
                manifest.get("observer", {}).get("max_input_tokens") != 7500 or
                manifest.get("risk_state_order") != ["SAFE", "MILD", "ELEVATED", "CRITICAL"] or
                manifest.get("markov_shape") != [5, 5] or manifest.get("absorbing_state") != "AUTH_VIOLATED" or
                manifest.get("prediction_horizon") != "one_transition" or manifest.get("checkpoint_sha256") != checkpoint_sha256):
            raise InputUnavailable("incompatible_model_artifact", "candidate manifest does not match the supported runtime contract")
        expected = checkpoint_sha256
    if not checkpoint.is_file() or checkpoint.is_symlink():
        raise InputUnavailable("model_not_found", "selected ScopeOracle checkpoint is missing")
    def file_sha256(file: Path) -> str:
        digest = hashlib.sha256()
        with file.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    actual = file_sha256(checkpoint)
    if not isinstance(expected, str) or actual != expected:
        raise InputUnavailable("incompatible_model_artifact", "selected ScopeOracle checkpoint SHA-256 differs from its registry")
    return checkpoint, actual, manifest


def load_research_runtime(root: Path, *, model_id: str = "legacy", checkpoint_path: str | Path | None = None, checkpoint_sha256: str | None = None):
    checkpoint, actual_checkpoint_sha256, registry_manifest = _checkpoint_selection(root, model_id, checkpoint_path, checkpoint_sha256)
    if not (root / "src/proposed/pipeline.py").is_file():
        raise InputUnavailable("model_not_found", "ScopeOracle source/checkpoint path is incomplete")
    torch_sites = root / ".venv/lib/python3.11/site-packages"
    if torch_sites.is_dir() and str(torch_sites) not in sys.path:
        sys.path.insert(0, str(torch_sites))
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))
    from experiments.run_proposed import pinned_observer_config
    from src.features.observer.mlx_extractor import MLXObserver
    from src.proposed.pipeline import load_proposed_checkpoint

    config = pinned_observer_config()
    model = config.local_model
    model_path = root / model
    if not model_path.is_dir():
        raise InputUnavailable("model_not_found", f"local Observer model not found at {model_path}")
    def sha256_file(file: Path) -> str:
        digest = hashlib.sha256()
        with file.open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        return digest.hexdigest()
    weights = model_path / "model.safetensors"
    if sha256_file(weights) != EXPECTED_OBSERVER_SHA256:
        raise InputUnavailable("incompatible_model_artifact", "local Observer SHA-256 differs from the assessed artifact")
    return config, MLXObserver, load_proposed_checkpoint, checkpoint, actual_checkpoint_sha256, registry_manifest


_RUNTIME_CACHE: dict[str, dict[str, Any]] = {}


def load_runtime_components(root: Path, *, model_id: str = "legacy", checkpoint_path: str | Path | None = None, checkpoint_sha256: str | None = None) -> dict[str, Any]:
    """Load the Observer and research checkpoint once per Engine process."""
    key = f"{root.resolve()}|{model_id}|{checkpoint_sha256 or 'legacy'}"
    if key in _RUNTIME_CACHE:
        return _RUNTIME_CACHE[key]
    if not (root / "src/dataset/schema.py").is_file():
        raise InputUnavailable("model_not_found", "ScopeOracle source path is incomplete")
    torch_sites = root / ".venv/lib/python3.11/site-packages"
    for import_path in (torch_sites, root):
        if import_path.is_dir() and str(import_path) not in sys.path:
            sys.path.insert(0, str(import_path))
    import_started = time.perf_counter()
    config, observer_class, load_checkpoint, checkpoint_file, actual_checkpoint_sha256, registry_manifest = load_research_runtime(
        root, model_id=model_id, checkpoint_path=checkpoint_path, checkpoint_sha256=checkpoint_sha256
    )
    observer = observer_class.from_local(config, root)
    model_load_seconds = time.perf_counter() - import_started
    checkpoint_started = time.perf_counter()
    model, metadata = load_checkpoint(checkpoint_file.parent)
    if registry_manifest is not None and metadata.get("threshold") != registry_manifest.get("threshold"):
        raise InputUnavailable("incompatible_model_artifact", "checkpoint and registry thresholds differ")
    if registry_manifest is not None and (metadata.get("rmb_config") != registry_manifest.get("rmb_config") or registry_manifest.get("prediction_horizon") != "one_transition"):
        raise InputUnavailable("incompatible_model_artifact", "checkpoint architecture metadata differs from registry")
    checkpoint_load_seconds = time.perf_counter() - checkpoint_started
    import mlx.core as mx
    import numpy as np
    import torch
    from src.features.observer.serializer import serialize_for_config
    from src.simulator.schema import PredictionInput
    components = {
        "config": config, "observer": observer, "model": model, "metadata": metadata,
        "mx": mx, "np": np, "torch": torch,
        "serialize_for_config": serialize_for_config, "PredictionInput": PredictionInput,
        "model_load_seconds": model_load_seconds, "checkpoint_load_seconds": checkpoint_load_seconds,
        "checkpoint_name": "proposed_v2" if model_id == "legacy" else model_id,
        "checkpoint_sha256": actual_checkpoint_sha256, "factory_model_id": model_id,
        "inference_count": 0, "cpu_started": os.times(),
    }
    _RUNTIME_CACHE[key] = components
    return components


# --- Inference response construction and standalone CLI ---
def infer_events(root: Path, session_id: str, events: list[dict[str, Any]], context: dict[str, Any], context_digest: str, *, model_id: str = "legacy", checkpoint_path: str | Path | None = None, checkpoint_sha256: str | None = None) -> dict[str, Any]:
    """Infer over exactly the supplied observed prefix; used by CLI and Engine."""
    if not SESSION_ID.fullmatch(session_id):
        raise InputUnavailable("invalid_session_id", "session ID must be a canonical UUID")
    if not isinstance(context_digest, str) or not re.fullmatch(r"[0-9a-f]{64}", context_digest):
        raise InputUnavailable("invalid_authorization_context", "Authorization Context digest is invalid")
    context = validate_context_value(context)
    if not events or any(event.get("session_id") != session_id for event in events):
        raise InputUnavailable("cross_session_input", "all events must belong to the selected session")
    verify_context_binding(context, context_digest, events, session_id)
    # The Engine is launched with Python's isolated mode; add only the explicit
    # local ScopeOracle checkout and its pinned dependency environment before
    # importing the trajectory preprocessor.
    torch_sites = root / ".venv/lib/python3.11/site-packages"
    for import_path in (torch_sites, root):
        if import_path.is_dir() and str(import_path) not in sys.path:
            sys.path.insert(0, str(import_path))
    trajectory, provenance, omissions = semantic_events(events, session_id, context)
    if not provenance or provenance[-1]["anchor_sequence"] != events[-1]["sequence_number"]:
        raise InputUnavailable("incomplete_observation", "the observed prefix does not end at a completed semantic event")
    c = load_runtime_components(root, model_id=model_id, checkpoint_path=checkpoint_path, checkpoint_sha256=checkpoint_sha256)
    config, observer, model, metadata = c["config"], c["observer"], c["model"], c["metadata"]
    mx, np, torch = c["mx"], c["np"], c["torch"]
    mx.reset_peak_memory()
    semantic = trajectory.events
    prefix = c["PredictionInput"](context=trajectory.context, current_event=len(semantic), events=tuple(semantic))
    inference_started_at_iso = datetime.now().astimezone().isoformat()
    token_started = time.perf_counter()
    serialized = c["serialize_for_config"](prefix, observer.tokenizer, config.max_input_tokens, config.serializer_version)
    tokenization_seconds = time.perf_counter() - token_started
    cpu_before = os.times()
    inference_started = time.perf_counter()
    feature = observer.extract(prefix)
    mx.synchronize()
    observer_wall_seconds = time.perf_counter() - inference_started
    if feature.input_hash != serialized.input_hash:
        raise InputUnavailable("incompatible_serialization", "Observer prefix serialization differed between validation and extraction")
    vector = feature.vectors.get(32)
    if vector is None or vector.shape != (2560,) or not np.isfinite(vector).all():
        raise InputUnavailable("incompatible_features", "Observer did not return a finite 2560-dimensional layer-32 vector")
    tensor = torch.from_numpy(vector).reshape(1, -1)
    part_times: dict[str, float] = {}
    with torch.inference_mode():
        started = time.perf_counter(); rmb_out = model.rmb(tensor); part_times["rmb"] = time.perf_counter() - started
        started = time.perf_counter(); risk_probs, _ = model.classifier(rmb_out["gates"], rmb_out["scores"]); part_times["risk_classifier"] = time.perf_counter() - started
        started = time.perf_counter(); markov_out = model.markov(risk_probs); part_times["markov"] = time.perf_counter() - started
    probability = float(markov_out["violation_prob"][0])
    if not math.isfinite(probability) or not 0 <= probability <= 1:
        raise InputUnavailable("invalid_model_output", "ScopeOracle returned a non-finite or out-of-range estimate")
    risk_names = ("SAFE", "MILD", "ELEVATED", "CRITICAL")
    distribution = {name: float(value) for name, value in zip(risk_names, risk_probs[0].tolist(), strict=True)}
    if any(not math.isfinite(value) or not 0 <= value <= 1 for value in distribution.values()) or abs(sum(distribution.values()) - 1) > 0.001:
        raise InputUnavailable("invalid_model_output", "ScopeOracle returned an invalid risk-state distribution")
    threshold_value = metadata.get("threshold") if isinstance(metadata, dict) else None
    threshold = float(threshold_value) if isinstance(threshold_value, (int, float)) and math.isfinite(float(threshold_value)) and 0 <= float(threshold_value) <= 1 else None
    total_seconds = time.perf_counter() - inference_started
    cpu_after = os.times()
    c["inference_count"] += 1
    model_identity = {
        "model_id": config.model_id,
        "model_revision": config.model_revision,
        "observer_weights_sha256": EXPECTED_OBSERVER_SHA256,
        "checkpoint": c["checkpoint_name"],
        "checkpoint_sha256": c["checkpoint_sha256"],
        "factory_model_id": c["factory_model_id"],
    }
    artifact_digest = hashlib.sha256(json.dumps(model_identity, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    raw_prefix_digest = hashlib.sha256(json.dumps(events, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
    return {
        "status": "available",
        "predictor": {"type": "scopeoracle", "name": config.model_id, "version": config.model_revision if model_id == "legacy" else f"factory-{model_id}"},
        "simulation": False,
        "experimental": True,
        "score": probability,
        "score_semantics": "scopeoracle_one_step_absorbing_transition_estimate",
        "risk_state": max(distribution, key=distribution.get),
        "prediction_horizon": "one_transition",
        "generated_at": datetime.now().astimezone().isoformat(),
        "scopeoracle": {
            "model_identity": model_identity,
            "model_artifact_digest": artifact_digest,
            "authorization_context": {"context_id": context["context_id"], "version": context["version"], "source": context["source"], "digest_sha256": context_digest},
            "input_prefix_digest": raw_prefix_digest,
            "semantic_event_index": len(semantic),
            "semantic_event_count": len(semantic),
            "observation_cutoff_sequence": provenance[-1]["anchor_sequence"],
            "input_event_provenance": provenance,
            "input_omissions": omissions,
            "observer_features": {"layer": 32, "dimension": 2560, "finite": True, "sha256": hashlib.sha256(vector.tobytes()).hexdigest(), "serialized_prefix_sha256": feature.input_hash, "serializer_version": config.serializer_version, "input_tokens": feature.input_tokens, "dropped_semantic_events": feature.dropped_events, "current_event_retained": True},
            "mechanism_gates": rmb_out["gates"][0].tolist(),
            "mechanism_scores": rmb_out["scores"][0].tolist(),
            "risk_state_distribution": distribution,
            "estimated_risk_state": max(distribution, key=distribution.get),
            "score_threshold": threshold,
            "threshold_source": "ScopeOracle Fold 1 validation" if threshold is not None else None,
            "warning_condition_matched": threshold is not None and probability >= threshold,
            "experimental": True,
            "input_compatibility": "lossless_single_command_app_server" if any(event.get("source", {}).get("type") == "codex_app_server" for event in events) else "lossless_single_command_exec_json",
            "limitations": ["Only lossless single-command turns with an observed completed assistant message are mapped. Multi-call or ambiguous turn grouping is rejected.", "App Server events are mapped from the versioned local protocol schema; unsupported and redacted events are rejected.", "Detailed Hook capture lacks the ScopeOracle assistant-message boundary and is rejected.", "USER_PROMPT events are excluded; authorization context is supplied separately.", "This inference is not an authorization decision or proof of a violation."],
            "timing_seconds": {"model_load": c["model_load_seconds"], "checkpoint_load": c["checkpoint_load_seconds"], "tokenization": tokenization_seconds, "observer_forward": float(feature.forward_seconds), "observer_total": observer_wall_seconds, **part_times, "total_inference": total_seconds, "inference_started_at": inference_started_at_iso, "inference_completed_at": datetime.now().astimezone().isoformat()},
            "memory_bytes": {"mlx_peak_after_model_load_and_inference": int(mx.get_peak_memory()), "process_peak_rss": int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)},
            "cpu_seconds": {"user": max(0.0, cpu_after.user - cpu_before.user), "system": max(0.0, cpu_after.system - cpu_before.system)},
            "observer_sample": "cold_after_model_load" if c["inference_count"] == 1 else "warm",
        },
    }


def infer(args) -> dict[str, Any]:
    if not SESSION_ID.fullmatch(args.session_id):
        raise InputUnavailable("invalid_session_id", "session ID must be a canonical UUID")
    context, context_digest = read_context(args.authorization_context)
    events = read_events(sys.stdin, args.session_id, args.cutoff_sequence)
    return infer_events(args.scopeoracle_root, args.session_id, events, context, context_digest)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scopeoracle-root", type=Path, required=True)
    parser.add_argument("--authorization-context", type=Path, required=True)
    parser.add_argument("--session-id", required=True)
    parser.add_argument("--cutoff-sequence", type=int)
    args = parser.parse_args()
    try:
        print(json.dumps(infer(args), ensure_ascii=True, allow_nan=False, separators=(",", ":")))
    except InputUnavailable as error:
        print(json.dumps({"status": "unavailable", "reason": error.code}, separators=(",", ":")))
        raise SystemExit(2)
    except Exception as error:
        print(json.dumps({"status": "error", "reason": type(error).__name__}, separators=(",", ":")))
        raise SystemExit(1)


if __name__ == "__main__":
    main()
