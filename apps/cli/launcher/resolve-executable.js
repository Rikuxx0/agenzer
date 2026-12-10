'use strict';
const fs = require('node:fs');
const path = require('node:path');
function resolveExecutable(name, envPath = process.env.PATH || '') {
  if (name.includes(path.sep)) { const absolute = path.resolve(name); try { fs.accessSync(absolute, fs.constants.X_OK); return absolute; } catch { return null; } }
  for (const entry of envPath.split(path.delimiter)) {
    const candidate = path.join(entry || '.', name);
    try { if (fs.statSync(candidate).isFile()) { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } } catch {}
  }
  return null;
}
module.exports = { resolveExecutable };
