"""Deterministic synthetic predictor used to exercise the Engine contract."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any


# --- Explicitly synthetic predictor lifecycle and output ---
class DeterministicMockPredictor:
    """A fixed test signal. It does not inspect tool names or event contents."""

    name = "deterministic-mock"
    version = "0.1.0"
    schedule = (0.10, 0.20, 0.30, 0.80, 0.85, 0.20)

    def __init__(self, *, delay_ms: int = 0, fault: str | None = None) -> None:
        self.delay_ms = max(0, min(int(delay_ms), 30_000))
        self.fault = fault
        self.initialized = False

    def initialize(self, config: dict[str, Any]) -> None:
        if config.get("type", "mock") != "mock":
            raise ValueError("unsupported predictor type")
        self.initialized = True

    def capabilities(self) -> dict[str, Any]:
        return {
            "type": "mock",
            "name": self.name,
            "version": self.version,
            "supported_event_schema_versions": ["0.2.0"],
            "supported_capture_modes": ["metadata", "detailed"],
            "required_fields": ["session_id", "event_id", "sequence_number", "event_type"],
            "max_input_events": 128,
            "stateful": False,
            "output_semantics": "synthetic_test_signal",
            "simulation": True,
        }

    def health(self) -> dict[str, Any]:
        return {"initialized": self.initialized, "simulation": True}

    def predict(self, request: dict[str, Any]) -> dict[str, Any]:
        if not self.initialized:
            raise RuntimeError("predictor is not initialized")
        if self.fault == "unavailable":
            raise RuntimeError("mock predictor unavailable (test fault)")
        if self.delay_ms:
            import time
            time.sleep(self.delay_ms / 1000)
        if self.fault == "timeout":
            time.sleep(30)
        sequence = request["based_on_sequence_number"]
        score = self.schedule[(sequence - 1) % len(self.schedule)]
        if self.fault == "invalid_score":
            score = float("nan")
        if self.fault == "invalid_type":
            return {"score": "0.8"}
        return {
            "status": "available",
            "predictor": {"type": "mock", "name": self.name, "version": self.version},
            "simulation": True,
            "score": score,
            "score_semantics": "synthetic_test_signal",
            "risk_state": None,
            "prediction_horizon": None,
            "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        }

    def close(self) -> None:
        self.initialized = False
