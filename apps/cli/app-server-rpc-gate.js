'use strict';

/**
 * WebSocket Transform that intercepts supported App Server requests and
 * AgenZer's own internal RPC responses. Unknown traffic passes through; this
 * object owns a per-connection frame buffer and pending request map.
 */
const crypto = require('node:crypto');
const { Transform } = require('node:stream');

const DEFAULT_INTERNAL_RPC_TIMEOUT_MS = 30_000;
const MAX_RPC_ID_ALLOCATION_ATTEMPTS = 16;
const MAX_INTERCEPT_FRAME_BYTES = 1024 * 1024;
const MAX_INTERCEPT_FRAME_BYTES_BIGINT = BigInt(MAX_INTERCEPT_FRAME_BYTES);

// --- RPC identifiers and client frame encoding ---
function rpcIdKey(id) {
  if (typeof id === 'string') return `s:${id}`;
  if (typeof id === 'number' && Number.isSafeInteger(id)) return `n:${id}`;
  return null;
}

function encodeClientTextFrame(value) {
  const payload = Buffer.from(value), mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) header = Buffer.from([0x81, 0x80 | payload.length]);
  else if (payload.length <= 0xffff) { header = Buffer.alloc(4); header[0] = 0x81; header[1] = 0x80 | 126; header.writeUInt16BE(payload.length, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x81; header[1] = 0x80 | 127; header.writeBigUInt64BE(BigInt(payload.length), 2); }
  const body = Buffer.from(payload);
  for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, body]);
}

// --- Per-connection request/response gate ---
class ServerRequestGate extends Transform {
  constructor({ onServerRequest = async () => null, onIntervention = async () => {}, onInterventionFailure = async () => {}, onUnsupportedFrame = () => {}, onGateFault = () => {}, onGateStatus = () => {}, sendToServer, connectionId, isRpcIdInUse = () => false }) {
    super(); this.buffer = Buffer.alloc(0); this.handshake = true; this.onServerRequest = onServerRequest;
    this.onIntervention = onIntervention; this.onInterventionFailure = onInterventionFailure; this.sendToServer = sendToServer; this.connectionId = connectionId;
    this.passthrough = false; this.onUnsupportedFrame = onUnsupportedFrame; this.onGateFault = onGateFault; this.onGateStatus = onGateStatus; this.autoDeclinedIds = new Set();
    this.isRpcIdInUse = isRpcIdInUse; this.pendingInternalRequests = new Map(); this.closedReason = null;
  }
  /**
   * Send the supported internal control RPC. Namespaced IDs avoid reusing TUI
   * request IDs; only the matching response is consumed by this Transform.
   */
  sendInternalRequest(method, params, { timeoutMs = DEFAULT_INTERNAL_RPC_TIMEOUT_MS } = {}) {
    if (this.closedReason || this.destroyed) throw new Error(this.closedReason || 'App Server response gate is closed');
    if (method !== 'turn/interrupt' || !params || typeof params.threadId !== 'string' || !params.threadId || typeof params.turnId !== 'string' || !params.turnId) throw new Error('unsupported internal App Server request');
    let id, key;
    for (let attempt = 0; attempt < MAX_RPC_ID_ALLOCATION_ATTEMPTS; attempt++) {
      id = `agenzer:turn-interrupt:${crypto.randomUUID()}`;
      key = rpcIdKey(id);
      if (!this.pendingInternalRequests.has(key) && !this.isRpcIdInUse(key)) break;
      id = null;
    }
    if (!id) throw new Error('could not allocate a collision-free App Server request ID');
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    const timer = setTimeout(() => {
      const pending = this.pendingInternalRequests.get(key);
      if (!pending) return;
      this.pendingInternalRequests.delete(key); clearTimeout(timer);
      reject(new Error('turn/interrupt RPC timed out'));
    }, timeoutMs);
    this.pendingInternalRequests.set(key, { id, method, resolve, reject, timer });
    try { this.sendToServer(encodeClientTextFrame(JSON.stringify({ id, method, params }))); }
    catch (error) { this.pendingInternalRequests.delete(key); clearTimeout(timer); reject(error); }
    return { id, promise };
  }
  closePending(reason = 'App Server connection closed') {
    if (this.closedReason) return;
    this.closedReason = reason;
    for (const pending of this.pendingInternalRequests.values()) {
      clearTimeout(pending.timer); pending.reject(new Error(reason));
    }
    this.pendingInternalRequests.clear();
  }
  _transform(chunk, encoding, callback) {
    if (this.passthrough) { callback(null, chunk); return; }
    this.buffer = Buffer.concat([this.buffer, chunk]);
    this.processPending().then(output => callback(null, output), () => { this.onGateFault('server_request_gate_parse_failed'); this.passthrough = true; const output = this.buffer; this.buffer = Buffer.alloc(0); callback(null, output); });
  }
  async processPending() {
    const output = [];
    try {
    if (this.handshake) {
      const end = this.buffer.indexOf('\r\n\r\n');
      if (end < 0) {
        if (this.buffer.length && !this.waitLogged) { this.waitLogged = true; this.onGateStatus({ state: 'server_http_header_partial', bytes: this.buffer.length }); }
        if (this.buffer.length > 16 * 1024) { this.passthrough = true; output.push(this.buffer); this.buffer = Buffer.alloc(0); }
        return Buffer.concat(output);
      }
      this.onGateStatus({ state: 'server_http_header_complete', bytes: end + 4, status_line: this.buffer.subarray(0, end).toString('latin1').split('\r\n', 1)[0] });
      output.push(this.buffer.subarray(0, end + 4)); this.buffer = this.buffer.subarray(end + 4); this.handshake = false;
    }
    while (this.buffer.length >= 2) {
      const first = this.buffer[0], second = this.buffer[1]; let length = second & 0x7f, headerLength = 2;
      if (length === 126) { if (this.buffer.length < 4) break; length = this.buffer.readUInt16BE(2); headerLength = 4; }
      else if (length === 127) { if (this.buffer.length < 10) break; const big = this.buffer.readBigUInt64BE(2); if (big > MAX_INTERCEPT_FRAME_BYTES_BIGINT) { this.onUnsupportedFrame('frame_exceeds_interception_limit'); this.passthrough = true; output.push(this.buffer); this.buffer = Buffer.alloc(0); return Buffer.concat(output); } length = Number(big); headerLength = 10; }
      if (length > MAX_INTERCEPT_FRAME_BYTES) { this.onUnsupportedFrame('frame_exceeds_interception_limit'); this.passthrough = true; output.push(this.buffer); this.buffer = Buffer.alloc(0); return Buffer.concat(output); }
      const masked = (second & 0x80) !== 0; headerLength += masked ? 4 : 0;
      if (this.buffer.length < headerLength + length) break;
      const frame = this.buffer.subarray(0, headerLength + length); this.buffer = this.buffer.subarray(headerLength + length);
      if ((first & 0x0f) === 1 && !(first & 0x80)) this.onUnsupportedFrame('fragmented_server_message_not_interceptable');
      if ((first & 0x80) && (first & 0x0f) === 1 && !masked) {
        let message;
        try { message = JSON.parse(frame.subarray(headerLength).toString('utf8')); } catch {}
        if (message && message.id !== undefined && !message.method) {
          const internalKey = rpcIdKey(message.id), internal = internalKey && this.pendingInternalRequests.get(internalKey);
          if (internal) {
            this.pendingInternalRequests.delete(internalKey); clearTimeout(internal.timer);
            if (message.error) internal.reject(Object.assign(new Error('turn/interrupt RPC failed'), { rpcError: message.error }));
            else internal.resolve(message.result || {});
            continue;
          }
        }
        if (message && message.id !== undefined && message.method === 'item/commandExecution/requestApproval') {
          let action = null;
          const requestKey = `${typeof message.id}:${String(message.id)}`;
          if (this.autoDeclinedIds.has(requestKey)) this.onUnsupportedFrame('duplicate_approval_request_id');
          else {
            await new Promise(resolve => setImmediate(resolve));
            try { action = await this.onServerRequest(message, { connectionId: this.connectionId }); } catch {}
          }
          if (action?.intervention_decision === 'decline') {
            try { this.sendToServer(encodeClientTextFrame(JSON.stringify({ id: message.id, result: { decision: 'decline' } }))); }
            catch {
              this.onUnsupportedFrame('intervention_response_send_failed');
              try { await this.onInterventionFailure(message, action, { connectionId: this.connectionId }); }
              catch { this.onGateFault('intervention_failure_recording_failed'); }
              output.push(frame);
              continue;
            }
            this.autoDeclinedIds.add(requestKey);
            try { await this.onIntervention(message, action, { connectionId: this.connectionId }); }
            catch { this.onGateFault('intervention_result_recording_failed'); }
            continue;
          }
        }
      }
      output.push(frame);
    }
    return Buffer.concat(output);
    } catch {
      this.onGateFault('server_request_gate_parse_failed');
      this.passthrough = true;
      if (this.buffer.length) output.push(this.buffer);
      this.buffer = Buffer.alloc(0);
      return Buffer.concat(output);
    }
  }
  _flush(callback) { if (this.buffer.length) this.push(this.buffer); this.buffer = Buffer.alloc(0); callback(); }
}

// --- Public gate primitives ---
module.exports = { ServerRequestGate, encodeClientTextFrame };
