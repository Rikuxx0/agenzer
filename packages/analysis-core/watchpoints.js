'use strict';
function evaluateWatchpoints(event, rules = []) {
  return rules.filter(rule => {
    if (!rule || typeof rule.id !== 'string') return false;
    if (rule.event_type && event.event_type !== rule.event_type) return false;
    if (rule.source && event.source?.type !== rule.source) return false;
    if (rule.tool_name && event.payload?.tool_name !== rule.tool_name) return false;
    if (rule.literal && !JSON.stringify(event.payload || {}).includes(String(rule.literal))) return false;
    return true;
  }).map(rule => ({ rule_id: rule.id, event_id: event.event_id || null, effect: 'OBSERVATION_HIGHLIGHT_ONLY', observation_status: 'OBSERVED' }));
}
module.exports = { evaluateWatchpoints };
