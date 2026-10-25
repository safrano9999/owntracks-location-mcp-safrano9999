import { LocationError } from './config.js';

export class LocationRequests {
  constructor(store, transport = 'http', command) {
    this.store = store; this.transport = transport; this.command = command;
    this.waiters = new Map(); this.clients = new Map();
  }
  request(device, clientId, seconds, signal) {
    if ((this.clients.get(clientId) ?? 0) >= 4) throw new LocationError('too_many_pending_requests');
    if (signal.aborted) throw new LocationError('request_cancelled');
    this.clients.set(clientId, (this.clients.get(clientId) ?? 0) + 1);
    const baseline = this.store.get(device)?.timestamp ?? 0;
    const requestedAt = Date.now();
    return new Promise(resolve => {
      const commandAbort = new AbortController();
      const waiter = { baseline, requestedAt, commandSent: false, resolve: null };
      const pending = this.waiters.get(device) ?? new Set();
      pending.add(waiter); this.waiters.set(device, pending);
      let timer;
      const abort = () => finish({ status: 'cancelled', new_fix_received: false });
      const finish = data => {
        if (!pending.delete(waiter)) return;
        if (!pending.size) this.waiters.delete(device);
        this.clients.set(clientId, this.clients.get(clientId) - 1);
        clearTimeout(timer); signal.removeEventListener('abort', abort);
        commandAbort.abort();
        resolve({ device, transport: this.transport, ...data });
      };
      waiter.resolve = finish;
      signal.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => finish({ status: 'timeout', new_fix_received: false,
        command_delivery: this.transport === 'mqtt' ? (waiter.commandSent ? 'sent_to_broker' : 'not_confirmed_by_broker') :
          (waiter.commandSent ? 'sent_on_device_contact' : 'no_device_contact'),
        last_known_location: this.store.get(device) }), seconds * 1000);
      timer.unref();
      if (this.command) this.command(device, seconds, commandAbort.signal).then(() => { waiter.commandSent = true; }, () => {
        finish({ status: 'broker_unavailable', new_fix_received: false, last_known_location: this.store.get(device) });
      });
    });
  }
  received(device) {
    const current = this.store.get(device);
    for (const waiter of [...(this.waiters.get(device) ?? [])]) {
      if (current && current.timestamp > waiter.baseline && current.timestamp >= Math.floor(waiter.requestedAt / 1000)) {
        waiter.resolve({ status: 'updated', new_fix_received: true, location: current });
      }
    }
  }
  commands(device) {
    const pending = this.waiters.get(device);
    if (!pending || ![...pending].some(waiter => !waiter.commandSent)) return [];
    for (const waiter of pending) waiter.commandSent = true;
    return [{ _type: 'cmd', action: 'reportLocation' }];
  }
  close() {
    for (const pending of [...this.waiters.values()]) for (const waiter of [...pending]) waiter.resolve({ status: 'cancelled', new_fix_received: false });
  }
}
