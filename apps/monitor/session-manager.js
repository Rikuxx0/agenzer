'use strict';

class SessionManager {
  constructor() { this.sessions = new Map(); }
  create(record) {
    if (!record || typeof record.session_id !== 'string' || this.sessions.has(record.session_id)) throw new Error('invalid or duplicate session');
    const session = { ...record, launcher_state: 'INITIALIZING', frontend_state: 'ATTACHED', native_task_state: 'UNKNOWN', monitor_state: 'INITIALIZING', created_at: new Date().toISOString() };
    this.sessions.set(session.session_id, session);
    return session;
  }
  update(id, patch) {
    const current = this.sessions.get(id);
    if (!current) return null;
    Object.assign(current, patch, { updated_at: new Date().toISOString() });
    return current;
  }
  get(id) { return this.sessions.get(id) || null; }
  list() { return [...this.sessions.values()].map(value => ({ ...value })); }
}

module.exports = { SessionManager };
