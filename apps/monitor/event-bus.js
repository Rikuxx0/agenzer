'use strict';

const { EventEmitter } = require('node:events');

class LocalEventBus extends EventEmitter {
  constructor({ maxListeners = 32 } = {}) {
    super();
    this.setMaxListeners(maxListeners);
    this.published = 0;
    this.subscriberErrors = 0;
  }
  publish(event) {
    this.published++;
    for (const listener of this.listeners('event')) {
      try { listener(event); } catch { this.subscriberErrors++; }
    }
  }
  subscribe(listener, { sessionId } = {}) {
    const filtered = event => { if (!sessionId || event.session_id === sessionId) listener(event); };
    this.on('event', filtered);
    return () => this.off('event', filtered);
  }
}

module.exports = { LocalEventBus };
