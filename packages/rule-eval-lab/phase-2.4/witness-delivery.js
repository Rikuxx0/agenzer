'use strict';

const { digest } = require('../canonical');
const { sealEvidenceRecord, makeEvidenceDelivery, verifyEvidenceDelivery } = require('../phase-2.3/evidence-delivery');

function makeWitnessDelivery(witness, verification, limits = {}) {
  if (!witness || verification?.status !== 'VERIFIED_WITHIN_SYNTHETIC_CONTRACT') return { status: 'INCOMPLETE', reason: 'verified_witness_required', pages: [], manifest: null };
  const first = witness.operation_evidence[0];
  const baseScope = {
    session_id: witness.scope.session_id,
    source_contract_id: first.source_contract_id,
    source_contract_version: first.source_contract_version,
    collector_epoch: first.collector_epoch
  };
  const sourceId = `source:${baseScope.source_contract_id}@${baseScope.source_contract_version}`;
  const coverageId = `coverage:${witness.window.window_id}`;
  const resultId = `result:witness:${witness.digest.slice(0, 24)}`;
  const records = [
    sealEvidenceRecord({ record_type: 'SOURCE_CONTRACT', record_id: sourceId, scope: baseScope, references: [], payload: { source_contract_id: baseScope.source_contract_id, source_contract_version: baseScope.source_contract_version } }),
    sealEvidenceRecord({ record_type: 'COVERAGE', record_id: coverageId, scope: baseScope, references: [{ record_id: resultId, record_type: 'RULE_RESULT' }], payload: witness.coverage_context })
  ];
  const ruleReferences = [];
  for (const item of witness.operation_evidence) {
    const scope = { ...baseScope, collector_epoch: item.collector_epoch };
    const eventId = `event:${item.event_reference}`;
    const factId = `fact:${item.fact_reference}`;
    const trustId = `trust:${item.event_reference}`;
    ruleReferences.push({ record_id: factId, record_type: 'FACT' });
    records.push(sealEvidenceRecord({
      record_type: 'EVENT', record_id: eventId, scope,
      references: [{ record_id: factId, record_type: 'FACT' }, { record_id: trustId, record_type: 'TRUST' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }],
      payload: { event_id: item.event_reference, event_type: item.evidence.event_type, collection_sequence_number: item.evidence.collection_sequence_number, observation_status: item.evidence.observation_status }
    }));
    records.push(sealEvidenceRecord({
      record_type: 'FACT', record_id: factId, scope,
      references: [{ record_id: eventId, record_type: 'EVENT' }, { record_id: trustId, record_type: 'TRUST' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }, { record_id: resultId, record_type: 'RULE_RESULT' }],
      payload: { fact_id: item.fact_reference, predicate_id: item.provenance.predicate_id, operation_key: item.operation_key, evidence_digest: item.evidence_digest, derivation_rule_id: item.provenance.derivation_rule_id, derivation_rule_version: item.provenance.derivation_rule_version }
    }));
    records.push(sealEvidenceRecord({
      record_type: 'TRUST', record_id: trustId, scope,
      references: [{ record_id: eventId, record_type: 'EVENT' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }],
      payload: { trust_domain: 'SYNTHETIC_TEST_ONLY', trust_status: item.evidence.trust_status, event_integrity_status: item.evidence.evidence_integrity_status, source_authenticity: 'UNVERIFIED', authentication_claim: false }
    }));
  }
  records.push(sealEvidenceRecord({
    record_type: 'RULE_RESULT', record_id: resultId, scope: baseScope,
    references: [...ruleReferences, { record_id: coverageId, record_type: 'COVERAGE' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }],
    payload: {
      witness_contract_version: witness.witness_contract_version,
      witness_digest: witness.digest,
      verification_status: verification.status,
      rule: witness.rule,
      predicate: witness.predicate,
      claim: witness.claim,
      operation_ids: witness.operation_evidence.map(item => item.stable_operation_identity),
      evidence_references: witness.operation_evidence.map(item => ({ event_id: item.event_reference, fact_id: item.fact_reference, evidence_digest: item.evidence_digest })),
      trust_references: witness.trust_references,
      coverage_context: witness.coverage_context,
      resource_usage: witness.resource_usage,
      completeness: witness.completeness,
      delivery_completeness: 'PENDING_MANIFEST_VERIFICATION'
    }
  }));
  records[1] = sealEvidenceRecord({ ...records[1], references: [{ record_id: resultId, record_type: 'RULE_RESULT' }] });
  const delivery = makeEvidenceDelivery({
    analysisId: `analysis:${witness.window.window_id}`,
    windowId: witness.window.window_id,
    resultId,
    records,
    pageType: 'WITNESS_EVIDENCE_PAGE',
    limits
  });
  if (delivery.status !== 'PRODUCER_COMPLETE') return delivery;
  const consumerVerification = verifyEvidenceDelivery(delivery, { ...limits, expectedManifestDigest: delivery.manifest.manifest_digest });
  return {
    ...delivery,
    witness_delivery_status: consumerVerification.status,
    delivery_complete: consumerVerification.status === 'VERIFIED' && consumerVerification.delivery_complete === true,
    consumer_receipt: 'NOT_ESTABLISHED',
    verification: consumerVerification
  };
}

module.exports = { makeWitnessDelivery };
