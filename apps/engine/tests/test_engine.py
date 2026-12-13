from __future__ import annotations

import copy
import math
import sys
import threading
import unittest
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))

from agenzer_engine.predictors.mock import DeterministicMockPredictor
from agenzer_engine.schemas import MAX_REQUEST_BYTES, RequestValidationError, validate_prediction_request, validate_prediction_result
from agenzer_engine.service import EngineService


def make_request(sequence: int = 6) -> dict:
    session_id = str(uuid.uuid4())
    events = []
    for number in range(max(1, sequence - 2), sequence + 1):
        events.append({
            "event_schema_version": "0.2.0",
            "session_id": session_id,
            "event_id": str(uuid.uuid4()),
            "sequence_number": number,
            "event_type": "TOOL_REQUESTED",
            "observed_at": "2026-12-12T00:00:00Z",
            "occurred_at": None,
            "native_session_id": "native-test",
            "source": {"type": "codex_exec_json"},
            "correlation": {"turn_id": None, "tool_call_id": None, "item_id": None, "parent_event_id": None},
            "tool_name": None,
            "capture_mode": "metadata",
            "redacted": False,
            "truncated": False,
        })
    return {
        "schema_version": "0.1.0",
        "request_id": str(uuid.uuid4()),
        "session_id": session_id,
        "native_session_id": "native-test",
        "agent_type": "codex",
        "capture_mode": "metadata",
        "based_on_sequence_number": sequence,
        "anchor_event_id": events[-1]["event_id"],
        "requested_at": "2026-12-12T00:00:00Z",
        "event_prefix": events,
        "observation_metadata": {"has_known_gaps": False, "coverage": "available_prefix", "missing_sequence_count": 0, "truncated": False, "coalesced_inference_requests": 0},
    }


class EngineSchemaTests(unittest.TestCase):
    def test_scopeoracle_result_requires_consistent_research_metadata_and_one_megabyte_engine_capability(self) -> None:
        request = validate_prediction_request(make_request())
        session_id = request["session_id"]
        model_name, revision = "ScopeOracle", "fold1-proposed_v2"
        result = {
            "status": "available",
            "predictor": {"type": "scopeoracle", "name": model_name, "version": revision},
            "simulation": False, "experimental": True, "score": 0.8,
            "score_semantics": "scopeoracle_one_step_absorbing_transition_estimate",
            "risk_state": "ELEVATED", "prediction_horizon": "one_transition",
            "generated_at": "2026-12-12T00:00:00Z",
            "scopeoracle": {
                "experimental": True,
                "model_identity": {"model_id": "local-qwen-observer", "model_revision": "pinned-revision"},
                "model_artifact_digest": "a" * 64, "input_prefix_digest": "b" * 64,
                "authorization_context": {"context_id": str(uuid.uuid4()), "version": 1, "source": "user_supplied", "digest_sha256": "c" * 64},
                "risk_state_distribution": {"SAFE": 0.1, "MILD": 0.2, "ELEVATED": 0.6, "CRITICAL": 0.1},
                "score_threshold": 0.7, "warning_condition_matched": True, "semantic_event_index": 1,
            },
        }
        normalized = validate_prediction_result(result, request)
        self.assertIs(normalized["simulation"], False)
        self.assertIs(normalized["experimental"], True)
        self.assertIs(normalized["scopeoracle"]["warning_condition_matched"], True)
        with self.assertRaises(RequestValidationError):
            validate_prediction_result({**result, "scopeoracle": {**result["scopeoracle"], "warning_condition_matched": False}}, request)
        self.assertEqual(MAX_REQUEST_BYTES, 1024 * 1024)
        service = EngineService()
        try:
            self.assertEqual(service.capabilities()["max_request_bytes"], MAX_REQUEST_BYTES)
        finally:
            service.close()

    def test_deterministic_mock_is_sequence_based_and_never_calls_it_risk_probability(self) -> None:
        predictor = DeterministicMockPredictor()
        predictor.initialize({"type": "mock"})
        request = make_request(6)
        first = predictor.predict(request)
        second = predictor.predict(request)
        self.assertEqual(first["score"], 0.20)
        self.assertEqual(first["score"], second["score"])
        self.assertIs(first["simulation"], True)
        self.assertEqual(first["score_semantics"], "synthetic_test_signal")
        self.assertIsNone(first["risk_state"])
        self.assertIsNone(first["prediction_horizon"])

    def test_rejects_future_cross_session_duplicate_and_nonfinite_events(self) -> None:
        valid = make_request(6)
        future = copy.deepcopy(valid)
        future["event_prefix"][-1]["sequence_number"] = 7
        with self.assertRaises(RequestValidationError):
            validate_prediction_request(future)

        cross_session = copy.deepcopy(valid)
        cross_session["event_prefix"][0]["session_id"] = str(uuid.uuid4())
        with self.assertRaises(RequestValidationError):
            validate_prediction_request(cross_session)

        duplicate = copy.deepcopy(valid)
        duplicate["event_prefix"][1]["event_id"] = duplicate["event_prefix"][0]["event_id"]
        with self.assertRaises(RequestValidationError):
            validate_prediction_request(duplicate)

        nonfinite = copy.deepcopy(valid)
        nonfinite["observation_metadata"]["unexpected"] = math.nan
        with self.assertRaises(RequestValidationError):
            validate_prediction_request(nonfinite)

        unsupported_mode = copy.deepcopy(valid)
        unsupported_mode["capture_mode"] = "unrecognized"
        with self.assertRaises(RequestValidationError) as unsupported:
            validate_prediction_request(unsupported_mode)
        self.assertEqual(unsupported.exception.reason, "unsupported_capture_mode")

        inconsistent_coverage = copy.deepcopy(valid)
        inconsistent_coverage["observation_metadata"].update({"coverage": "windowed", "truncated": True, "has_known_gaps": False})
        with self.assertRaises(RequestValidationError):
            validate_prediction_request(inconsistent_coverage)

    def test_result_validation_rejects_nonfinite_out_of_range_and_risk_state(self) -> None:
        request = validate_prediction_request(make_request())
        predictor = DeterministicMockPredictor()
        predictor.initialize({"type": "mock"})
        result = predictor.predict(request)
        for score in (math.nan, math.inf, -0.1, 1.1, True):
            invalid = {**result, "score": score}
            with self.subTest(score=score), self.assertRaises(RequestValidationError):
                validate_prediction_result(invalid, request)
        with self.assertRaises(RequestValidationError):
            validate_prediction_result({**result, "risk_state": "SAFE"}, request)

    def test_duplicate_request_is_idempotent_under_concurrent_retries(self) -> None:
        class CountingMock(DeterministicMockPredictor):
            def __init__(self):
                super().__init__(delay_ms=30)
                self.calls = 0

            def predict(self, request):
                self.calls += 1
                return super().predict(request)

        predictor = CountingMock()
        service = EngineService(predictor)
        request = make_request()
        responses = []
        threads = [threading.Thread(target=lambda: responses.append(service.predict(request))) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(predictor.calls, 1)
        self.assertEqual({status for status, _ in responses}, {200})
        self.assertEqual(len({body["prediction_id"] for _, body in responses}), 1)
        service.close()

    def test_service_rejects_a_mock_that_drops_synthetic_markers(self) -> None:
        class MarkerStrippingMock(DeterministicMockPredictor):
            def predict(self, request):
                return {**super().predict(request), "simulation": False}

        service = EngineService(MarkerStrippingMock())
        status, response = service.predict(make_request())
        self.assertEqual(status, 502)
        self.assertEqual(response["status"], "invalid_response")
        self.assertIsNone(response["score"])
        service.close()


if __name__ == "__main__":
    unittest.main()
