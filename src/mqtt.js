import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { connect } from 'mqtt';
import { LocationError } from './config.js';

export class MqttReceiver {
  constructor(cfg, ingest, fatal) { this.cfg = cfg; this.ingest = ingest; this.fatal = fatal; this.ready = false; this.stopping = false; }
  async start() {
    const cfg = this.cfg; const password = randomBytes(32).toString('hex');
    this.runtime = mkdtempSync(join(tmpdir(), 'owntracks-mqtt-'));
    const file = name => join(this.runtime, name);
    const persist = join(cfg.dataDir, 'mosquitto'); mkdirSync(persist, { recursive: true, mode: 0o700 });
    const devices = [...cfg.devices.values()];
    this.topics = new Map(devices.map(d => [`owntracks/${d.username}/${d.id}`, d.id]));
    writeFileSync(file('passwords'), [`location-mcp:${password}`, ...devices.map(d => `${d.username}:${d.password}`)].join('\n')+'\n', { mode: 0o600 });
    // Hash in place; secrets never appear in process arguments or broker output.
    execFileSync('mosquitto_passwd', ['-U', file('passwords')], { stdio: 'ignore' });
    const acl = ['user location-mcp', ...[...this.topics.keys()].flatMap(topic => [`topic read ${topic}`, `topic write ${topic}/cmd`])];
    for (const d of devices) {
      const topic = `owntracks/${d.username}/${d.id}`;
      acl.push(`user ${d.username}`, `topic write ${topic}`, `topic read ${topic}/cmd`);
      for (const suffix of ['event', 'step', 'beacon', 'dump', 'status', 'waypoint', 'waypoints']) acl.push(`topic write ${topic}/${suffix}`);
    }
    writeFileSync(file('acl'), acl.join('\n')+'\n', { mode: 0o600 });
    const address = cfg.listen.hostname.replace(/^\[|\]$/g, '');
    writeFileSync(file('mosquitto.conf'), [
      `listener ${cfg.listen.port} ${address}`, 'allow_anonymous false', `password_file ${file('passwords')}`,
      `acl_file ${file('acl')}`, 'persistence true', `persistence_location ${persist}/`,
      'max_packet_size 65536', 'max_queued_messages 100', 'log_dest none',
    ].join('\n')+'\n', { mode: 0o600 });
    this.process = spawn('mosquitto', ['-c', file('mosquitto.conf')], { stdio: 'ignore' });
    this.exited = new Promise(resolve => {
      this.process.once('error', () => { this.ready = false; resolve(); if (!this.stopping) this.fatal(); });
      this.process.once('exit', () => { this.ready = false; resolve(); if (!this.stopping) this.fatal(); });
    });
    const local = address === '0.0.0.0' ? '127.0.0.1' : address === '::' ? '[::1]' : cfg.listen.hostname;
    this.client = connect(`mqtt://${local}:${cfg.listen.port}`, { username: 'location-mcp', password,
      protocolVersion: 5, clean: true, clientId: 'location-mcp-'+randomBytes(8).toString('hex'),
      reconnectPeriod: 1000, connectTimeout: 3000, queueQoSZero: false, manualConnect: true });
    this.client.on('error', () => {});
    this.client.on('offline', () => { this.ready = false; });
    this.client.on('message', (topic, message) => {
      try {
        if (message.length > 65536 || !this.topics.has(topic)) return;
        const payload = JSON.parse(message.toString());
        if (payload?._type === 'location') this.ingest(this.topics.get(topic), payload, 'owntracks_mqtt');
      } catch { console.error('mqtt_location_rejected'); }
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new LocationError('mqtt_start_failed')), 12000);
      this.client.on('connect', () => {
        this.client.subscribe([...this.topics.keys()], { qos: 1 }, (error, granted) => {
          this.ready = !error && granted?.every(g => g.qos < 128);
          if (this.ready) { clearTimeout(timer); resolve(); }
        });
      });
      this.client.connect();
    });
  }
  command(device, seconds, signal) {
    if (!this.ready || !this.client.connected || signal.aborted) return Promise.reject(new LocationError('broker_unavailable'));
    const d = this.cfg.devices.get(device);
    return new Promise((resolve, reject) => {
      let id;
      const cancel = () => { if (id) this.client.removeOutgoingMessage(id); reject(new LocationError('request_cancelled')); };
      signal.addEventListener('abort', cancel, { once: true });
      this.client.publish(`owntracks/${d.username}/${d.id}/cmd`, JSON.stringify({ _type: 'cmd', action: 'reportLocation' }),
        { qos: 1, retain: false, properties: { messageExpiryInterval: seconds } }, error => {
          signal.removeEventListener('abort', cancel); error ? reject(error) : resolve();
        });
      id = this.client.getLastMessageId();
    });
  }
  async close() {
    this.stopping = true; this.ready = false;
    if (this.client) await this.client.endAsync(true);
    if (this.process && this.process.exitCode === null && this.process.signalCode === null) {
      this.process.kill('SIGTERM');
      const timer = setTimeout(() => this.process.kill('SIGKILL'), 3000);
      await this.exited; clearTimeout(timer);
    }
    if (this.runtime) rmSync(this.runtime, { recursive: true, force: true });
  }
}
