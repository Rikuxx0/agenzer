'use strict';

/**
 * Observes WebSocket frames without owning the Codex connection. Frame parsing
 * is stateful per direction; RPC-to-event semantics live in
 * codex-app-server-protocol.js. Existing exports remain available here.
 */
const { SOURCE, MAX_PENDING_RPC_REQUESTS, mapAppServerMessage, normalizeItemType } = require('./codex-app-server-protocol');
const MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_PARTS = 64;

// --- Per-direction transport state and bounded frame decoding ---
class WebSocketObserver {
  constructor({ direction, onMessage, onGap = () => {}, maxMessageBytes = MAX_MESSAGE_BYTES }) {
    this.direction = direction;
    this.onMessage = onMessage;
    this.onGap = onGap;
    this.maxMessageBytes = maxMessageBytes;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = null;
    this.droppingContinuation = false;
    this.lossReported = false;
    this.skipFrameBytes = 0;
    this.handshakeBuffer = Buffer.alloc(0);
    this.handshakeComplete = false;
  }

  gap(reason) {
    if (this.lossReported) return;
    this.lossReported = true;
    this.onGap({ direction: this.direction, reason });
  }

  push(chunk) {
    let input = Buffer.from(chunk);
    const parseChunkBytes = Math.max(1, Math.min(64 * 1024, this.maxMessageBytes));
    if (input.length > parseChunkBytes) {
      for (let offset = 0; offset < input.length; offset += parseChunkBytes) this.push(input.subarray(offset, Math.min(input.length, offset + parseChunkBytes)));
      return;
    }
    if (!this.handshakeComplete) {
      if (this.handshakeBuffer.length + input.length > 16 * 1024) {
        this.gap('websocket_handshake_exceeds_limit'); this.handshakeBuffer = Buffer.alloc(0); return;
      }
      const joined = Buffer.concat([this.handshakeBuffer, input]);
      const end = joined.indexOf('\r\n\r\n');
      if (end < 0) { this.handshakeBuffer = joined; return; }
      const header = joined.subarray(0, end).toString('latin1');
      const validHandshake = this.direction === 'client_to_server' ? /^GET\s+\S+\s+HTTP\/1\.[01](?:\r\n|$)/.test(header) : /^HTTP\/1\.[01]\s+101\b/.test(header);
      if (!validHandshake) this.gap('websocket_handshake_invalid');
      this.handshakeComplete = true;
      this.handshakeBuffer = Buffer.alloc(0);
      input = joined.subarray(end + 4);
      if (!input.length || !validHandshake) return;
    }
    if (this.skipFrameBytes) {
      const skip = Math.min(this.skipFrameBytes, input.length);
      this.skipFrameBytes -= skip;
      input = input.subarray(skip);
      if (!input.length) return;
    }
    if (this.buffer.length + input.length > this.maxMessageBytes + 14) {
      this.gap('websocket_observation_buffer_limit');
      this.buffer = Buffer.alloc(0);
      this.fragments = [];
      this.fragmentBytes = 0;
      this.fragmentOpcode = null;
      this.droppingContinuation = true;
      return;
    }
    this.buffer = Buffer.concat([this.buffer, input]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0], second = this.buffer[1];
      const fin = (first & 0x80) !== 0, opcode = first & 0x0f, masked = (second & 0x80) !== 0;
      let length = second & 0x7f, header = 2;
      if (length === 126) { if (this.buffer.length < 4) return; length = this.buffer.readUInt16BE(2); header = 4; }
      else if (length === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) { this.gap('websocket_frame_length_unsupported'); this.buffer = Buffer.alloc(0); return; }
        length = Number(big); header = 10;
      }
      const maskBytes = masked ? 4 : 0;
      header += maskBytes;
      if (length > this.maxMessageBytes || header + length > this.maxMessageBytes + 14) {
        this.gap('websocket_frame_exceeds_observation_limit');
        const bodyOffset = Math.min(this.buffer.length, header);
        const alreadyPresent = Math.min(length, this.buffer.length - bodyOffset);
        this.skipFrameBytes = length - alreadyPresent;
        this.buffer = this.buffer.subarray(bodyOffset + alreadyPresent);
        this.fragments = [];
        this.fragmentBytes = 0;
        this.fragmentOpcode = null;
        this.droppingContinuation = opcode === 1 || opcode === 0 ? !fin : false;
        continue;
      }
      if (this.buffer.length < header + length) return;
      const mask = masked ? this.buffer.subarray(header - 4, header) : null;
      const payload = Buffer.from(this.buffer.subarray(header, header + length));
      this.buffer = this.buffer.subarray(header + length);
      if (masked && payload.length) for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index & 3];
      if (opcode >= 8) continue;
      if (opcode === 1 || opcode === 2) {
        this.fragments = []; this.fragmentBytes = 0; this.fragmentOpcode = opcode;
        this.droppingContinuation = false;
      } else if (opcode === 0) {
        if (this.droppingContinuation) { if (fin) this.droppingContinuation = false; continue; }
        if (this.fragmentOpcode === null) { this.gap('websocket_unexpected_continuation'); continue; }
      } else continue;
      if (this.fragmentOpcode === 1) {
        if (this.fragmentBytes + payload.length > this.maxMessageBytes || this.fragments.length >= MAX_PARTS) {
          this.gap('websocket_message_exceeds_observation_limit'); this.fragments = []; this.fragmentBytes = 0; this.fragmentOpcode = null; this.droppingContinuation = !fin; continue;
        }
        this.fragments.push(payload); this.fragmentBytes += payload.length;
      }
      if (fin) {
        if (this.fragmentOpcode === 1) {
          try {
            const message = JSON.parse(Buffer.concat(this.fragments, this.fragmentBytes).toString('utf8'));
            this.onMessage(message, this.direction);
          } catch { this.gap('websocket_json_message_invalid'); }
        }
        this.fragments = []; this.fragmentBytes = 0; this.fragmentOpcode = null;
      }
    }
  }
}

// --- Session-scoped RPC correlation and event delivery ---
class CodexAppServerAdapter {
  constructor(context, onEvent, onGap = () => {}) {
    this.context = { ...context, onGap, pendingClientRequests: new Map(), pendingServerRequests: new Map(), nativeSessionId: null, latestTurnInput: null, foregroundThreads: new Set() };
    this.onEvent = onEvent;
    this.onGap = onGap;
    this.client = new WebSocketObserver({ direction: 'client_to_server', onMessage: (message, direction) => this.consume(message, direction), onGap });
    this.server = new WebSocketObserver({ direction: 'server_to_client', onMessage: (message, direction) => this.consume(message, direction), onGap });
  }

  push(direction, chunk) {
    (direction === 'client_to_server' ? this.client : this.server).push(chunk);
  }

  consume(message, direction = 'client_to_server') {
    try { for (const event of mapAppServerMessage(message, this.context, direction)) this.onEvent(event); }
    catch { this.onGap({ direction: 'unknown', reason: 'app_server_observer_mapping_failed' }); }
  }
}

// --- Compatibility interface ---
module.exports = { SOURCE, MAX_MESSAGE_BYTES, MAX_PENDING_RPC_REQUESTS, WebSocketObserver, CodexAppServerAdapter, mapAppServerMessage, normalizeItemType };
