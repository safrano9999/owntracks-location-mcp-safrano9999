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
    if (!identifier(id) || !identifier(username) || devices.has(id) || password.length < 24 || password.length > 256 || /[\r\n\0]/.test(password)) throw new LocationError('invalid_device_configuration');
    const credential = username + ':' + password;
    if (deviceSecrets.has(credential)) throw new LocationError('device_credentials_must_be_unique');
    deviceSecrets.add(credential);
    devices.set(id, { id, username, password, credentialHash: hash(credential) });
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
  let listen, webhook;
  try {
    listen = new URL(env.OWNTRACKS_LISTEN_URL?.trim() || 'http://0.0.0.0:8000');
    if (!['http:', 'mqtt:'].includes(listen.protocol) || !listen.port || listen.username || listen.password ||
        !['', '/'].includes(listen.pathname) || listen.search || listen.hash) throw Error();
    if (env.OWNTRACKS_WEBHOOK_URL?.trim()) {
      webhook = new URL(env.OWNTRACKS_WEBHOOK_URL.trim());
      if (!['http:', 'https:'].includes(webhook.protocol) || webhook.username || webhook.password || webhook.hash) throw Error();
    }
  } catch { throw new LocationError('invalid_listener_or_webhook_url'); }
  const webhookBearer = env.OWNTRACKS_WEBHOOK_BEARER?.trim() || '';
  if (/[\r\n]/.test(webhookBearer) || webhookBearer.length > 4096 || (webhookBearer && !webhook)) throw new LocationError('invalid_webhook_bearer');
  const webhookAgent = env.OWNTRACKS_WEBHOOK_AGENT?.trim() || '';
  const webhookSession = env.OWNTRACKS_WEBHOOK_SESSION?.trim() || '';
  if ((webhookAgent && !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(webhookAgent)) ||
      /[\x00-\x20]/.test(webhookSession) || webhookSession.length > 256) throw new LocationError('invalid_webhook_route');
  const googleMapsKey = env.GOOGLE_MAPS_API_KEY?.trim() || '';
  const geocodingLanguage = env.OWNTRACKS_GEOCODING_LANGUAGE?.trim() || 'en';
  if (/[\r\n]/.test(googleMapsKey) || googleMapsKey.length > 4096 || !/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(geocodingLanguage)) throw new LocationError('invalid_geocoding_configuration');
  const mode = listen.protocol.slice(0, -1);
  if (mode === 'mqtt' && (new Set([...devices.values()].map(d => d.username)).size !== devices.size ||
      [...devices.values()].some(d => d.username === 'location-mcp'))) throw new LocationError('mqtt_requires_unique_device_usernames');
  return { devices, clients, defaultDevice, mode, listen, webhook, webhookBearer, webhookAgent, webhookSession, googleMapsKey, geocodingLanguage,
    host: '0.0.0.0', port: 8000,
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
