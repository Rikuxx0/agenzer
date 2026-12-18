'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { appendGapLedgerRecord } = require('../phase-2.1/gap-ledger');

const root = path.resolve(process.argv[2] || '');
const tempRoot = path.resolve(os.tmpdir()) + path.sep;
const targetStage = process.argv[4];
if (!root.startsWith(tempRoot) || !path.basename(root).startsWith('agenzer-p22-crash-') || typeof targetStage !== 'string') {
  process.stderr.write(`P22_CHILD_ARGUMENTS_INVALID root=${root} temp=${tempRoot} base=${path.basename(root)} stage=${String(targetStage)}\n`);
  process.exit(64);
}
let record;
try { record = JSON.parse(process.argv[3]); }
catch { process.stderr.write('P22_CHILD_RECORD_INVALID\n'); process.exit(65); }

const waitCell = new Int32Array(new SharedArrayBuffer(4));
const appendOptions = {
  partialWriteBytes: 64,
  onStage(name) {
    if (name !== targetStage) return;
    fs.writeSync(1, `P22_READY ${name} ${process.pid}\n`);
    Atomics.wait(waitCell, 0, 0, 60_000);
  }
};
try {
  const result = appendGapLedgerRecord(root, record, appendOptions);
  fs.writeSync(1, `P22_DONE ${JSON.stringify(result)}\n`);
} catch (error) {
  fs.writeSync(2, `P22_ERROR ${error.code || 'ERROR'}\n`);
  process.exitCode = 1;
}
