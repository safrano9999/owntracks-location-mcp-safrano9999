#!/usr/bin/env node
// Run with node --env-file=owntracks-location-mcp.env scripts/phone-config.mjs PUBLIC_URL OUTPUT_DIRECTORY
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../src/config.js';
const [endpoint, directory] = process.argv.slice(2);
const url = new URL(endpoint);
if (!['http:', 'https:', 'mqtt:', 'mqtts:'].includes(url.protocol) || url.username || url.password || !directory) throw new Error('HTTP(S) or MQTT(S) URL without credentials and output directory required');
const mqtt = url.protocol.startsWith('mqtt');
if (mqtt && (url.search || url.hash || !['', '/'].includes(url.pathname))) throw new Error('MQTT URL cannot include path, query or fragment');
const cfg = readConfig();
if (mqtt !== (cfg.mode === 'mqtt')) throw new Error('Phone transport must match OWNTRACKS_LISTEN_URL'); // Fail before exporting inconsistent device/client settings.
mkdirSync(directory, {recursive:true,mode:0o700});
for (let n=1;n<=32;n++) {
  const suffix=n===1?'':'_'+String(n).padStart(2,'0');
  const device=process.env['DEVICE_ID'+suffix]; if(!device) continue;
  const config={_type:'configuration',mode:3,url:endpoint,auth:true,
    username:process.env['DEVICE_USERNAME'+suffix]||'rafael',password:process.env['DEVICE_PASSWORD'+suffix],
    deviceId:device,tid:device.slice(0,2),pubTopicBase:`owntracks/${process.env['DEVICE_USERNAME'+suffix]||'rafael'}/${device}`,
    encryptionKey:'',monitoring:1,cmd:true,allowRemoteLocation:true,remoteConfiguration:false};
  if (mqtt) {
    delete config.url; config.mode=0; config.host=url.hostname;
    config.port=Number(url.port || (url.protocol==='mqtts:' ? 8883 : 1883));
    config.tls=url.protocol==='mqtts:'; config.pubRetain=true;
  }
  writeFileSync(join(directory,device+'.otrc'),JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log('Created phone configuration for '+device);
}
