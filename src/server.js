import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { LocationError, devicePrincipal, clientPrincipal, resolveDevice } from './config.js';
import { LocationStore } from './store.js';
import { LocationRequests } from './requests.js';
import { Webhook } from './webhook.js';
import { MqttReceiver } from './mqtt.js';

const json = (res, status, body) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
};
async function body(req, limit) {
  let size = 0; const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new LocationError('body_too_large');
    chunks.push(chunk);
  }
  if (!size) return null;
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new LocationError('invalid_json'); }
}
function checkIdentity(req, url, payload, device) {
  for (const [value, expected] of [
    [req.headers['x-limit-u'], device.username], [req.headers['x-limit-d'], device.id],
    ...url.searchParams.getAll('u').map(value => [value, device.username]),
    ...url.searchParams.getAll('d').map(value => [value, device.id]),
  ]) if (value !== undefined && value !== expected) throw new LocationError('identity_mismatch');
  const root = `owntracks/${device.username}/${device.id}`;
  if (payload?.topic !== undefined && (typeof payload.topic !== 'string' ||
    (payload.topic !== root && !payload.topic.startsWith(root + '/')))) throw new LocationError('identity_mismatch');
}
const result = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
function mcpServer(principal, cfg, store, requests, disconnect) {
  const server = new McpServer({ name: 'owntracks-location', version: '0.2.0' });
  const deviceSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/).optional().describe('Authorized device ID. Required if no default or multiple devices.');
  const wrap = fn => async (args, extra) => {
    try { return result(await fn(args, extra)); }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error instanceof LocationError ? error.code : 'internal_error' }] }; }
  };
  server.registerTool('list_devices', {
    description: 'List only devices authorized for this bearer and whether a location is available.',
    inputSchema: {}, annotations: { readOnlyHint: true, openWorldHint: false },
  }, wrap(() => ({ devices: [...principal.devices].map(device => {
    const location = store.get(device);
    return { device, has_location: !!location, freshness_status: location?.freshness_status ?? 'no_location', age_seconds: location?.age_seconds ?? null };
  }) })));
  server.registerTool('get_location', {
    description: 'Read the latest OwnTracks fix, including measurement timestamp, accuracy and freshness. This does not refresh the phone. For street/city on explicit request, use google_maps_safrano9999 places_geocode with latlng and language=de; google_maps_cloud is a separate service.',
    inputSchema: { device: deviceSchema }, annotations: { readOnlyHint: true, openWorldHint: false },
  }, wrap(({ device }) => {
    const location = store.get(resolveDevice(principal, device, cfg));
    if (!location) throw new LocationError('no_location');
    return location;
  }));
  server.registerTool('request_location', {
    description: 'Request a newly measured fix. HTTP delivers reportLocation on the next phone POST; MQTT publishes it immediately when the broker is connected. Phone background restrictions still apply. A timeout explicitly returns last_known_location without claiming a refresh. Commands are not retained and expire with the request.',
    inputSchema: { device: deviceSchema, timeout_seconds: z.number().int().min(1).max(30).default(15) },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, wrap(({ device, timeout_seconds }, extra) => requests.request(resolveDevice(principal, device, cfg), principal.id,
    timeout_seconds, AbortSignal.any([disconnect, extra.signal]))));
  return server;
}
export function createService(cfg, fatal = () => {}) {
  const store = new LocationStore(cfg); const webhook = new Webhook(cfg);
  const ingest = (device, payload, source = 'owntracks_http') => {
    if (store.accept(device, payload, source)) { requests.received(device); webhook.push(store.get(device)); }
  };
  const mqtt = cfg.mode === 'mqtt' ? new MqttReceiver(cfg, ingest, fatal) : null;
  const requests = new LocationRequests(store, cfg.mode, mqtt ? (...args) => mqtt.command(...args) : undefined);
  const separateHttp = cfg.mode === 'http' && (Number(cfg.listen.port) !== cfg.port || cfg.listen.hostname !== cfg.host);
  let active = 0; const activeClients = new Map();
  const handler = async (req, res, receiver = false) => {
    res.setHeader('cache-control', 'no-store');
    if (++active > 64) { active--; return json(res, 503, { error: 'busy' }); }
    let counted = true;
    const release = () => { if (counted) { counted = false; active--; } };
    res.once('close', release); res.once('finish', release);
    const deadline = setTimeout(() => { if (!res.writableEnded) res.destroy(); }, 45000);
    deadline.unref(); res.once('close', () => clearTimeout(deadline)); res.once('finish', () => clearTimeout(deadline));
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.headers.origin) return json(res, 403, { error: 'browser_origin_not_allowed' });
      if (url.pathname === '/health' && req.method === 'GET') return json(res, mqtt && !mqtt.ready ? 503 : 200,
        { status: mqtt && !mqtt.ready ? 'broker_unavailable' : 'ok' });
      if (!['/pub', '/mcp'].includes(url.pathname)) return json(res, 404, { error: 'not_found' });
      if ((url.pathname === '/pub' && (cfg.mode !== 'http' || (separateHttp && !receiver))) ||
          (url.pathname === '/mcp' && receiver)) return json(res, 404, { error: 'not_found' });
      if (req.method !== 'POST') { res.setHeader('allow', 'POST'); return json(res, 405, { error: 'method_not_allowed' }); }
      if (url.pathname === '/pub') {
        const device = devicePrincipal(req.headers.authorization, cfg);
        if (!device) { res.setHeader('www-authenticate', 'Basic realm="OwnTracks"'); return json(res, 401, { error: 'unauthorized' }); }
        const payload = await body(req, 65536);
        checkIdentity(req, url, payload, device);
        if (payload !== null) {
          if (Array.isArray(payload) || typeof payload !== 'object' || typeof payload._type !== 'string') throw new LocationError('invalid_payload');
          if (payload._type === 'encrypted') throw new LocationError('payload_encryption_unsupported');
          if (payload._type === 'location') ingest(device.id, payload);
        }
        return json(res, 200, requests.commands(device.id));
      }
      const principal = clientPrincipal(req.headers.authorization, cfg);
      if (!principal) { res.setHeader('www-authenticate', 'Bearer'); return json(res, 401, { error: 'unauthorized' }); }
      if ((activeClients.get(principal.id) ?? 0) >= 8) return json(res, 429, { error: 'too_many_requests' });
      activeClients.set(principal.id, (activeClients.get(principal.id) ?? 0) + 1);
      const abort = new AbortController();
      const finished = new Promise(resolve => { res.once('finish', resolve); res.once('close', resolve); });
      res.once('close', () => abort.abort());
      const mcp = mcpServer(principal, cfg, store, requests, abort.signal);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      try {
        const payload = await body(req, 131072);
        await mcp.connect(transport);
        await transport.handleRequest(req, res, payload);
        await finished;
      } finally {
        abort.abort();
        await mcp.close();
        activeClients.set(principal.id, activeClients.get(principal.id) - 1);
      }
    } catch (error) {
      const code = error instanceof LocationError ? error.code : 'internal_error';
      json(res, code === 'body_too_large' ? 413 : code === 'identity_mismatch' ? 403 : code === 'internal_error' ? 500 : 400, { error: code });
    }
  };
  const options = { requestTimeout: 10000, headersTimeout: 10000, maxHeaderSize: 16384 };
  const server = http.createServer(options, (req, res) => handler(req, res));
  const receiver = separateHttp ? http.createServer(options, (req, res) => handler(req, res, true)) : null;
  server.maxConnections = 128;
  if (receiver) receiver.maxConnections = 128;
  const listen = (server, port, host) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  let closed = false;
  const service = { server, store, requests, webhook, mqtt,
    async start() {
      try {
        if (mqtt) await mqtt.start();
        await listen(server, cfg.port, cfg.host);
        if (receiver) await listen(receiver, Number(cfg.listen.port), cfg.listen.hostname.replace(/^\[|\]$/g, ''));
        return server.address();
      } catch (error) { await service.close(); throw error; }
    },
    async close() {
      if (closed) return; closed = true; requests.close();
      if (mqtt) await mqtt.close();
      for (const endpoint of [server, receiver].filter(Boolean)) {
        endpoint.closeAllConnections(); await new Promise(resolve => endpoint.close(resolve));
      }
      await webhook.close(); store.close();
    },
  };
  return service;
}
