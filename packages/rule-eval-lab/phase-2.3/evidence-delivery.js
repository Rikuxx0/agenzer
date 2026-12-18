'use strict';

const { Buffer } = require('node:buffer');
const { digest, stableStringify } = require('../canonical');

const DELIVERY_PROTOCOL_VERSION = 'bounded-evidence-delivery.v1';
const DELIVERY_LIMITS = Object.freeze({ maxPageBytes: 64 * 1024, maxTotalBytes: 1024 * 1024, maxPages: 64, maxRecords: 10000, maxReferences: 10000 });
const RECORD_TYPES = new Set(['EVENT', 'FACT', 'TRUST', 'COVERAGE', 'GAP', 'RULE_RESULT', 'POLICY', 'SOURCE_CONTRACT']);

function sealEvidenceRecord(record) {
  const body = { ...record };
  delete body.record_digest;
  return { ...body, record_digest: digest(body) };
}

function deliveryRecordsFromCountResult({ result, scope, sourceContractId, sourceContractVersion, collectorEpoch = 'synthetic-fixture-epoch', limits = {} }) {
  const maxRecords = Math.min(DELIVERY_LIMITS.maxRecords, limits.maxRecords ?? DELIVERY_LIMITS.maxRecords);
  const refs = result?.evidence_refs;
  if (!Array.isArray(refs) || refs.length * 3 + 3 > maxRecords) return { status: 'LIMIT_REACHED', reason: 'reference_resolution_record_budget', records: [] };
  const scoped = { ...scope, source_contract_id: sourceContractId, source_contract_version: sourceContractVersion, collector_epoch: collectorEpoch };
  const sourceId = `source:${sourceContractId}@${sourceContractVersion}`;
  const resultId = `result:${result.result_id}`;
  const coverageId = `coverage:${result.window_id}`;
  const records = [
    sealEvidenceRecord({ record_type: 'SOURCE_CONTRACT', record_id: sourceId, scope: scoped, references: [], payload: { source_contract_id: sourceContractId, source_contract_version: sourceContractVersion } }),
    sealEvidenceRecord({ record_type: 'COVERAGE', record_id: coverageId, scope: scoped, references: [{ record_id: resultId, record_type: 'RULE_RESULT' }], payload: result.coverage })
  ];
  for (const reference of refs) {
    const eventId = `event:${reference.event_id}`;
    const factId = `fact:${reference.fact_id}`;
    const trustId = `trust:${reference.event_id}`;
    const provenance = {
      predicate_id: reference.predicate_id || null,
      source_type: reference.source_type || scoped.source_type || null,
      source_contract_id: reference.source_contract_id || sourceContractId,
      source_contract_version: reference.source_contract_version || sourceContractVersion,
      operation_identity: reference.operation_identity || null,
      operation_key: reference.operation_key || null,
      evidence_role: reference.evidence_role || reference.role || null,
      derivation_rule_id: reference.derivation_rule_id || null,
      derivation_rule_version: reference.derivation_rule_version || null,
      event_type: reference.event_type || null,
      collection_sequence_number: reference.collection_sequence_number ?? null,
      observation_status: reference.observation_status || null,
      capture_coverage: reference.capture_coverage || null
    };
    records.push(sealEvidenceRecord({ record_type: 'EVENT', record_id: eventId, scope: scoped, references: [{ record_id: factId, record_type: 'FACT' }, { record_id: trustId, record_type: 'TRUST' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }], payload: { event_id: reference.event_id, event_type: provenance.event_type, collection_sequence_number: provenance.collection_sequence_number, observation_status: provenance.observation_status, capture_coverage: provenance.capture_coverage } }));
    records.push(sealEvidenceRecord({ record_type: 'FACT', record_id: factId, scope: scoped, references: [{ record_id: eventId, record_type: 'EVENT' }, { record_id: trustId, record_type: 'TRUST' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }, { record_id: resultId, record_type: 'RULE_RESULT' }], payload: { fact_id: reference.fact_id, predicate_id: provenance.predicate_id, source_type: provenance.source_type, source_contract_id: provenance.source_contract_id, source_contract_version: provenance.source_contract_version, operation_identity: provenance.operation_identity, operation_key: provenance.operation_key, evidence_role: provenance.evidence_role, derivation_rule_id: provenance.derivation_rule_id, derivation_rule_version: provenance.derivation_rule_version } }));
    records.push(sealEvidenceRecord({ record_type: 'TRUST', record_id: trustId, scope: scoped, references: [{ record_id: eventId, record_type: 'EVENT' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }], payload: { trust_domain: result.trust?.trust_domain || 'SYNTHETIC_TEST_ONLY', trust_status: reference.trust_status || 'SYNTHETIC_ASSUMED', event_integrity_status: reference.evidence_integrity_status || 'VERIFIED', source_authenticity: result.trust?.source_authenticity || 'UNVERIFIED', authenticity_claim: result.trust?.authenticity_claim === true } }));
  }
  if (records.length + 1 > maxRecords) return { status: 'LIMIT_REACHED', reason: 'record_count_limit', records: [] };
  records.push(sealEvidenceRecord({
    record_type: 'RULE_RESULT', record_id: resultId, scope: scoped,
    references: [...refs.map(reference => ({ record_id: `fact:${reference.fact_id}`, record_type: 'FACT' })), { record_id: coverageId, record_type: 'COVERAGE' }, { record_id: sourceId, record_type: 'SOURCE_CONTRACT' }],
    payload: {
      truth_value: result.truth_value, evaluation_status: result.evaluation_status,
      rule_id: result.rule_id, rule_version: result.rule_version,
      distinct_operation_count_lower_bound: result.distinct_operation_count_lower_bound ?? result.bindings?.operation_count_lower_bound?.value ?? null,
      operation_count_limit: result.operation_count_limit ?? null,
      policy_reference: result.policy_reference || null,
      completeness: result.completeness || null,
      trust_summary: result.trust || null,
      unresolved_conditions: result.unresolved_conditions || [], conflicts: result.conflicts || []
    }
  }));
  // Complete the coverage-to-result edge after the Rule Result record is defined.
  records[1] = sealEvidenceRecord({ ...records[1], references: [{ record_id: resultId, record_type: 'RULE_RESULT' }] });
  return { status: 'READY', records };
}

function validateReferenceGraph(records, limits = DELIVERY_LIMITS) {
  if (!Array.isArray(records) || records.length > limits.maxRecords) return { status: 'LIMIT_REACHED', reason: 'record_count_limit', resolved_references: 0 };
  const byId = new Map();
  let referenceCount = 0;
  for (const record of records) {
    if (!record || !RECORD_TYPES.has(record.record_type) || typeof record.record_id !== 'string' || !record.record_id || !record.scope || typeof record.scope.session_id !== 'string' || typeof record.scope.source_contract_id !== 'string' || typeof record.scope.source_contract_version !== 'string') return { status: 'INVALID', reason: 'record_identity_invalid', resolved_references: referenceCount };
    const body = { ...record };
    delete body.record_digest;
    if (record.record_digest !== digest(body)) return { status: 'INVALID', reason: 'record_digest_invalid', resolved_references: referenceCount };
    const previous = byId.get(record.record_id);
    if (previous) return { status: 'INVALID', reason: stableStringify(previous) === stableStringify(record) ? 'duplicate_record_id' : 'record_identity_conflict', resolved_references: referenceCount };
    byId.set(record.record_id, record);
  }
  for (const record of records) {
    if (record.references !== undefined && !Array.isArray(record.references)) return { status: 'INVALID', reason: 'references_not_array', resolved_references: referenceCount };
    for (const reference of record.references || []) {
      referenceCount++;
      if (referenceCount > limits.maxReferences) return { status: 'LIMIT_REACHED', reason: 'reference_count_limit', resolved_references: referenceCount };
      if (!reference || typeof reference.record_id !== 'string') return { status: 'INVALID', reason: 'reference_invalid', resolved_references: referenceCount };
      const target = byId.get(reference.record_id);
      if (!target) return { status: 'INVALID', reason: 'reference_missing', unresolved_reference: reference.record_id, resolved_references: referenceCount };
      if (reference.record_type && reference.record_type !== target.record_type) return { status: 'INVALID', reason: 'reference_type_mismatch', resolved_references: referenceCount };
      for (const key of ['session_id', 'source_contract_id', 'source_contract_version']) {
        if (target.scope[key] !== record.scope[key]) return { status: 'INVALID', reason: `cross_scope_reference:${key}`, resolved_references: referenceCount };
      }
      if (reference.collector_epoch && (target.scope.collector_epoch !== reference.collector_epoch || record.scope.collector_epoch !== reference.collector_epoch)) return { status: 'INVALID', reason: 'cross_epoch_reference', resolved_references: referenceCount };
    }
  }
  return { status: 'RESOLVED', resolved_references: referenceCount, record_count: records.length };
}

function pageWithoutDigest({ analysisId, windowId, resultId, pageIndex, pageType, records, previousPageDigest }) {
  return {
    delivery_protocol_version: DELIVERY_PROTOCOL_VERSION, analysis_id: analysisId, window_id: windowId, result_id: resultId,
    page_index: pageIndex, page_type: pageType, record_count: records.length, records,
    previous_page_digest: previousPageDigest
  };
}

function sealPage(data) {
  const base = pageWithoutDigest(data);
  let pageBytes = Buffer.byteLength(stableStringify(base), 'utf8');
  let page;
  for (let i = 0; i < 5; i++) {
    const withBytes = { ...base, page_bytes: pageBytes };
    const nextBytes = Buffer.byteLength(stableStringify(withBytes), 'utf8') + 80;
    if (nextBytes === pageBytes) break;
    pageBytes = nextBytes;
  }
  const unsigned = { ...base, page_bytes: pageBytes };
  page = { ...unsigned, page_digest: digest(unsigned) };
  page.page_bytes = Buffer.byteLength(stableStringify(page), 'utf8');
  // Digest authenticates the exact byte count too; compute once more after the stable size is known.
  const finalUnsigned = { ...page };
  delete finalUnsigned.page_digest;
  page.page_digest = digest(finalUnsigned);
  return page;
}

function makeEvidenceDelivery({ analysisId, windowId, resultId, records, pageType = 'EVIDENCE_PAGE', limits = {} }) {
  const caps = {
    maxPageBytes: Math.min(DELIVERY_LIMITS.maxPageBytes, limits.maxPageBytes ?? DELIVERY_LIMITS.maxPageBytes),
    maxTotalBytes: Math.min(DELIVERY_LIMITS.maxTotalBytes, limits.maxTotalBytes ?? DELIVERY_LIMITS.maxTotalBytes),
    maxPages: Math.min(DELIVERY_LIMITS.maxPages, limits.maxPages ?? DELIVERY_LIMITS.maxPages),
    maxRecords: Math.min(DELIVERY_LIMITS.maxRecords, limits.maxRecords ?? DELIVERY_LIMITS.maxRecords),
    maxReferences: Math.min(DELIVERY_LIMITS.maxReferences, limits.maxReferences ?? DELIVERY_LIMITS.maxReferences)
  };
  if ([analysisId, windowId, resultId].some(value => typeof value !== 'string' || !value)) return { status: 'INVALID', reason: 'delivery_identity_invalid', pages: [], manifest: null };
  const resolved = validateReferenceGraph(records, caps);
  if (resolved.status !== 'RESOLVED') return { status: resolved.status, reason: resolved.reason, pages: [], manifest: null, reference_resolution: resolved };
  const pages = [];
  let current = [];
  let previousPageDigest = null;
  let totalBytes = 0;
  const emit = () => {
    if (!current.length) return true;
    if (pages.length >= caps.maxPages) return false;
    const page = sealPage({ analysisId, windowId, resultId, pageIndex: pages.length, pageType, records: current, previousPageDigest });
    if (page.page_bytes > caps.maxPageBytes) return false;
    totalBytes += page.page_bytes;
    if (totalBytes > caps.maxTotalBytes) return false;
    pages.push(page);
    previousPageDigest = page.page_digest;
    current = [];
    return true;
  };
  for (const record of records) {
    const candidate = [...current, record];
    const page = sealPage({ analysisId, windowId, resultId, pageIndex: pages.length, pageType, records: candidate, previousPageDigest });
    if (page.page_bytes > caps.maxPageBytes) {
      if (!current.length || !emit()) return { status: 'LIMIT_REACHED', reason: 'page_or_total_output_limit', pages: [], manifest: null, attempted_records: records.length, caps };
      const single = sealPage({ analysisId, windowId, resultId, pageIndex: pages.length, pageType, records: [record], previousPageDigest });
      if (single.page_bytes > caps.maxPageBytes) return { status: 'LIMIT_REACHED', reason: 'single_record_exceeds_page_limit', pages: [], manifest: null, caps };
      current = [record];
    } else current = candidate;
  }
  if (!emit()) return { status: 'LIMIT_REACHED', reason: 'page_or_total_output_limit', pages: [], manifest: null, attempted_records: records.length, caps };
  const manifestBody = {
    delivery_protocol_version: DELIVERY_PROTOCOL_VERSION, analysis_id: analysisId, window_id: windowId, result_id: resultId,
    page_count: pages.length, record_count: records.length, total_bytes: totalBytes,
    total_references: resolved.resolved_references, page_digests: pages.map(page => page.page_digest), final_page_digest: pages.at(-1)?.page_digest || null,
    reference_resolution_status: 'RESOLVED'
  };
  const manifest = { ...manifestBody, manifest_digest: digest(manifestBody) };
  totalBytes += Buffer.byteLength(stableStringify(manifest), 'utf8');
  if (totalBytes > caps.maxTotalBytes) return { status: 'LIMIT_REACHED', reason: 'manifest_exceeds_total_output_limit', pages: [], manifest: null, caps };
  return { status: 'PRODUCER_COMPLETE', pages, manifest, total_bytes_including_manifest: totalBytes, consumer_receipt: 'NOT_IMPLEMENTED', reference_resolution: resolved, caps };
}

function verifyEvidenceDelivery(delivery, limits = {}) {
  const caps = {
    maxPageBytes: Math.min(DELIVERY_LIMITS.maxPageBytes, limits.maxPageBytes ?? DELIVERY_LIMITS.maxPageBytes),
    maxTotalBytes: Math.min(DELIVERY_LIMITS.maxTotalBytes, limits.maxTotalBytes ?? DELIVERY_LIMITS.maxTotalBytes),
    maxPages: Math.min(DELIVERY_LIMITS.maxPages, limits.maxPages ?? DELIVERY_LIMITS.maxPages),
    maxRecords: Math.min(DELIVERY_LIMITS.maxRecords, limits.maxRecords ?? DELIVERY_LIMITS.maxRecords),
    maxReferences: Math.min(DELIVERY_LIMITS.maxReferences, limits.maxReferences ?? DELIVERY_LIMITS.maxReferences)
  };
  if (!delivery || delivery.status !== 'PRODUCER_COMPLETE' || !Array.isArray(delivery.pages) || !delivery.manifest) return { status: 'INCOMPLETE', reason: 'missing_delivery_or_manifest' };
  if (delivery.pages.length > caps.maxPages) return { status: 'LIMIT_REACHED', reason: 'page_count_limit' };
  const records = [];
  let totalBytes = 0;
  let previous = null;
  for (let i = 0; i < delivery.pages.length; i++) {
    const page = delivery.pages[i];
    if (page.delivery_protocol_version !== DELIVERY_PROTOCOL_VERSION || page.analysis_id !== delivery.manifest.analysis_id || page.window_id !== delivery.manifest.window_id || page.result_id !== delivery.manifest.result_id || typeof page.page_type !== 'string') return { status: 'INVALID', reason: 'page_envelope_invalid' };
    if (page.page_index !== i || page.previous_page_digest !== previous) return { status: 'INVALID', reason: 'page_order_or_chain_invalid' };
    const unsigned = { ...page };
    delete unsigned.page_digest;
    if (page.page_digest !== digest(unsigned)) return { status: 'INVALID', reason: 'page_digest_invalid' };
    const actualBytes = Buffer.byteLength(stableStringify(page), 'utf8');
    if (actualBytes !== page.page_bytes || actualBytes > caps.maxPageBytes) return { status: 'INVALID', reason: 'page_byte_count_invalid' };
    if (page.record_count !== page.records?.length) return { status: 'INVALID', reason: 'page_record_count_invalid' };
    totalBytes += actualBytes;
    records.push(...page.records);
    previous = page.page_digest;
  }
  const manifest = delivery.manifest;
  const manifestBody = { ...manifest };
  delete manifestBody.manifest_digest;
  if (manifest.manifest_digest !== digest(manifestBody)) return { status: 'INVALID', reason: 'manifest_digest_invalid' };
  if (limits.expectedManifestDigest && limits.expectedManifestDigest !== manifest.manifest_digest) return { status: 'INVALID', reason: 'expected_manifest_digest_mismatch' };
  if (manifest.page_count !== delivery.pages.length || manifest.record_count !== records.length || stableStringify(manifest.page_digests) !== stableStringify(delivery.pages.map(page => page.page_digest)) || manifest.final_page_digest !== previous) return { status: 'INVALID', reason: 'manifest_content_invalid' };
  totalBytes += Buffer.byteLength(stableStringify(manifest), 'utf8');
  if (totalBytes > caps.maxTotalBytes) return { status: 'LIMIT_REACHED', reason: 'total_output_limit' };
  const references = validateReferenceGraph(records, caps);
  if (references.status !== 'RESOLVED') return { status: references.status, reason: references.reason, reference_resolution: references };
  if (manifest.reference_resolution_status !== 'RESOLVED' || manifest.total_references !== references.resolved_references || manifest.total_bytes !== totalBytes - Buffer.byteLength(stableStringify(manifest), 'utf8')) return { status: 'INVALID', reason: 'manifest_totals_invalid' };
  const expectedManifestVerified = typeof limits.expectedManifestDigest === 'string' && limits.expectedManifestDigest === manifest.manifest_digest;
  return {
    status: expectedManifestVerified ? 'VERIFIED' : 'SELF_CONSISTENT',
    producer_side_complete: true,
    delivery_complete: expectedManifestVerified,
    expected_manifest_verified: expectedManifestVerified,
    consumer_receipt: 'NOT_ESTABLISHED', page_count: delivery.pages.length,
    record_count: records.length, total_bytes: totalBytes, reference_resolution: references
  };
}

class EvidenceDeliveryReceiver {
  constructor({ analysisId, windowId, resultId, expectedManifestDigest, limits = {} }) {
    this.identity = { analysisId, windowId, resultId };
    this.expectedManifestDigest = expectedManifestDigest || null;
    this.limits = {
      maxPageBytes: Math.min(DELIVERY_LIMITS.maxPageBytes, limits.maxPageBytes ?? DELIVERY_LIMITS.maxPageBytes),
      maxTotalBytes: Math.min(DELIVERY_LIMITS.maxTotalBytes, limits.maxTotalBytes ?? DELIVERY_LIMITS.maxTotalBytes),
      maxPages: Math.min(DELIVERY_LIMITS.maxPages, limits.maxPages ?? DELIVERY_LIMITS.maxPages),
      maxRecords: Math.min(DELIVERY_LIMITS.maxRecords, limits.maxRecords ?? DELIVERY_LIMITS.maxRecords),
      maxReferences: Math.min(DELIVERY_LIMITS.maxReferences, limits.maxReferences ?? DELIVERY_LIMITS.maxReferences)
    };
    this.state = 'CREATED';
    this.pages = [];
    this.totalBytes = 0;
    this.manifest = null;
    this.error = null;
  }

  _stop(state, reason) { this.state = state; this.error = reason; return { state, reason }; }

  receivePage(page) {
    if (['COMPLETE', 'ABORTED', 'INVALID', 'LIMIT_REACHED'].includes(this.state)) return this._stop('INVALID', 'receiver_terminal');
    if (!page || page.delivery_protocol_version !== DELIVERY_PROTOCOL_VERSION || page.analysis_id !== this.identity.analysisId || page.window_id !== this.identity.windowId || page.result_id !== this.identity.resultId) return this._stop('INVALID', 'page_identity_invalid');
    if (this.pages.length >= this.limits.maxPages) return this._stop('LIMIT_REACHED', 'page_count_limit');
    if (page.page_index !== this.pages.length) return this._stop('INVALID', 'duplicate_missing_or_reordered_page');
    if (page.record_count !== page.records?.length) return this._stop('INVALID', 'page_record_count_invalid');
    const unsigned = { ...page };
    delete unsigned.page_digest;
    if (page.page_digest !== digest(unsigned)) return this._stop('INVALID', 'page_digest_invalid');
    const actualBytes = Buffer.byteLength(stableStringify(page), 'utf8');
    if (actualBytes !== page.page_bytes || actualBytes > this.limits.maxPageBytes) return this._stop('INVALID', 'page_byte_count_invalid');
    if (this.totalBytes + actualBytes > this.limits.maxTotalBytes) return this._stop('LIMIT_REACHED', 'total_output_limit');
    this.pages.push(page);
    this.totalBytes += actualBytes;
    this.state = this.pages.length === 1 ? 'OPEN' : 'SENDING';
    return { state: this.state, page_index: page.page_index, buffered_bytes: this.totalBytes };
  }

  receiveManifest(manifest) {
    if (['COMPLETE', 'ABORTED', 'INVALID', 'LIMIT_REACHED'].includes(this.state)) return this._stop('INVALID', 'receiver_terminal');
    this.state = 'AWAITING_FINALIZATION';
    this.manifest = manifest;
    const result = verifyEvidenceDelivery({ status: 'PRODUCER_COMPLETE', pages: this.pages, manifest }, { ...this.limits, expectedManifestDigest: this.expectedManifestDigest });
    if (result.status === 'LIMIT_REACHED') return this._stop('LIMIT_REACHED', result.reason);
    if (result.status !== 'VERIFIED') return this._stop('INVALID', result.reason || 'manifest_not_independently_verified');
    this.state = 'COMPLETE';
    return { state: this.state, result };
  }

  abort(reason = 'producer_abort') { return this._stop('ABORTED', reason); }
  cancel() { return this._stop('ABORTED', 'consumer_cancelled'); }
  timeout() { return this._stop('ABORTED', 'delivery_timeout'); }
  consumerFailure(reason = 'consumer_failure') { return this._stop('ABORTED', reason); }
}

module.exports = { DELIVERY_PROTOCOL_VERSION, DELIVERY_LIMITS, sealEvidenceRecord, deliveryRecordsFromCountResult, validateReferenceGraph, makeEvidenceDelivery, verifyEvidenceDelivery, EvidenceDeliveryReceiver };
