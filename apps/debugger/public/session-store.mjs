export class SessionStore {
  constructor(read) { this.read = read; this.switchTo(null); }
  switchTo(id) {
    this.controller?.abort();
    this.controller = new AbortController();
    this.id = id;
    this.events = [];
    this.selected = null;
    this.cursor = 0;
    this.loading = Boolean(id);
    this.pending = false;
  }
  async update() {
    if (!this.id || this.pending) return false;
    const { id, controller } = this;
    this.pending = true;
    let after = this.events.at(-1)?.sequence_number || 0;
    const added = [];
    try {
      for (;;) {
        const page = await this.read(id, after, controller.signal);
        if (controller !== this.controller) return false;
        if (page.session_id !== id || page.events.some(e => e.session_id !== id)) throw Error('Session identity mismatch');
        for (const e of page.events) if (e.sequence_number > after) {
          added.push(e);
          after = e.sequence_number;
        }
        if (!page.has_more) break;
        if (page.next_after !== after || !page.events.length) throw Error('Invalid page cursor');
      }
      this.events = this.events.concat(added);
      this.loading = false;
      return added.length > 0;
    } finally { if (controller === this.controller) this.pending = false; }
  }
}
