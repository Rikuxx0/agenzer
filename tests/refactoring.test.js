'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { authorizeApiRequest, sendApiJson, readApiJson } = require('../apps/cli/api-security');
const legacyAppServer = require('../apps/monitor/codex-app-server');
const appServerProtocol = require('../apps/monitor/codex-app-server-protocol');
const legacyPredictionConnector = require('../apps/monitor/prediction/connector');
const predictionContract = require('../apps/monitor/prediction/connector-contract');
const legacyBridge = require('../apps/cli/app-server-bridge');
const rpcGate = require('../apps/cli/app-server-rpc-gate');

const request = {
  remoteAddress: '127.0.0.1', host: '127.0.0.1:4312', expectedHost: '127.0.0.1:4312',
  origin: 'http://127.0.0.1:4312', expectedOrigin: 'http://127.0.0.1:4312',
  method: 'GET', authorization: 'Bearer local-secret', token: 'local-secret',
  csrfToken: 'local-secret', contentType: 'application/json', secFetchSite: 'same-origin'
};

function jsonRequest(body, headers = {}) {
  const input = Readable.from([Buffer.from(body)]);
  input.headers = { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), ...headers };
  return input;
}

test('App Server protocol helpers remain available through the existing adapter module', () => {
  assert.equal(legacyAppServer.mapAppServerMessage, appServerProtocol.mapAppServerMessage);
  assert.equal(legacyAppServer.normalizeItemType, appServerProtocol.normalizeItemType);
  assert.equal(legacyAppServer.MAX_PENDING_RPC_REQUESTS, appServerProtocol.MAX_PENDING_RPC_REQUESTS);
});

test('prediction contract helpers remain available through the existing Connector module', () => {
  for (const name of ['sanitizePersistedEvent', 'scopeOraclePrefix', 'isolateAppServerThread', 'validResponse']) {
    assert.equal(legacyPredictionConnector[name], predictionContract[name]);
  }
});

test('App Server RPC gate exports remain available through the existing bridge module', () => {
  assert.equal(legacyBridge.ServerRequestGate, rpcGate.ServerRequestGate);
  assert.equal(legacyBridge.encodeClientTextFrame, rpcGate.encodeClientTextFrame);
});

test('local API authorization keeps loopback, host, origin, bearer and CSRF checks', () => {
  assert.equal(authorizeApiRequest(request), 200);
  assert.equal(authorizeApiRequest({ ...request, remoteAddress: '192.0.2.1' }), 403);
  assert.equal(authorizeApiRequest({ ...request, host: 'attacker.invalid' }), 403);
  assert.equal(authorizeApiRequest({ ...request, origin: 'https://attacker.invalid' }), 403);
  assert.equal(authorizeApiRequest({ ...request, method: 'DELETE' }), 401);
  assert.equal(authorizeApiRequest({ ...request, authorization: 'Bearer wrong' }), 401);
  assert.equal(authorizeApiRequest({ ...request, method: 'POST', csrfToken: 'wrong' }), 403);
  assert.equal(authorizeApiRequest({ ...request, method: 'POST', contentType: 'text/plain' }), 403);
  assert.equal(authorizeApiRequest({ ...request, method: 'POST', secFetchSite: 'cross-site' }), 403);
  assert.equal(authorizeApiRequest({ ...request, method: 'POST' }), 200);
});

test('JSON responses keep no-store and nosniff headers', () => {
  let status, headers, body;
  sendApiJson({
    writeHead(code, values) { status = code; headers = values; },
    end(value) { body = value; }
  }, 201, { saved: true });
  assert.equal(status, 201);
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(JSON.parse(body), { saved: true });
});

test('JSON request parsing enforces content type, object shape, and byte limits', async () => {
  assert.deepEqual(await readApiJson(jsonRequest('{"ok":true}')), { ok: true });
  await assert.rejects(readApiJson(jsonRequest('{', { 'content-length': '1' })), { message: 'request body must be valid JSON' });
  await assert.rejects(readApiJson(jsonRequest('[]')), { message: 'request body must be a JSON object' });
  await assert.rejects(readApiJson(jsonRequest('{}', { 'content-type': 'text/plain' })), { statusCode: 415 });
  await assert.rejects(readApiJson(jsonRequest('{"long":"12345"}'), 8), { statusCode: 413 });
  await assert.rejects(readApiJson(jsonRequest('{"long":"12345"}', { 'content-length': '100' }), 8), { statusCode: 413 });
});
