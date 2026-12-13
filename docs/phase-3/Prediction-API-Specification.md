# Phase 3 Prediction API and Record Specification

## Transport and authentication

The API is HTTP/1.1 over the Engine's Unix-domain socket, not a network listener. Every request, including health checks, requires `Authorization: Bearer <runtime token>`. The token is read from a same-user 0600 runtime file and is never placed in a URL or log. `Origin` and transfer-encoding requests are rejected. The server caps content length before reading the body and rejects non-JSON input and non-finite JSON constants.

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /v1/health` | Engine, Predictor, and model-loaded status |
| `GET /v1/capabilities` | Versioned schema, Predictor capability, local-only limits |
| `GET /v1/models` | Empty model list and explicit no-learned-model note |
| `POST /v1/predict` | Validate prefix and invoke the configured Predictor |
| `POST /v1/shutdown` | Authenticated graceful shutdown used by the manager |

## Request

Schema version is `0.1.0`; event schema is `0.2.0`. Required identity fields are `request_id`, AgenZer `session_id`, `anchor_event_id`, and positive safe `based_on_sequence_number`. The final event must match the anchor ID and sequence. Each input event must belong to the same session, have a unique UUID and strictly increasing sequence, and not exceed the anchor. Capture mode, timestamps, correlation identifiers, source type, and redacted/truncated flags are validated.

Only allowlisted metadata is transferred: IDs, sequence, event type, timestamps, native session ID, source type, correlation IDs, tool name, capture mode, and redaction/truncation flags. Event detail/prompt/command/output fields are absent. Observation metadata carries coverage, missing sequence count, known gaps, truncation, and coalesced requests.

## Response

Successful responses identify request, session, anchor, anchor observation time, sequence, exact input event IDs/range, coverage, Predictor/version, simulation flag, score semantics, and generated/received times. For the mock, every response has:

```json
{
  "status": "available",
  "predictor": { "type": "mock", "name": "deterministic-mock", "version": "0.1.0" },
  "simulation": true,
  "score_semantics": "synthetic_test_signal",
  "risk_state": null,
  "prediction_horizon": null
}
```

The fixed score schedule uses the anchor sequence: 1→0.10, 2→0.20, 3→0.30, 4→0.80, 5→0.85, 6→0.20, then repeats. The mock does not inspect event contents. These values only exercise history and alert plumbing; they are not calibrated probabilities or security classifications.

Invalid/unavailable results use a reason status and `score: null`; zero is never used to represent unavailable. Request validation distinguishes `invalid_input`, `incompatible_schema`, `insufficient_observations`, and `unsupported_capture_mode`; predictor and transport errors are recorded separately by the Connector.

## Persistence

Prediction and alert JSONL live at `<store>/predictions/<session-uuid>.jsonl` and `<store>/alerts/<session-uuid>.jsonl`, under 0700 directories with 0600 files. Prediction rows retain the input event IDs/range and anchor. They do not duplicate event payloads. Alert status transitions append rows keyed by alert ID. Session deletion removes only the matching event/sequence/prediction/alert files; history reads are bounded to 100 MiB per session.

