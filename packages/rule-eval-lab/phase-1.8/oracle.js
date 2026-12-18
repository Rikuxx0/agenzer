'use strict';

// Authored from the Phase 1.8 mapping contract, independently of implementation output.
const P18_ORACLE = Object.freeze({
  statuses: Object.freeze({
    completed: Object.freeze({ event_type: 'TURN_COMPLETED', execution_status: 'COMPLETED', fact: 'EventObserved' }),
    failed: Object.freeze({ event_type: 'TURN_FAILED', execution_status: 'FAILED', fact: 'EventObserved' }),
    interrupted: Object.freeze({ event_type: 'TURN_INTERRUPTED', execution_status: 'INTERRUPTED', fact: 'EventObserved' }),
    unsupported: Object.freeze({ event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', fact: 'EventObserved' }),
    missing: Object.freeze({ event_type: 'TURN_STATUS_UNKNOWN', execution_status: 'UNKNOWN', fact: 'EventObserved' })
  }),
  invariants: Object.freeze({ heartbeat_predicates: Object.freeze(['EventObserved']), unknown_terminal_failure_fact_count: 0, heartbeat_tool_started_fact_count: 0, common_event_schema_version: '0.2.0', adapter_version: '0.2.0' }),
  legacy_ambiguous_status: 'AMBIGUOUS_LEGACY_EVENT',
  knownModelBCount: Object.freeze({ truth_value: 'FALSE', evaluation_status: 'EVALUATED' })
});

module.exports = { P18_ORACLE };
