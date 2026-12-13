// Keep the Phase 2.1 browser test entry point working with the current localized UI.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const result = spawnSync(process.execPath, [path.join(__dirname, 'phase-2.2-browser.js')], { stdio: 'inherit' });
process.exitCode = result.status ?? 1;
