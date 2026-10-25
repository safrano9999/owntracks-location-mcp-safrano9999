import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LocationError } from './config.js';

function number(value, low, high, optional = false) {
  if (optional && (value === undefined || value === null)) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) throw new LocationError('invalid_location');
  return value;
}
export function validateLocation(payload, cfg, now = Date.now()) {
  const timestamp = number(payload.tst, 1, Math.floor(now / 1000) + cfg.maxFutureSeconds);
  if (!Number.isSafeInteger(timestamp)) throw new LocationError('invalid_timestamp');
  return {
    latitude: number(payload.lat, -90, 90), longitude: number(payload.lon, -180, 180),
    accuracy_m: number(payload.acc, 0, 1000000, true), timestamp,
    altitude_m: number(payload.alt, -20000, 100000, true),
    battery_percent: number(payload.batt, 0, 100, true),
    speed_kmh: number(payload.vel, 0, 10000, true),
    bearing_degrees: number(payload.cog, 0, 360, true),
  };
}
export class LocationStore {
  constructor(cfg, now = Date.now) {
    this.cfg = cfg; this.now = now;
    mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
    const path = join(cfg.dataDir, 'locations.sqlite');
    this.db = new DatabaseSync(path); chmodSync(path, 0o600);
    this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;');
    this.db.exec('CREATE TABLE IF NOT EXISTS positions(device TEXT PRIMARY KEY, tst INTEGER NOT NULL, body TEXT NOT NULL, received_at INTEGER NOT NULL, revision INTEGER NOT NULL)');
    this.read = this.db.prepare('SELECT body, received_at, revision FROM positions WHERE device=?');
    this.write = this.db.prepare(`INSERT INTO positions(device,tst,body,received_at,revision) VALUES(?,?,?,?,1)
      ON CONFLICT(device) DO UPDATE SET tst=excluded.tst,body=excluded.body,received_at=excluded.received_at,revision=positions.revision+1 WHERE excluded.tst>positions.tst`);
    const remove = this.db.prepare('DELETE FROM positions WHERE device=?');
    for (const row of this.db.prepare('SELECT device FROM positions').all()) if (!cfg.devices.has(row.device)) remove.run(row.device);
  }
  accept(device, payload, source = 'owntracks_http') {
    const value = { ...validateLocation(payload, this.cfg, this.now()), source };
    return Number(this.write.run(device, value.timestamp, JSON.stringify(value), this.now()).changes) === 1;
  }
  get(device) {
    const row = this.read.get(device);
    if (!row) return null;
    const value = JSON.parse(row.body);
    const difference = Math.floor(this.now() / 1000) - value.timestamp;
    return { device, source: 'owntracks_http', ...value, received_at: new Date(row.received_at).toISOString(),
      age_seconds: Math.max(0, difference), clock_skew_seconds: Math.max(0, -difference),
      freshness_status: difference < 0 ? 'clock_skew' : difference <= this.cfg.freshSeconds ? 'fresh' : 'stale',
      revision: row.revision };
  }
  close() { this.db.close(); }
}
