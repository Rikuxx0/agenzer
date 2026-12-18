'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { recoverGapLedger } = require('../phase-2.1/gap-ledger');

const LEDGER_FILE = 'collection-gaps.jsonl';
const LOCK_FILE = `${LEDGER_FILE}.lock`;

function clearObservedDeadWriterLock(root, observedExit) {
  if (!observedExit || !Number.isSafeInteger(observedExit.pid) || observedExit.pid < 2 ||
      !['SIGKILL', 'SIGTERM', 'NORMAL_EXIT', 'NONZERO_EXIT'].includes(observedExit.reason)) {
    throw Object.assign(new TypeError('an observed child-process exit is required'), { code: 'P22_WRITER_EXIT_REQUIRED' });
  }
  let processStillExists = false;
  try { process.kill(observedExit.pid, 0); processStillExists = true; }
  catch (error) {
    if (error.code !== 'ESRCH') throw Object.assign(new Error('writer process state cannot be verified'), { code: 'P22_WRITER_STATE_UNKNOWN' });
  }
  if (processStillExists) throw Object.assign(new Error('observed writer PID is still present or has been reused'), { code: 'P22_WRITER_STILL_PRESENT' });
  if (process.platform === 'win32') throw Object.assign(new Error('private crash recovery lock handling is not supported on this platform'), { code: 'P22_RECOVERY_PLATFORM_UNSUPPORTED' });
  const lockPath = path.join(root, LOCK_FILE);
  let stat;
  try { stat = fs.lstatSync(lockPath); }
  catch (error) {
    if (error.code === 'ENOENT') return { status: 'NO_STALE_LOCK', recovery: recoverGapLedger(root) };
    throw Object.assign(new Error('writer lock could not be inspected'), { code: 'P22_LOCK_INSPECTION_FAILED', cause: error });
  }
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0 || stat.size > 4096) {
    throw Object.assign(new Error('writer lock metadata is not a bounded private regular file'), { code: 'P22_LOCK_INVALID' });
  }
  const noFollow = fs.constants.O_NOFOLLOW || 0;
  const fd = fs.openSync(lockPath, fs.constants.O_RDONLY | noFollow);
  let lock;
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || (opened.mode & 0o077) !== 0 || opened.size > 4096) {
      throw Object.assign(new Error('writer lock changed during inspection'), { code: 'P22_LOCK_CHANGED' });
    }
    lock = JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally { fs.closeSync(fd); }
  if (!lock || lock.pid !== observedExit.pid || typeof lock.created_at !== 'string' || !Number.isFinite(Date.parse(lock.created_at))) {
    throw Object.assign(new Error('writer lock does not match the observed child'), { code: 'P22_LOCK_OWNER_MISMATCH' });
  }
  try { fs.unlinkSync(lockPath); }
  catch (error) { throw Object.assign(new Error('stale writer lock could not be cleared'), { code: 'P22_LOCK_RELEASE_FAILED', cause: error }); }
  const dirFd = fs.openSync(root, fs.constants.O_RDONLY);
  try { fs.fsyncSync(dirFd); } finally { fs.closeSync(dirFd); }
  return { status: 'OBSERVED_WRITER_EXITED_LOCK_CLEARED', recovery: recoverGapLedger(root) };
}

function classifyCrashRecovery(stageName, recovery) {
  if (!recovery || typeof recovery.status !== 'string') return 'UNKNOWN';
  if (['MISSING', 'EMPTY', 'INCOMPLETE'].includes(recovery.status)) return 'EXPECTED_INCOMPLETE';
  if (['INVALID', 'CONFLICT'].includes(recovery.status)) return recovery.status === 'CONFLICT' ? 'CORRUPT' : 'CORRUPT';
  if (recovery.status !== 'VALID') return 'UNKNOWN';
  if (stageName === 'COMMIT_FSYNC_RETURNED' || stageName === 'LOCK_RELEASE_BEFORE_EXIT') return 'EXPECTED_COMMITTED';
  return 'RECOVERABLE_BUT_DURABILITY_UNPROVEN';
}

module.exports = { clearObservedDeadWriterLock, classifyCrashRecovery };
