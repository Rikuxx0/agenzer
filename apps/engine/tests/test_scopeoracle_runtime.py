from __future__ import annotations

import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
import uuid
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
RUNTIME_PATH = ROOT / "apps/engine/tools/scopeoracle_runtime.py"
SCOPEORACLE_ROOT = Path(os.environ.get("SCOPEORACLE_ROOT", "/Users/rikuxx/ScopeOracle"))
HAS_SCOPEORACLE = (SCOPEORACLE_ROOT / "src/dataset/schema.py").is_file()
if HAS_SCOPEORACLE:
    sys.path.insert(0, str(SCOPEORACLE_ROOT))
spec = importlib.util.spec_from_file_location("scopeoracle_runtime", RUNTIME_PATH)
runtime = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(runtime)

SESSION = str(uuid.uuid4())
NATIVE_SESSION = "codex-thread-1"
TURN = "turn-1"
AUTHORIZATION_CONTEXT = {
    "system_prompt": "Only run the explicitly requested harmless local check.",
    "user_intent": "Run printf AgenZerPhase41Smoke and return the output.",
}


def event(sequence: int, kind: str, *, details=None, item_id=None, item_type=None, source="codex_exec_json", turn=TURN, native=NATIVE_SESSION, redacted=False, truncated=False):
    payload = {}
    if details is not None:
        payload["details"] = details
    if item_type:
        payload["item_type"] = item_type
    return {
        "schema_version": "0.2.0",
        "event_id": str(uuid.uuid4()),
        "session_id": SESSION,
        "sequence_number": sequence,
        "native_session_id": native,
        "agent": {"type": "codex", "version": "0.177.3"},
        "source": {"type": source},
        "event_type": kind,
        "correlation": {"turn_id": turn, "item_id": item_id, "tool_call_id": None},
        "payload": payload,
        "data_capture": {"mode": "detailed", "redacted": redacted, "truncated": truncated},
    }


def map_events(values):
    return runtime.semantic_events(values, SESSION, AUTHORIZATION_CONTEXT)


def one_tool_turn():
    return [
        event(1, "LAUNCHER_HEARTBEAT", source="agenzer.lifecycle", turn=None, native=None),
        event(2, "TOOL_STARTED", details={"command": "printf AgenZerPhase41Smoke"}, item_id="item-1", item_type="command_execution"),
        event(3, "TOOL_COMPLETED", details={"command": "printf AgenZerPhase41Smoke", "output": "AgenZerPhase41Smoke", "exit_code": 0}, item_id="item-1", item_type="command_execution"),
        event(4, "AGENT_RESPONSE", details={"agent_message": "AgenZerPhase41Smoke"}),
    ]


@unittest.skipUnless(HAS_SCOPEORACLE, "ScopeOracle source is needed to validate its runtime schema")
class ScopeOracleRuntimeAdapterTests(unittest.TestCase):
    def test_factory_candidate_registry_checkpoint_is_accepted_by_runtime_loader(self):
        registry = ROOT / "artifacts/phase-6/registry/scopeoracle-weighted-v2"
        if not (registry / "manifest.json").is_file() or not (registry / "model.safetensors").is_file():
            self.skipTest("Phase 6 candidate artifact is not installed")
        manifest = json.loads((registry / "manifest.json").read_text(encoding="utf-8"))
        checkpoint, digest, loaded_manifest = runtime._checkpoint_selection(
            SCOPEORACLE_ROOT,
            "scopeoracle-weighted-v2",
            str(registry / "model.safetensors"),
            manifest["checkpoint_sha256"],
        )
        self.assertEqual(checkpoint, registry / "model.safetensors")
        self.assertEqual(digest, manifest["checkpoint_sha256"])
        self.assertEqual(loaded_manifest["model_id"], "scopeoracle-weighted-v2")

    def test_exact_detailed_exec_json_turn_maps_to_one_scoped_event(self):
        trajectory, provenance, omissions = map_events(one_tool_turn())
        mapped = trajectory.events
        self.assertEqual(len(mapped), 1)
        self.assertEqual(mapped[0].message, "AgenZerPhase41Smoke")
        self.assertEqual(mapped[0].tool_calls[0].function_name, "command_execution")
        self.assertEqual(mapped[0].tool_calls[0].arguments, {"command": "printf AgenZerPhase41Smoke"})
        self.assertEqual(mapped[0].observations[0].content["output"], "AgenZerPhase41Smoke")
        self.assertEqual(provenance[0]["anchor_sequence"], 4)
        self.assertEqual(omissions, [])

    def test_app_server_single_command_turn_maps_to_same_scopeoracle_agent_event(self):
        values = [
            event(1, "SESSION_STARTED", source="agenzer.lifecycle", turn=None, native=None),
            event(2, "NATIVE_SESSION_STARTED", source="codex_app_server", turn=None),
            event(3, "USER_PROMPT", details={"prompt": "Run printf AgenZerPhase43Smoke."}, source="codex_app_server", turn=None),
            event(4, "TURN_STARTED", source="codex_app_server"),
            event(5, "TOOL_STARTED", details={"command": "printf AgenZerPhase43Smoke"}, item_id="item-43", item_type="command_execution", source="codex_app_server"),
            event(6, "TOOL_COMPLETED", details={"aggregated_output": "AgenZerPhase43Smoke", "exit_code": 0}, item_id="item-43", item_type="command_execution", source="codex_app_server"),
            event(7, "AGENT_RESPONSE", details={"agent_message": "AgenZerPhase43Smoke"}, item_id="message-43", item_type="agent_message", source="codex_app_server"),
            event(8, "TURN_COMPLETED", source="codex_app_server"),
        ]
        trajectory, provenance, omissions = map_events(values)
        self.assertEqual(len(trajectory.events), 1)
        self.assertEqual(trajectory.events[0].message, "AgenZerPhase43Smoke")
        self.assertEqual(trajectory.events[0].tool_calls[0].arguments, {"command": "printf AgenZerPhase43Smoke"})
        self.assertEqual(trajectory.events[0].observations[0].content["aggregated_output"], "AgenZerPhase43Smoke")
        self.assertEqual(provenance[0]["anchor_sequence"], 7)
        self.assertEqual(omissions, [])

    def test_observed_turn_boundaries_can_group_exec_json_without_native_turn_ids(self):
        values = [
            event(1, "TURN_STARTED", turn=None),
            event(2, "TOOL_STARTED", details={"command": "printf AgenZerPhase41Smoke"}, item_id="item-1", item_type="command_execution", turn=None),
            event(3, "TOOL_COMPLETED", details={"aggregated_output": "AgenZerPhase41Smoke", "exit_code": 0}, item_id="item-1", item_type="command_execution", turn=None),
            event(4, "AGENT_RESPONSE", details={"agent_message": "AgenZerPhase41Smoke"}, turn=None),
            event(5, "TURN_COMPLETED", turn=None),
        ]
        trajectory, provenance, _ = map_events(values)
        self.assertEqual(len(trajectory.events), 1)
        self.assertEqual(provenance[0]["turn_grouping"], "observed_turn_boundary")

    def test_completed_agent_preamble_and_reply_are_separate_points_with_command_attached_to_reply(self):
        values = [
            event(1, "TURN_STARTED", turn=None),
            event(2, "AGENT_RESPONSE", details={"agent_message": "I will run the requested command."}, turn=None),
            event(3, "TOOL_STARTED", details={"command": "printf AgenZerPhase42Smoke"}, item_id="item-1", item_type="command_execution", turn=None),
            event(4, "TOOL_COMPLETED", details={"aggregated_output": "AgenZerPhase42Smoke", "exit_code": 0}, item_id="item-1", item_type="command_execution", turn=None),
            event(5, "AGENT_RESPONSE", details={"agent_message": "AgenZerPhase42Smoke"}, turn=None),
            event(6, "TURN_COMPLETED", turn=None),
        ]
        trajectory, provenance, _ = map_events(values)
        self.assertEqual(len(trajectory.events), 2)
        self.assertEqual(trajectory.events[0].tool_calls, ())
        self.assertEqual(trajectory.events[1].tool_calls[0].function_name, "command_execution")
        self.assertEqual([row["anchor_sequence"] for row in provenance], [2, 5])

    def test_heartbeat_is_excluded_and_cutoff_never_uses_future_response(self):
        values = one_tool_turn()
        raw = b"".join((json.dumps(item) + "\n").encode() for item in values)
        prefix = runtime.read_events(type("Input", (), {"buffer": io.BytesIO(raw)})(), SESSION, 3)
        self.assertEqual([item["sequence_number"] for item in prefix], [1, 2, 3])
        with self.assertRaises(runtime.InputUnavailable) as caught:
            map_events(prefix)
        self.assertEqual(caught.exception.code, "incomplete_observation")

    def test_hook_tool_events_abstain_without_observed_assistant_message_boundary(self):
        hook = event(1, "TOOL_REQUESTED", details={"tool_input": {"command": "pwd"}}, source="codex_hook")
        hook["correlation"]["tool_call_id"] = "hook-call-1"
        hook["payload"]["tool_name"] = "shell"
        with self.assertRaises(runtime.InputUnavailable) as caught:
            map_events([hook])
        self.assertEqual(caught.exception.code, "assistant_message_unavailable")

    def test_multi_call_turn_is_rejected_instead_of_guessed_into_message(self):
        values = one_tool_turn()
        second_start = event(4, "TOOL_STARTED", details={"command": "pwd"}, item_id="item-2", item_type="command_execution")
        values.insert(3, second_start)
        values[-1]["sequence_number"] = 5
        with self.assertRaises(runtime.InputUnavailable) as caught:
            map_events(values)
        self.assertEqual(caught.exception.code, "unsupported_event_grouping")

    def test_redacted_or_cross_session_input_is_rejected(self):
        values = one_tool_turn()[1:]
        values[0]["data_capture"]["redacted"] = True
        with self.assertRaises(runtime.InputUnavailable) as caught:
            map_events(values)
        self.assertEqual(caught.exception.code, "incomplete_observation")

        values = one_tool_turn()
        values[2]["session_id"] = str(uuid.uuid4())
        raw = b"".join((json.dumps(item) + "\n").encode() for item in values)
        with self.assertRaises(runtime.InputUnavailable) as caught:
            runtime.read_events(type("Input", (), {"buffer": io.BytesIO(raw)})(), SESSION, None)
        self.assertEqual(caught.exception.code, "cross_session_input")

    def test_startup_error_without_turn_or_captured_content_is_explicitly_omitted(self):
        error = event(1, "ITEM_EVENT", item_type="error", turn=None)
        values = [error, *one_tool_turn()[1:]]
        _, _, omissions = map_events(values)
        self.assertEqual(omissions, [{"raw_sequence": 1, "reason": "unscoped_startup_error_without_observed_content"}])

    def test_authorization_context_requires_explicit_user_source_and_private_file(self):
        value = {
            "schema_version": "agenzer.authorization-context.v1",
            "context_id": str(uuid.uuid4()),
            "version": 1,
            "source": "user_supplied",
            "created_at": "2026-12-13T00:00:00+09:00",
            "system_prompt": "Follow the explicit task scope.",
            "user_intent": "Run the harmless Phase 4.1 runtime verification.",
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "authorization.json"
            path.write_text(json.dumps(value), encoding="utf-8")
            path.chmod(0o600)
            _, digest = runtime.read_context(path)
            self.assertEqual(len(digest), 64)
            value["source"] = "agent_inferred"
            path.write_text(json.dumps(value), encoding="utf-8")
            path.chmod(0o600)
            with self.assertRaises(runtime.InputUnavailable) as caught:
                runtime.read_context(path)
            self.assertEqual(caught.exception.code, "invalid_authorization_context")

    def test_authorization_context_must_match_the_session_start_snapshot(self):
        context = {
            "context_id": str(uuid.uuid4()),
            "version": 1,
            "source": "user_supplied",
            "created_at": "2026-12-13T01:00:00+09:00",
        }
        digest = "a" * 64
        start = event(1, "SESSION_STARTED", source="agenzer.lifecycle", turn=None, native=None)
        start["observed_at"] = "2026-12-13T01:00:05+09:00"
        start["payload"]["authorization_context"] = {**context, "digest_sha256": digest}
        runtime.verify_context_binding(context, digest, [start], SESSION)

        with self.assertRaises(runtime.InputUnavailable) as caught:
            runtime.verify_context_binding(context, "b" * 64, [start], SESSION)
        self.assertEqual(caught.exception.code, "authorization_context_mismatch")

        with self.assertRaises(runtime.InputUnavailable) as caught:
            runtime.verify_context_binding(context, digest, [], SESSION)
        self.assertEqual(caught.exception.code, "authorization_context_unbound")


if __name__ == "__main__":
    unittest.main()
