#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { buildAllFixtureSpecs, expandFixtureSpec } = require('./fixtures');
const { ORACLE } = require('./oracle');

const outputPath = path.join(__dirname, 'fixtures', 'oracle-review-package.json');
const cards = buildAllFixtureSpecs().map(spec => {
  const expected = ORACLE[spec.fixture_id];
  const fixture = spec.fixture_kind ? spec : expandFixtureSpec(spec);
  const facts = expected.facts.map(({ eventIndex, predicates }) => ({
    event_id: fixture.events[eventIndex]?.event_id || null,
    event_index: eventIndex,
    expected_predicates: predicates
  }));
  return {
    fixture_id: spec.fixture_id,
    description: spec.description,
    input_kind: spec.fixture_kind || 'schema-faithful-synthetic-event-set',
    generated_event_count: fixture.preflight_event_count || fixture.event_generator?.count || (fixture.events || []).length,
    source_contract_ids: [...new Set((fixture.events || []).map(event => `${event.source.type}@${event.source.adapter_version}`))].sort(),
    event_headers: (fixture.events || []).map(event => ({
      event_id: event.event_id, source_type: event.source.type,
      adapter_version: event.source.adapter_version, schema_version: event.schema_version,
      event_type: event.event_type, session_id: event.session_id,
      native_session_id: event.native_session_id || null,
      connection_id: event.metadata?.connection_id || null,
      turn_id: event.correlation?.turn_id || null,
      item_id_present: Boolean(event.correlation?.item_id),
      tool_call_id_present: Boolean(event.correlation?.tool_call_id),
      collection_sequence_number: event.sequence_number,
      native_sequence_number: event.metadata?.native_sequence_number ?? null,
      capture: event.data_capture || null,
      observation_status: event.observation_status
    })),
    policy_premise: (fixture.policies || []).map(policy => ({ policy_id: policy.policy_id, version: policy.version, digest: policy.digest, authority: policy.authority })),
    coverage_premise: (fixture.coverage_assertions || []).map(row => ({ predicate: row.predicate, source_contract_id: row.source_contract_id, scope: row.scope, state: row.state, closed_world: row.closed_world, fields: row.fields, authority: row.assertion_authority, gaps: row.gaps, validity: row.validity })),
    expected_facts: facts,
    expected_results: expected.results,
    expected_parser_error: expected.parserError || null,
    expected_evidence: expected.expectedEvidence,
    forbidden_inferences: expected.forbiddenInferences
  };
});
const packageValue = {
  schema_version: 'phase-1.5-independent-oracle-review.v1',
  oracle_status: 'NOT_REVIEWED',
  authoring_note: 'Expected predicates, truth values, statuses, and evidence rules are declared in oracle.js without importing the adapter, evaluator, or replay output. A separate human review has not been performed.',
  reviewer: null,
  created_from: { fixture_spec_count: cards.length, oracle_file: 'oracle.js', source_registry: 'source-contracts.js' },
  cards
};
fs.writeFileSync(outputPath, JSON.stringify(packageValue, null, 2) + '\n');
process.stdout.write(`${outputPath} (${cards.length} cards; NOT_REVIEWED)\n`);
