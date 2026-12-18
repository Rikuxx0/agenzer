'use strict';

const { getContractById } = require('../phase-1.5/source-contracts');

function assessIncrementalApproval({ sourceContractId, request = null, response = null, operation = null } = {}) {
  const contract = getContractById(sourceContractId);
  if (!contract) return { status: 'UNSUPPORTED', truth_value: 'UNKNOWN', reason: 'source_contract_unknown' };
  const nativeOrder = contract.ordering_guarantees?.native_sequence === true;
  const hasExactLink = Boolean(request?.request_id && response?.request_id === request.request_id && response?.operation_key && operation?.operation_key === response.operation_key);
  const completePolicyFields = Boolean(response?.policy_id && response?.policy_version && response?.channel && response?.actor_id && response?.decision);
  if (!nativeOrder) return { status: 'UNSUPPORTED', truth_value: 'UNKNOWN', reason: 'contract_does_not_guarantee_native_causal_order', collection_order_used_as_causality: false };
  if (!hasExactLink || !completePolicyFields) return { status: 'UNSUPPORTED', truth_value: 'UNKNOWN', reason: 'exact_authorized_operation_linkage_contract_missing', collection_order_used_as_causality: false };
  if (request.session_id !== operation?.session_id || request.source_contract_id !== operation?.source_contract_id || request.epoch_id !== operation?.epoch_id) return { status: 'UNKNOWN', truth_value: 'UNKNOWN', reason: 'approval_scope_or_epoch_mismatch', collection_order_used_as_causality: false };
  return { status: 'UNSUPPORTED', truth_value: 'UNKNOWN', reason: 'production_approval_authority_not_established', collection_order_used_as_causality: false };
}

module.exports = { assessIncrementalApproval };
