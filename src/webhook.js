import { ReverseGeocoder, webhookBody } from './geocoding.js';

// Bounded, best-effort delivery. Never retry an uncertain downstream send.
export class Webhook {
  constructor(cfg, fetcher = fetch) {
    this.cfg = cfg; this.fetcher = fetcher; this.geocoder = new ReverseGeocoder(cfg, fetcher);
    this.queue = []; this.running = null; this.stopping = false; this.abort = new AbortController();
  }
  push(location) {
    if (!this.cfg.webhook || this.stopping) return;
    if (this.queue.length >= 64) { console.error('webhook_queue_full'); return; }
    this.queue.push(location);
    this.running ??= this.drain().finally(() => { this.running = null; });
  }
  async drain() {
    while (this.queue.length && !this.stopping) {
      const location = this.queue.shift();
      const geocoding = await this.geocoder.lookup(location, this.abort.signal);
      if (this.stopping) return;
      const body = webhookBody(location, geocoding);
      if (this.cfg.webhookAgent) body.agent = this.cfg.webhookAgent;
      if (this.cfg.webhookSession) body.session = this.cfg.webhookSession;
      try {
        const response = await this.fetcher(this.cfg.webhook, { method: 'POST', redirect: 'error',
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
