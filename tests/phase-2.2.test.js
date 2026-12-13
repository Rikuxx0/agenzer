const test = require('node:test');
const assert = require('node:assert/strict');
const en = require('../apps/debugger/public/i18n/en.mjs').default;
const ja = require('../apps/debugger/public/i18n/ja.mjs').default;
const i18n = require('../apps/debugger/public/i18n/index.mjs');

test('English and Japanese dictionaries cover the same UI and status keys', () => {
  assert.deepEqual(Object.keys(ja).sort(), Object.keys(en).sort());
  for (const [key, value] of Object.entries(ja)) {
    assert.equal(typeof value, 'string', key);
    assert.notEqual(value, key, key);
  }
});

test('event display labels are localized and unknown event types use a safe fallback', () => {
  assert.equal(i18n.eventLabel('SESSION_STARTED', 'ja'), '監視セッション開始');
  assert.equal(i18n.eventLabel('APPROVAL_REQUESTED', 'ja'), '認可の確認要求');
  assert.equal(i18n.eventLabel('FUTURE_EVENT_TYPE', 'ja'), '不明なイベント');
  assert.equal(i18n.eventLabel('FUTURE_EVENT_TYPE', 'en'), 'Unknown event');
});

test('every event type emitted or normalized by the current monitor has a Japanese display label', () => {
  const eventTypes = [
    'SESSION_STARTED', 'MONITOR_STARTED', 'AGENT_PROCESS_STARTED', 'NATIVE_SESSION_STARTED',
    'USER_PROMPT', 'TOOL_REQUESTED', 'TOOL_STARTED', 'TOOL_COMPLETED', 'TOOL_FAILED',
    'AGENT_RESPONSE', 'APPROVAL_REQUESTED', 'NATIVE_SESSION_ENDED', 'AGENT_PROCESS_EXITED',
    'MONITOR_STOPPED', 'MONITORING_DEGRADED', 'LAUNCHER_HEARTBEAT', 'MONITOR_HEARTBEAT',
    'SESSION_FAILED', 'AGENT_PROCESS_FAILED', 'TURN_STARTED', 'TURN_COMPLETED', 'TURN_FAILED',
    'ITEM_EVENT', 'UNKNOWN'
  ];
  for (const type of eventTypes) {
    if (type === 'UNKNOWN') assert.equal(i18n.eventLabel(type, 'ja'), '不明なイベント');
    else assert.notEqual(i18n.eventLabel(type, 'ja'), '不明なイベント', type);
  }
});

test('tool completion wording reports observation without implying success', () => {
  const event = { event_type: 'TOOL_COMPLETED', payload: { tool_name: 'Bash' } };
  const before = structuredClone(event);
  assert.equal(i18n.eventDisplay(event, 'ja'), 'Bashの実行終了を観測');
  assert.deepEqual(event, before);
  assert.match(i18n.eventDisplay(event, 'en'), /completion observed/i);
});

test('status labels distinguish unknown execution, authorization and monitor states', () => {
  assert.equal(i18n.statusLabel('UNKNOWN', 'authorization', 'ja'), '判定不能');
  assert.equal(i18n.statusLabel('UNKNOWN', 'monitor', 'ja'), '稼働状況不明');
  assert.equal(i18n.statusLabel('UNKNOWN', 'execution', 'ja'), '実行状況不明');
  assert.equal(i18n.statusLabel('DEGRADED', 'generic', 'ja'), '一部機能が利用不可');
  assert.equal(i18n.statusLabel('METADATA', 'generic', 'ja'), 'メタデータ記録');
});

test('locale switching persists supported choices and defaults safely to Japanese', () => {
  const data = new Map();
  const storage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
  assert.equal(i18n.getLocale(storage), 'ja');
  assert.equal(i18n.setLocale('en', storage), 'en');
  assert.equal(i18n.getLocale(storage), 'en');
  assert.equal(i18n.setLocale('fr', storage), 'ja');
  assert.equal(i18n.getLocale(storage), 'ja');
});

test('localized dates respect the selected language without changing the source value', () => {
  const original = '2026-12-12T03:04:05.000Z';
  assert.match(i18n.formatDate(original, 'date', 'ja'), /2026/);
  assert.match(i18n.formatDate(original, 'date', 'en'), /2026/);
  assert.equal(original, '2026-12-12T03:04:05.000Z');
});
