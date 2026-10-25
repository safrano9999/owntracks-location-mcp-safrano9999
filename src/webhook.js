// Bounded, best-effort delivery. Never retry an uncertain downstream send.
export class Webhook {
  constructor(cfg) { this.cfg = cfg; this.queue = []; this.running = null; this.stopping = false; this.abort = new AbortController(); }
  push(location) {
    if (!this.cfg.webhook || this.stopping) return;
    if (this.queue.length >= 64) { console.error('webhook_queue_full'); return; }
    this.queue.push(location);
    this.running ??= this.drain().finally(() => { this.running = null; });
  }
  async drain() {
    while (this.queue.length && !this.stopping) {
      const location = this.queue.shift();
      const measured = new Date(location.timestamp * 1000).toISOString();
      const age = Math.max(0, Math.floor(Date.now() / 1000) - location.timestamp);
      const body = { event_id: `owntracks:${location.device}:${location.timestamp}`,
        text: `OwnTracks ${location.device}: ${location.latitude}, ${location.longitude}\nMeasured: ${measured}; age: ${age}s; accuracy: ${location.accuracy_m ?? 'unknown'}m`,
        payload: { ...location, event: 'owntracks.location', age_seconds: age } };
      try {
        const response = await fetch(this.cfg.webhook, { method: 'POST', redirect: 'error',
          signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(10000)]),
          headers: { 'content-type': 'application/json', ...(this.cfg.webhookBearer ? { authorization: `Bearer ${this.cfg.webhookBearer}` } : {}) },
          body: JSON.stringify(body) });
        await response.body?.cancel();
        if (!response.ok) console.error(`webhook_http_${response.status}`);
      } catch { if (!this.stopping) console.error('webhook_delivery_failed'); }
    }
  }
  async close() { this.stopping = true; this.queue.length = 0; this.abort.abort(); await this.running; }
}
