import test from 'node:test';
import assert from 'node:assert/strict';
import { ReverseGeocoder, webhookBody } from '../src/geocoding.js';
import { Webhook } from '../src/webhook.js';
const location = { device:'phone', latitude:48, longitude:11, timestamp:Math.floor(Date.now()/1000), accuracy_m:12 };
const component = (type, long_name, short_name = long_name) => ({types:[type],long_name,short_name});
const result = {formatted_address:'Example Street 12, 12345 Exampletown, Germany',
  geometry:{location_type:'RANGE_INTERPOLATED'}, address_components:[
    component('route','Example Street'), component('street_number','12'), component('postal_code','12345'),
    component('locality','Exampletown'), component('country','Germany','DE'), component('administrative_area_level_1','Bavaria') ]};
test('reverse geocoding preserves address components, precision and uses a bounded repeat cache', async () => {
  let calls=0;
  const geocoder=new ReverseGeocoder({googleMapsKey:'test-key',geocodingLanguage:'de'},async (url,options) => {
    calls++; assert.equal(url.hostname,'maps.googleapis.com'); assert.equal(url.searchParams.get('latlng'),'48,11');
    assert.equal(url.searchParams.get('language'),'de'); assert.equal(options.redirect,'error');
    return Response.json({status:'OK',results:[result]});
  });
  const lookup=await geocoder.lookup(location,new AbortController().signal);
  assert.equal(lookup.address.country_code,'DE'); assert.equal(lookup.address.house_number,'12');
  assert.equal(lookup.precision,'RANGE_INTERPOLATED'); assert.equal(lookup.address.district,null);
  const body=webhookBody(location,lookup);
  assert.match(body.text,/Nearby address: Example Street 12/); assert.match(body.text,/accuracy: 12m/);
  assert.equal(body.payload.geocoding.address.locality,'Exampletown');
  assert.equal(body.payload.timestamp,location.timestamp);
  await geocoder.lookup({...location,timestamp:location.timestamp+1},new AbortController().signal);
  assert.equal(calls,1);
});
test('a road without house number stays a road; no result and disabled lookup remain explicit', async () => {
  const signal=new AbortController().signal;
  const road=new ReverseGeocoder({googleMapsKey:'test'},async()=>Response.json({status:'OK',results:[{
    formatted_address:'A 8, Germany',address_components:[component('route','A 8'),component('country','Germany','DE')]
  }]}));
  const lookup=await road.lookup(location,signal);
  assert.equal(lookup.address.road,'A 8'); assert.equal(lookup.address.house_number,null);
  const empty=new ReverseGeocoder({googleMapsKey:'test'},async()=>Response.json({status:'ZERO_RESULTS',results:[]}));
  assert.equal((await empty.lookup(location,signal)).status,'no_result');
  const disabled=new ReverseGeocoder({},()=>assert.fail('disabled geocoding must not call an API'));
  assert.equal(await disabled.lookup(location,signal),null);
});
test('lookup errors still deliver original coordinates; successful enrichment reaches the hook', async () => {
  for (const mode of ['success','denied','network']) {
    let sent;
    const hook=new Webhook({webhook:'https://hook.example/mcp/direct',webhookBearer:'bridge-test',webhookAgent:'carassistant',googleMapsKey:'test-key'},async (url,options)=>{
      if (String(url).startsWith('https://maps.googleapis.com/')) {
        if(mode==='network') throw Error('secret error which must not be forwarded');
        return Response.json(mode==='denied' ? {status:'REQUEST_DENIED',error_message:'secret'} : {status:'OK',results:[result]});
      }
      assert.equal(options.headers.authorization,'Bearer bridge-test');
      sent=JSON.parse(options.body); return Response.json({fifo_enqueued:true},{status:202});
    });
    hook.push(location); await hook.running;
    assert.equal(sent.payload.latitude,48);
    assert.equal(sent.agent,'carassistant');
    assert.equal(sent.session,undefined);
    assert.equal(sent.payload.geocoding.status,mode==='success' ? 'ok' : 'unavailable');
    assert.ok(!JSON.stringify(sent).includes('secret'));
    await hook.close();
  }
});
