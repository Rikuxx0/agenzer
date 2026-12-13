'use strict';
const { orderEvents } = require('./trace');
const { reconstructObservableState } = require('./state');

class TraceReplay {
  constructor(events) { this.events = orderEvents(events).events; this.cursor = this.events.length ? 0 : -1; }
  seek(index) { this.cursor = this.events.length ? Math.max(0, Math.min(this.events.length - 1, Math.floor(index))) : -1; return this.current(); }
  stepForward() { return this.seek(this.cursor + 1); }
  stepBackward() { return this.seek(this.cursor - 1); }
  reset() { return this.seek(0); }
  current() { return { cursor: this.cursor, total: this.events.length, event: this.cursor >= 0 ? this.events[this.cursor] : null, prefix: this.events.slice(0, this.cursor + 1), state: reconstructObservableState(this.events, this.cursor) }; }
  intervalToNext() {
    if (this.cursor < 0 || this.cursor + 1 >= this.events.length) return null;
    const a = Date.parse(this.events[this.cursor].observed_at || ''); const b = Date.parse(this.events[this.cursor + 1].observed_at || '');
    return Number.isFinite(a) && Number.isFinite(b) && b >= a ? b - a : null;
  }
}
module.exports = { TraceReplay };
