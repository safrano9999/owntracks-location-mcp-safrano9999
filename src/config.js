import { createHash, timingSafeEqual } from 'node:crypto';

export class LocationError extends Error {
  constructor(code) { super(code); this.code = code; }
}
export const hash = value => createHash('sha256').update(value).digest();
const equal = (value, digest) => timingSafeEqual(hash(value), digest);
const identifier = value => /^[a-z][a-z0-9_-]{0,63}$/.test(value);
function integer(env, name, fallback, low, high) {
  const raw = env[name]?.trim() || String(fallback);
  if (!/^\d+$/.test(raw)) throw new LocationError(`invalid_${name}`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < low || value > high) throw new LocationError(`invalid_${name}`);
  return value;
}
function suffixes(env, prefix) {
  const ids = new Set(['']);
  for (const key of Object.keys(env)) {
    const match = key.match(new RegExp(`^${prefix}_(\\d+)$`));
    if (match) {
      const number = Number(match[1]);
      if (number < 2 || number > 32 || match[1] !== String(number).padStart(2, '0')) throw new LocationError('invalid_repeat_suffix');
      ids.add('_' + match[1]);
    }
  }
  return [...ids].sort();
}
export function readConfig(env = process.env) {
  const devices = new Map(); const deviceSecrets = new Set();
  for (const suffix of suffixes(env, 'DEVICE_ID')) {
    const id = env['DEVICE_ID' + suffix]?.trim();
    if (!id) continue;
    const username = env['DEVICE_USERNAME' + suffix]?.trim() || 'rafael';
    const password = env['DEVICE_PASSWORD' + suffix] ?? '';
    if (!identifier(id) || !identifier(username) || devices.has(id) || password.length < 24 || password.length > 256) throw new LocationError('invalid_device_configuration');
    const credential = username + ':' + password;
    if (deviceSecrets.has(credential)) throw new LocationError('device_credentials_must_be_unique');
    deviceSecrets.add(credential);
    devices.set(id, { id, username, credentialHash: hash(credential) });
  }
  if (!devices.size) throw new LocationError('no_devices_configured');
  const clients = new Map(); const clientTokens = new Set();
  for (const suffix of suffixes(env, 'CLIENT_ID')) {
    const id = env['CLIENT_ID' + suffix]?.trim();
    if (!id) continue;
    const token = env['CLIENT_TOKEN' + suffix] ?? '';
    const allowed = (env['CLIENT_DEVICES' + suffix] ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (!identifier(id) || clients.has(id) || !/^[A-Za-z0-9_-]{32,256}$/.test(token) || clientTokens.has(token) || !allowed.length || allowed.some(d => !devices.has(d))) throw new LocationError('invalid_client_configuration');
    clientTokens.add(token);
    clients.set(id, { id, tokenHash: hash(token), devices: new Set(allowed) });
  }
  if (!clients.size) throw new LocationError('no_clients_configured');
  const defaultDevice = env.OWNTRACKS_DEFAULT_DEVICE?.trim() || undefined;
  if (defaultDevice && !devices.has(defaultDevice)) throw new LocationError('invalid_default_device');
  return { devices, clients, defaultDevice,
    host: env.OWNTRACKS_LISTEN_HOST?.trim() || '0.0.0.0',
    port: integer(env, 'OWNTRACKS_PORT', 8000, 0, 65535),
    dataDir: env.OWNTRACKS_DATA_DIR?.trim() || '/data',
    freshSeconds: integer(env, 'OWNTRACKS_FRESH_SECONDS', 300, 1, 86400),
    maxFutureSeconds: integer(env, 'OWNTRACKS_MAX_FUTURE_SECONDS', 30, 0, 300),
  };
}
export function devicePrincipal(header, cfg) {
  if (typeof header !== 'string' || !/^Basic [A-Za-z0-9+/]+=*$/i.test(header) || header.length > 1024) return;
  const value = Buffer.from(header.slice(6), 'base64').toString('utf8');
  let principal;
  for (const device of cfg.devices.values()) if (equal(value, device.credentialHash)) principal = device;
  return principal;
}
export function clientPrincipal(header, cfg) {
  if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9_-]{32,256}$/i.test(header)) return;
  let principal;
  for (const client of cfg.clients.values()) if (equal(header.slice(7), client.tokenHash)) principal = client;
  return principal;
}
export function resolveDevice(client, requested, cfg) {
  const id = requested ?? cfg.defaultDevice ?? (client.devices.size === 1 ? [...client.devices][0] : undefined);
  if (!id) throw new LocationError('device_required');
  if (!client.devices.has(id) || !cfg.devices.has(id)) throw new LocationError('device_not_authorized');
  return id;
}
