'use strict';

const MAX_FRAME_DEPTH = 32;

function structuralJsonDepth(bytes) {
  let depth = 0;
  let maximum = 0;
  let inString = false;
  let escaped = false;
  for (const byte of bytes) {
    if (inString) {
      if (escaped) escaped = false;
      else if (byte === 0x5c) escaped = true;
      else if (byte === 0x22) inString = false;
      continue;
    }
    if (byte === 0x22) inString = true;
    else if (byte === 0x7b || byte === 0x5b) {
      depth++;
      maximum = Math.max(maximum, depth);
    } else if (byte === 0x7d || byte === 0x5d) depth--;
  }
  return maximum;
}

module.exports = { MAX_FRAME_DEPTH, structuralJsonDepth };
