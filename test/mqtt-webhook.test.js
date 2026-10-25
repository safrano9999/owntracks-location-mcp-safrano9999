import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createServer as tcpServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAsync } from 'mqtt';
import { readConfig } from '../src/config.js';
import { createService } from '../src/server.js';
const password = 'phone-password-12345678901234567890';
const token = 'mcp_token_123456789012345678901234567890';
const until = async fn => {
  for (let n = 0; n < 200; n++) { if (fn()) return; await new Promise(r => setTimeout(r, 20)); }
  assert.ok(fn(), 'condition did not become true');
};
async function fixture(t, mqtt = false) {
  const data = await mkdtemp(join(tmpdir(), 'location-mqtt-'));
  const hooks = []; const sink = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    hooks.push({ authorization: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks)) });
    res.writeHead(202); res.end('{}');
  });
  await new Promise(r => sink.listen(0, '127.0.0.1', r));
  const probe = tcpServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port; await new Promise(r => probe.close(r));
  const cfg = { ...readConfig({ OWNTRACKS_DATA_DIR: data,
    OWNTRACKS_LISTEN_URL: mqtt ? `mqtt://127.0.0.1:${port}` : 'http://127.0.0.1:0',
    OWNTRACKS_WEBHOOK_URL: `http://127.0.0.1:${sink.address().port}/hook`, OWNTRACKS_WEBHOOK_BEARER: 'hook-secret',
    DEVICE_ID: 'phone', DEVICE_USERNAME: 'phone', DEVICE_PASSWORD: password,
    DEVICE_ID_02: 'other', DEVICE_USERNAME_02: 'other', DEVICE_PASSWORD_02: password+'other',
    CLIENT_ID: 'agent', CLIENT_TOKEN: token, CLIENT_DEVICES: 'phone',
  }), host: '127.0.0.1', port: 0 };
  let fatal = 0; const service = createService(cfg, () => fatal++);
  const address = await service.start(); const clients = [];
  t.after(async () => { await Promise.all(clients.map(c => c.endAsync(true))); await service.close();
    sink.closeAllConnections(); await new Promise(r => sink.close(r)); await rm(data, { recursive: true, force: true }); });
  async function phone() {
    const c = await connectAsync(`mqtt://127.0.0.1:${port}`, { username: 'phone', password, protocolVersion: 5, reconnectPeriod: 0 });
    c.on('error', () => {}); clients.push(c); return c;
  }
  return { cfg, service, hooks, phone, fatal: () => fatal, base: `http://127.0.0.1:${address.port}` };
}
const fix = (tst, lat = 52) => ({ _type: 'location', tst, lat, lon: 13, acc: 8 });
test('HTTP hooks only accepted newer measurements with bearer and structured timestamp', async t => {
  const f = await fixture(t); const now = Math.floor(Date.now()/1000);
  const post = payload => fetch(f.base+'/pub', {method:'POST', headers:{authorization:'Basic '+Buffer.from('phone:'+password).toString('base64')},body:JSON.stringify(payload)});
  await post(fix(now)); await post(fix(now)); await post(fix(now-1));
  await until(() => f.hooks.length === 1);
  assert.equal(f.hooks[0].authorization, 'Bearer hook-secret');
  assert.equal(f.hooks[0].body.payload.timestamp, now);
  assert.equal(f.hooks[0].body.payload.latitude, 52);
  assert.match(f.hooks[0].body.event_id, /^owntracks:phone:/);
  assert.match(f.hooks[0].body.text, /Measured:/);
  assert.equal(f.service.store.get('phone').revision, 1);
});
test('bundled broker authenticates, enforces device topics and delivers expiring non-retained commands', async t => {
  const f = await fixture(t, true); const p = await f.phone(); const topic = 'owntracks/phone/phone';
  assert.equal((await fetch(f.base+'/pub', {method:'POST'})).status, 404);
  const now = Math.floor(Date.now()/1000);
  await p.publishAsync(topic, JSON.stringify(fix(now-700)), {qos:1,retain:true});
  await until(() => f.service.store.get('phone'));
  assert.equal(f.service.store.get('phone').source, 'owntracks_mqtt');
  assert.equal(f.service.store.get('phone').freshness_status, 'stale');
  await p.publishAsync('owntracks/other/other', JSON.stringify(fix(now)), {qos:1}).catch(() => {});
  assert.equal(f.service.store.get('other'), null);
  await p.subscribeAsync(topic+'/cmd', {qos:1});
  let command;
  p.on('message', (name, body, packet) => {
    command = {name,body:JSON.parse(body),packet};
    void p.publishAsync(topic, JSON.stringify(fix(Math.floor(Date.now()/1000))), {qos:1,retain:true});
  });
  const result = await f.service.requests.request('phone','agent',3,new AbortController().signal);
  assert.equal(result.status,'updated'); assert.equal(result.transport,'mqtt');
  assert.equal(command.body.action,'reportLocation'); assert.equal(command.packet.retain,false);
  assert.ok(command.packet.properties.messageExpiryInterval <= 3);
  await until(() => f.hooks.length === 2);
  assert.equal(f.service.requests.waiters.size,0);
  await p.unsubscribeAsync(topic+'/cmd');
  const timeout = await f.service.requests.request('phone','agent',1,new AbortController().signal);
  assert.equal(timeout.status,'timeout'); assert.equal(timeout.command_delivery,'sent_to_broker');
  assert.equal(timeout.new_fix_received,false);
  await p.endAsync(true);
  await f.service.close();
  const again = createService(f.cfg); await again.start();
  await new Promise(r => setTimeout(r, 200));
  assert.equal(again.store.get('phone').revision,2);
  assert.equal(f.hooks.length,2); // retained replay must not create another webhook
  await again.close(); assert.equal(f.fatal(),0);
});
test('MQTT needs unique usernames; HTTP can use separate password pairs for the same username', () => {
  const env={DEVICE_ID:'phone',DEVICE_USERNAME:'shared',DEVICE_PASSWORD:password,
    DEVICE_ID_02:'other',DEVICE_USERNAME_02:'shared',DEVICE_PASSWORD_02:password+'other',
    CLIENT_ID:'agent',CLIENT_TOKEN:token,CLIENT_DEVICES:'phone'};
  assert.equal(readConfig(env).mode,'http');
  assert.throws(() => readConfig({...env,OWNTRACKS_LISTEN_URL:'mqtt://0.0.0.0:1883'}), /unique_device_usernames/);
});
