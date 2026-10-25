import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readConfig } from '../src/config.js';
import { createService } from '../src/server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const password = 'test-device-password-123456789';
const token = 'test_client_token_12345678901234567890';
const token2 = 'other_client_token_12345678901234567890';
const env = dir => ({ OWNTRACKS_DATA_DIR: dir, OWNTRACKS_LISTEN_URL: 'http://127.0.0.1:0',
  DEVICE_ID: 'android', DEVICE_USERNAME: 'rafael', DEVICE_PASSWORD: password,
  DEVICE_ID_02: 'iphone', DEVICE_USERNAME_02: 'rafael', DEVICE_PASSWORD_02: password+'other',
  CLIENT_ID: 'android-agent', CLIENT_TOKEN: token, CLIENT_DEVICES: 'android',
  CLIENT_ID_02: 'iphone-agent', CLIENT_TOKEN_02: token2, CLIENT_DEVICES_02: 'iphone',
});
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'owntracks-test-'));
  const config = { ...readConfig(env(dir)), host: '127.0.0.1', port: 0 }; const service = createService(config);
  const { port } = await service.start(); const base = `http://127.0.0.1:${port}`;
  const clients = [];
  t.after(async () => { await Promise.all(clients.map(c => c.close())); await service.close(); await rm(dir, { recursive: true, force: true }); });
  async function client(bearer = token) {
    const c = new Client({ name: 'test', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'), { requestInit: { headers: { authorization: 'Bearer '+bearer } } }));
    clients.push(c); return c;
  }
  async function post(payload, headers = {}, query = '') {
    return fetch(base+'/pub'+query, { method: 'POST', headers: { authorization: 'Basic '+Buffer.from('rafael:'+password).toString('base64'), 'content-type': 'application/json', ...headers }, body: payload === null ? '' : JSON.stringify(payload) });
  }
  return { dir, config, service, base, client, post };
}
const fix = (tst = Math.floor(Date.now()/1000), extra = {}) => ({ _type: 'location', lat: 52, lon: 13, acc: 12, tst, ...extra });
const call = async (client, name, args = {}) => {
  const value = await client.callTool({ name, arguments: args });
  return value.isError ? value.content[0].text : value.structuredContent;
};
test('configuration rejects duplicate credentials, weak bearer and invalid authorization', () => {
  const e = env('/tmp/unused');
  assert.throws(() => readConfig({ ...e, DEVICE_PASSWORD_02: password }), /unique/);
  assert.throws(() => readConfig({ ...e, CLIENT_TOKEN: 'weak' }), /invalid_client/);
  assert.throws(() => readConfig({ ...e, CLIENT_DEVICES: 'unknown' }), /invalid_client/);
  assert.throws(() => readConfig({ ...e, DEVICE_ID_2: 'bad' }), /suffix/);
});
test('authentication, origin, identity and payload validation', async t => {
  const { base, post } = await fixture(t);
  assert.equal((await fetch(base+'/mcp', { method: 'POST' })).status, 401);
  assert.equal((await post(fix(), { authorization: 'Basic invalid' })).status, 401);
  assert.equal((await post(fix(), { origin: 'https://example.com' })).status, 403);
  assert.equal((await post(fix(), { 'X-Limit-D': 'iphone' })).status, 403);
  assert.equal((await post(fix(), {}, '?d=android&d=iphone')).status, 403);
  assert.equal((await post(fix(undefined, { topic: 'owntracks/rafael/iphone' }))).status, 403);
  for (const payload of [fix(undefined, {lat: 100}), fix(undefined, {lon:'13'}), fix(Date.now()), [], {_type:'encrypted'}]) assert.equal((await post(payload)).status, 400);
  assert.equal((await fetch(base+'/mcp')).status, 405);
  assert.deepEqual(await (await post(null)).json(), []);
  // Other valid OwnTracks topics must not block the phone's outgoing queue.
  for (const topic of ['dump', 'step', 'beacon', 'waypoint']) {
    assert.deepEqual(await (await post({_type:'status', topic:'owntracks/rafael/android/'+topic})).json(), []);
  }
  assert.deepEqual(await (await fetch(base+'/health')).json(), {status:'ok'});
});
test('SDK interoperability, empty state and bearer scoped devices', async t => {
  const {client, post} = await fixture(t); const c = await client(); const other = await client(token2);
  assert.deepEqual((await c.listTools()).tools.map(x=>x.name).sort(), ['get_location','list_devices','request_location']);
  assert.equal(await call(c, 'get_location'), 'no_location');
  assert.equal(await call(c, 'get_location', { device:'iphone' }), 'device_not_authorized');
  await post(fix());
  assert.equal((await call(c, 'get_location')).latitude, 52);
  assert.equal(await call(other, 'get_location'), 'no_location');
  assert.deepEqual((await call(other, 'list_devices')).devices.map(x=>x.device), ['iphone']);
});
test('last measured fix wins; stale and clock skew are explicit; no raw payload retained', async t => {
  const {client, post, service} = await fixture(t); const c = await client(); const now = Math.floor(Date.now()/1000);
  await post(fix(now-700, { secret:'must-not-store' }));
  assert.equal((await call(c,'get_location')).freshness_status, 'stale');
  await post(fix(now-800, {lat:11}));
  await post(fix(now-700, {lat:12}));
  assert.equal((await call(c,'get_location')).latitude, 52);
  await post(fix(now+10));
  assert.equal((await call(c,'get_location')).freshness_status, 'clock_skew');
  const rows = service.store.db.prepare('SELECT * FROM positions').all();
  assert.equal(rows.length,1); assert.ok(!rows[0].body.includes('must-not-store'));
});
test('refresh only sends command on phone contact; delayed old fix does not satisfy request', async t => {
  const {client, post, service} = await fixture(t); const c = await client(); const now = Math.floor(Date.now()/1000);
  await post(fix(now-700));
  const waiting = call(c, 'request_location', {timeout_seconds: 3});
  for (let n=0; !service.requests.waiters.size && n<100; n++) await new Promise(r=>setTimeout(r,10));
  assert.ok(service.requests.waiters.size);
  assert.deepEqual(await (await post(fix(now-600))).json(), [{_type:'cmd',action:'reportLocation'}]);
  assert.ok(service.requests.waiters.size);
  await post(fix(Math.floor(Date.now()/1000)));
  const response = await waiting;
  assert.equal(response.status,'updated'); assert.equal(response.new_fix_received,true);
  assert.equal(service.requests.waiters.size,0);
});
test('timeout cannot claim refresh and commands expire', async t => {
  const {client, post} = await fixture(t); const c = await client();
  await post(fix(Math.floor(Date.now()/1000)-700));
  const response = await call(c,'request_location',{timeout_seconds:1});
  assert.equal(response.status,'timeout'); assert.equal(response.new_fix_received,false);
  assert.equal(response.command_delivery,'no_device_contact');
  assert.equal(response.last_known_location.freshness_status,'stale');
  assert.deepEqual(await (await post({_type:'status'})).json(),[]);
});
test('cancellation and concurrent refresh bounds clean up waiters', async t => {
  const {service} = await fixture(t); const abort = new AbortController();
  const pending = Array.from({length:4},()=>service.requests.request('android','android-agent',30,abort.signal));
  assert.throws(()=>service.requests.request('android','android-agent',30,abort.signal),/too_many/);
  abort.abort();
  assert.ok((await Promise.all(pending)).every(x=>x.status==='cancelled'));
  assert.equal(service.requests.waiters.size,0);
});
test('persistent latest fix survives process-equivalent reopen', async t => {
  const dir = await mkdtemp(join(tmpdir(),'owntracks-restart-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cfg = readConfig(env(dir)); let service = createService(cfg);
  service.store.accept('android',fix()); await service.close();
  service = createService(cfg);
  assert.equal(service.store.get('android').latitude,52); await service.close();
});
