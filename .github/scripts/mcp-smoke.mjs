import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const base='http://127.0.0.1:8000';
assert.equal((await fetch(base+'/mcp',{method:'POST'})).status,401);
if(process.env.SMOKE_SEED) {
  const r=await fetch(base+'/pub',{method:'POST',headers:{authorization:'Basic '+Buffer.from('ci:'+process.env.DEVICE_PASSWORD).toString('base64'),'content-type':'application/json'},body:JSON.stringify({_type:'location',lat:0,lon:0,acc:5,tst:Math.floor(Date.now()/1000)})});
  assert.equal(r.status,200);
}
const client=new Client({name:'runner-smoke',version:'1'});
await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{authorization:'Bearer '+process.env.CLIENT_TOKEN}}}));
assert.equal((await client.listTools()).tools.length,3);
const r=await client.callTool({name:'get_location',arguments:{device:'android'}});
assert.ok(!r.isError); assert.equal(r.structuredContent.latitude,0); assert.equal(r.structuredContent.longitude,0);
await client.close();
console.log('Authenticated MCP and persisted latest fix verified');
