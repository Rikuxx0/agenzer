'use strict';

const crypto = require('node:crypto');
const { SettingsError } = require('./settings-store');

function constantTimeEqual(a, b) { const left = Buffer.from(String(a)); const right = Buffer.from(String(b)); return left.length === right.length && crypto.timingSafeEqual(left, right); }
function authorizeApiRequest({ remoteAddress, host, expectedHost, origin, expectedOrigin, method, authorization, token, csrfToken, contentType, secFetchSite }) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress) || host !== expectedHost) return 403;
  if (origin && origin !== expectedOrigin) return 403;
  if (!['GET', 'POST'].includes(method) || !constantTimeEqual(String(authorization || '').replace(/^Bearer\s+/i, ''), token)) return 401;
  if (method === 'POST' && (origin !== expectedOrigin || !constantTimeEqual(csrfToken || '', token) || !/^application\/json(?:\s*;|$)/i.test(contentType || '') || (secFetchSite && secFetchSite !== 'same-origin'))) return 403;
  return 200;
}
function sendApiJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}
async function readApiJson(req, maxBytes = 128 * 1024) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new SettingsError('Content-Type must be application/json', 415);
  const size = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(size) && size > maxBytes) throw new SettingsError('request body is too large', 413);
  const chunks = []; let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new SettingsError('request body is too large', 413);
    chunks.push(chunk);
  }
  let value;
  try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new SettingsError('request body must be valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SettingsError('request body must be a JSON object');
  return value;
}

module.exports = { authorizeApiRequest, sendApiJson, readApiJson };
