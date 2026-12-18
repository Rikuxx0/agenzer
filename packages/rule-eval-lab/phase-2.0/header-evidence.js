'use strict';

function classifyStringField(object, key, { nullable = false, nonEmpty = false } = {}) {
  if (!object || typeof object !== 'object' || Array.isArray(object) || !Object.hasOwn(object, key)) return 'MISSING';
  const value = object[key];
  if (value === null) return nullable ? 'PRESENT_NULL' : 'WRONG_TYPE';
  if (typeof value !== 'string') return 'WRONG_TYPE';
  if (nonEmpty && value.length === 0) return 'PRESENT_EMPTY';
  return 'PRESENT_VALUE';
}

function assessEventHeaders(event) {
  const agentVersion = classifyStringField(event?.agent, 'version', { nullable: true });
  const nativeEventId = classifyStringField(event?.source, 'native_event_id', { nullable: true });
  const adapterVersion = classifyStringField(event?.source, 'adapter_version', { nonEmpty: true });
  const nativeSessionId = classifyStringField(event, 'native_session_id', { nullable: true, nonEmpty: true });
  const connectionId = classifyStringField(event?.metadata, 'connection_id', { nonEmpty: true });
  const turnId = classifyStringField(event?.correlation, 'turn_id', { nullable: true, nonEmpty: true });
  const requiredSchemaFieldsValid = !['MISSING', 'WRONG_TYPE'].includes(agentVersion) && !['MISSING', 'WRONG_TYPE'].includes(nativeEventId);
  const sourceContractVersionPresent = adapterVersion === 'PRESENT_VALUE';
  const threadIdentityUsable = nativeSessionId === 'PRESENT_VALUE' && connectionId === 'PRESENT_VALUE';
  const turnIdentityUsable = threadIdentityUsable && turnId === 'PRESENT_VALUE';
  return {
    schema_required: { agent_version: agentVersion, native_event_id: nativeEventId },
    contract_required: { adapter_version: adapterVersion },
    identity: { native_session_id: nativeSessionId, connection_id: connectionId, turn_id: turnId },
    required_schema_fields_valid: requiredSchemaFieldsValid,
    source_contract_version_present: sourceContractVersionPresent,
    thread_identity: threadIdentityUsable ? 'USABLE' : 'UNRESOLVED',
    turn_identity: turnIdentityUsable ? 'USABLE' : 'UNRESOLVED',
    authority: 'NOT_ESTABLISHED_BY_HEADER_SHAPE'
  };
}

module.exports = { classifyStringField, assessEventHeaders };
