'use strict';

function assessNativeSequence(records) {
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const groups = new Map();
  for (const record of records) {
    const source = typeof record?.source === 'string' ? record.source : 'unknown-source';
    const epoch = typeof record?.epoch === 'string' ? record.epoch : 'unknown-epoch';
    const key = `${source}\0${epoch}`;
    if (!groups.has(key)) groups.set(key, { source, epoch, records: [] });
    groups.get(key).records.push(record);
  }
  const epochs = [...groups.values()].map(group => {
    const native = group.records.map(record => record.native_sequence);
    const allKnown = native.length > 0 && native.every(Number.isSafeInteger);
    let continuity = allKnown ? 'CONTIGUOUS_NATIVE_SEQUENCE_OBSERVED' : 'UNKNOWN';
    if (allKnown) {
      const seen = new Set();
      for (let i = 0; i < native.length; i++) {
        if (seen.has(native[i])) { continuity = 'DUPLICATE_SEQUENCE'; break; }
        seen.add(native[i]);
        if (i > 0 && native[i] < native[i - 1]) { continuity = 'OUT_OF_ORDER'; break; }
        if (i > 0 && native[i] > native[i - 1] + 1) { continuity = 'SEQUENCE_GAP'; break; }
      }
    }
    const append = group.records.map(record => record.append_sequence);
    const appendOrder = append.length > 0 && append.every(Number.isSafeInteger) && append.every((value, index) => index === 0 || value === append[index - 1] + 1)
      ? 'CONTIGUOUS_APPEND_ORDER' : 'APPEND_ORDER_UNKNOWN_OR_NONCONTIGUOUS';
    return { source: group.source, epoch: group.epoch, native_continuity: continuity, append_order: appendOrder, observed_count: group.records.length };
  });
  const sources = new Map();
  for (const epoch of epochs) {
    if (!sources.has(epoch.source)) sources.set(epoch.source, new Set());
    sources.get(epoch.source).add(epoch.epoch);
  }
  return {
    epochs,
    reconnection_or_restart_present: [...sources.values()].some(values => values.size > 1),
    cross_source_ordering: 'NOT_COMPARABLE',
    source_completeness: 'NOT_ESTABLISHED_BY_SEQUENCE_OBSERVATIONS',
    duplicate_event_count_effect: 'NOT_INFERRED_FROM_SEQUENCE_ALONE'
  };
}

module.exports = { assessNativeSequence };
