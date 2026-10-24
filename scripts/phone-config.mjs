#!/usr/bin/env node
// Run with node --env-file=owntracks-location-mcp.env scripts/phone-config.mjs HTTPS_URL OUTPUT_DIRECTORY
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readConfig } from '../src/config.js';
const [endpoint, directory] = process.argv.slice(2);
const url = new URL(endpoint);
if (url.protocol !== 'https:' || url.username || url.password || !directory) throw new Error('HTTPS URL without credentials and output directory required');
readConfig(); // Fail before exporting inconsistent device/client settings.
mkdirSync(directory, {recursive:true,mode:0o700});
for (let n=1;n<=32;n++) {
  const suffix=n===1?'':'_'+String(n).padStart(2,'0');
  const device=process.env['DEVICE_ID'+suffix]; if(!device) continue;
  const config={_type:'configuration',mode:3,url:endpoint,auth:true,
    username:process.env['DEVICE_USERNAME'+suffix]||'rafael',password:process.env['DEVICE_PASSWORD'+suffix],
    deviceId:device,tid:device.slice(0,2),pubTopicBase:`owntracks/${process.env['DEVICE_USERNAME'+suffix]||'rafael'}/${device}`,
    encryptionKey:'',monitoring:1,cmd:true,allowRemoteLocation:true,remoteConfiguration:false};
  writeFileSync(join(directory,device+'.otrc'),JSON.stringify(config,null,2)+'\n',{mode:0o600,flag:'wx'});
  console.log('Created phone configuration for '+device);
}
